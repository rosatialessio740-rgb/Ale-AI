import { assessSafety } from '../shared/safety';
import { redactSecrets } from '../shared/redact';
import type { AttachmentMeta, ChatMessage } from '../shared/types';
import type { Actor } from './auth';
import { errorMessage } from './errors';
import type { ModelMessage } from './models';
import { createPlan, guidanceText, looksLikeTask, planLocally } from './planner';
import type { AleRuntime } from './runtime';
import { saveAttachment, type IncomingAttachment } from './uploads';

export type ChatEvent =
  | { type: 'conversation'; id: string }
  | { type: 'user'; message: ChatMessage }
  | { type: 'token'; text: string }
  | { type: 'run'; runId: string }
  | { type: 'mascot'; state: string }
  | { type: 'done'; message: ChatMessage | null; kind: string };

export async function* handleChat(
  runtime: AleRuntime,
  actor: Actor,
  input: { conversationId?: string; text: string; attachments?: IncomingAttachment[] },
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  runtime.guardian.assertReady();
  const text = input.text.trim();
  const attachments = input.attachments ?? [];
  if (!text && attachments.length === 0) {
    throw new Error('Write a message or attach a file.');
  }

  const saved: AttachmentMeta[] = [];
  const extracts: string[] = [];
  for (const attachment of attachments.slice(0, 6)) {
    const stored = await saveAttachment(runtime.workspace, attachment);
    saved.push(stored.meta);
    if (stored.extractedText) extracts.push(`Attachment ${stored.meta.name}:\n${stored.extractedText.slice(0, 8000)}`);
    else if (stored.meta.mime.startsWith('image/')) {
      extracts.push(`Image attached: ${stored.meta.name}. The current model may not be able to view images.`);
    }
  }

  const conversation =
    (input.conversationId && runtime.db.getConversation(input.conversationId)) ||
    runtime.db.createConversation((text || saved[0]?.name || 'New chat').slice(0, 48), runtime.now().toISOString());
  yield { type: 'conversation', id: conversation.id };

  const userMessage = runtime.db.addMessage({
    conversationId: conversation.id,
    role: 'user',
    content: text,
    kind: 'chat',
    attachments: saved,
    createdAt: runtime.now().toISOString(),
  });
  yield { type: 'user', message: userMessage };

  const lang = runtime.guardian.language();
  const safety = assessSafety(`${text}\n${extracts.join('\n')}`, runtime.guardian.public().filterLevel, lang);
  if (safety.decision !== 'allow') {
    runtime.setMascot('confused');
    const message = runtime.db.addMessage({
      conversationId: conversation.id,
      role: 'assistant',
      content: safety.explanation,
      kind: 'safety',
      attachments: [],
      createdAt: runtime.now().toISOString(),
    });
    yield* streamText(runtime, safety.explanation);
    yield { type: 'done', message, kind: 'safety' };
    runtime.setMascot('idle');
    return;
  }

  const prompt = [text, ...extracts].filter(Boolean).join('\n\n');
  const availability = await runtime.model.available();
  const modelReady = availability.ok && (availability.provider !== 'ollama' || availability.selectedInstalled);
  const langNow = runtime.guardian.language();
  const localPlan = planLocally(prompt, langNow);
  let routedSteps = false;
  if (modelReady && !localPlan?.steps.length && !looksLikeTask(prompt)) {
    try {
      const routed = await createPlan({
        text: prompt,
        history: [],
        memory: '',
        model: runtime.model,
        guardian: runtime.guardian,
        signal,
      });
      routedSteps = routed.steps.length > 0;
    } catch {
      routedSteps = false;
    }
  }
  const usePlanner = !modelReady || looksLikeTask(prompt) || Boolean(localPlan?.steps.length) || routedSteps;

  if (usePlanner) {
    runtime.setMascot('thinking');
    const started = runtime.agent.start(prompt, actor, conversation.id);
    yield { type: 'run', runId: started.runId };
    const run = await started.done;
    const reply = run.clarifyingQuestion || run.reply || run.error || 'The task finished.';
    yield* streamText(runtime, reply);
    const messages = runtime.db.listMessages(conversation.id);
    const last = [...messages].reverse().find((message) => message.role === 'assistant') ?? null;
    yield { type: 'done', message: last, kind: run.status };
    return;
  }

  runtime.setMascot('thinking');
  const history = runtime.db
    .listMessages(conversation.id)
    .slice(0, -1)
    .slice(-16)
    .map((message) => ({
      role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: redactSecrets(message.content).slice(0, 4000),
    }));
  const memory = runtime.db
    .listMemory()
    .filter((item) => item.enabled)
    .map((item) => `- ${redactSecrets(item.content)}`)
    .join('\n')
    .slice(0, 3000);
  const messages: ModelMessage[] = [
    {
      role: 'system',
      content: [
        'You are ALE, a friendly personal AI companion with real local tools. Reply in the user\'s language.',
        'You can open websites, search the web, open Windows apps, manage workspace files, and create documents, spaces, and goals.',
        'Every action needs user approval in the Always Ask window. Never claim you cannot open sites or use the computer.',
        'You cannot change permissions, guardian settings, or complete purchases.',
        'If you do not know something, say so.',
        memory ? `User memory:\n${memory}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    },
    ...history,
    { role: 'user', content: redactSecrets(prompt) },
  ];

  let reply = '';
  try {
    runtime.setMascot('talking', 0.4);
    for await (const token of runtime.model.stream(messages, signal)) {
      if (signal.aborted) break;
      reply += token;
      runtime.setMascot('talking', mouthFor(token));
      yield { type: 'token', text: token };
    }
  } catch (error) {
    reply = `${errorMessage(error)}\n\n${guidanceText(lang, availability.detail)}`;
    yield* streamText(runtime, reply);
  }

  const outputSafety = assessSafety(reply, runtime.guardian.public().filterLevel, lang);
  if (outputSafety.decision !== 'allow') reply = outputSafety.explanation;
  const message = runtime.db.addMessage({
    conversationId: conversation.id,
    role: 'assistant',
    content: reply,
    kind: outputSafety.decision === 'allow' ? 'chat' : 'safety',
    attachments: [],
    createdAt: runtime.now().toISOString(),
  });
  runtime.setMascot('idle');
  yield { type: 'done', message, kind: message.kind };
}

async function* streamText(runtime: AleRuntime, text: string): AsyncGenerator<ChatEvent> {
  runtime.setMascot('talking', 0.35);
  const parts = text.split(/(\s+)/);
  for (const part of parts) {
    if (!part) continue;
    runtime.setMascot('talking', mouthFor(part));
    yield { type: 'token', text: part };
  }
}

function mouthFor(token: string): number {
  const vowels = (token.match(/[aeiouàèéìòù]/gi) ?? []).length;
  return Math.min(1, 0.15 + vowels * 0.18);
}
