import { z } from 'zod';
import { assessSafety } from '../shared/safety';
import { matchTemplate } from '../shared/spaces';
import type { Language, PlanStep } from '../shared/types';
import type { GuardianService } from './guardian';
import type { ModelClient, ModelMessage } from './models';
import { randomId } from './secrets';
import { TOOL_DOCS, TOOL_NAMES, validateToolArgs } from './tools';
import { extractWebsiteTarget, normalizeWebsite, searchQuery } from './urls';
import { looksLikeAppName, resolveAppName } from './apps';

export interface PlanResult {
  reply: string;
  clarifyingQuestion: string | null;
  steps: PlanStep[];
  kind: 'chat' | 'plan' | 'guidance' | 'clarify' | 'safety';
}

const planSchema = z.object({
  reply: z.string().max(8000).default(''),
  clarifyingQuestion: z.string().max(500).nullable().optional(),
  steps: z
    .array(
      z.object({
        tool: z.string(),
        args: z.record(z.unknown()).default({}),
        description: z.string().max(300).default(''),
        reason: z.string().max(500).default(''),
        consequences: z.string().max(500).default(''),
      }),
    )
    .max(8)
    .default([]),
});

export function looksLikeTask(text: string): boolean {
  if (planLocally(text, 'en')?.steps.length) return true;
  return /\b(create|make|build|export|remind|schedule|write|open|search|compare|summarize|add a goal|save|generate|draft|track|browse|delete|run|send|organize|draw|crea|fammi|ricordami|esporta|apri|vai|cerca|trova|mostra|elenca|scrivi|salva|genera|avvia|lancia|fai)\b/i.test(
    text,
  ) || Boolean(extractWebsiteTarget(text) && /\b(apri|open|vai|go|browse)\b/i.test(text));
}

export function guidanceText(lang: Language, modelDetail: string): string {
  if (lang === 'it') {
    return [
      'ALE AI non ha un modello collegato, quindi non inventerò una risposta.',
      '',
      'Posso comunque usare gli strumenti locali: spazi, obiettivi, promemoria, file ed esportazioni.',
      'Per conversare, avvia Ollama e scarica un modello adatto a questo computer (16 GB di RAM, GTX 1070 Ti), per esempio:',
      '',
      'ollama pull qwen2.5:7b',
      '',
      'Oppure aggiungi una chiave API cloud in Impostazioni. Nulla viene inviato a un modello cloud finché non lo fai.',
      modelDetail ? `\n${modelDetail}` : '',
    ].join('\n');
  }
  return [
    "ALE AI doesn't have a model connected yet, so I won't invent an answer.",
    '',
    'You can still use local tools: spaces, goals, reminders, files, and exports.',
    'For conversation, start Ollama and pull a model that fits this PC (16 GB RAM, GTX 1070 Ti), for example:',
    '',
    'ollama pull qwen2.5:7b',
    '',
    'Or add a cloud API key in Settings. Nothing is sent to a cloud model until you do.',
    modelDetail ? `\n${modelDetail}` : '',
  ].join('\n');
}

export function planLocally(text: string, lang: Language): PlanResult | null {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();

  if (/^(create|make|build|crea|fammi)\b.*\b(space|spazio)\b/i.test(trimmed) && !matchTemplate(trimmed)) {
    return {
      reply: lang === 'it' ? 'Quale spazio devo creare?' : 'Which space should I build?',
      clarifyingQuestion:
        lang === 'it'
          ? 'Dimmi se vuoi un planner scolastico, un tracker dei compiti, delle abitudini, dei risparmi, una lista della spesa, un progetto o un viaggio.'
          : 'Tell me whether you want a school planner, homework tracker, habit tracker, savings tracker, shopping list, project manager, or travel planner.',
      steps: [],
      kind: 'clarify',
    };
  }

  const template = matchTemplate(trimmed);
  if (template && /\b(create|make|build|crea|fammi|add)\b/i.test(trimmed)) {
    const named = trimmed.match(/\b(?:called|named|chiamat[oa])\s+(.+)$/i);
    const title = named?.[1]?.trim().slice(0, 80);
    return stepPlan(
      lang === 'it' ? 'Creerò lo spazio dopo la tua approvazione.' : "I'll create the space after you approve it.",
      {
        tool: 'space.create',
        args: { template, title: title ?? '' },
        description: `Create the ${template} space`,
        reason: 'You asked ALE AI to build this space.',
        consequences: 'A new interactive space is saved on this computer.',
      },
    );
  }

  const remind = trimmed.match(/^(?:remind me to|ricordami di)\s+(.+?)(?:\s+(?:in|tra)\s+(\d+)\s+(?:minutes?|minuti))?\.?$/i);
  if (remind) {
    const minutes = remind[2] ? Number(remind[2]) : 30;
    return stepPlan(lang === 'it' ? 'Imposterò il promemoria dopo la tua approvazione.' : "I'll set the reminder after you approve it.", {
      tool: 'reminder.create',
      args: { title: remind[1].trim(), dueInMinutes: minutes },
      description: `Remind you to ${remind[1].trim()}`,
      reason: 'You asked for a reminder.',
      consequences: 'A local reminder is saved and will notify you on this computer.',
    });
  }

  const goal = trimmed.match(/^(?:add|create|set)(?: a)? goal(?: to)?\s+(.+)$/i) || trimmed.match(/^aggiungi(?: un)? obiettivo\s+(.+)$/i);
  if (goal) {
    return stepPlan(lang === 'it' ? 'Aggiungerò l’obiettivo dopo la tua approvazione.' : "I'll add the goal after you approve it.", {
      tool: 'goal.create',
      args: { title: goal[1].trim(), description: '', milestones: [] },
      description: `Create the goal ${goal[1].trim()}`,
      reason: 'You asked ALE AI to track this goal.',
      consequences: 'A goal is saved on this computer.',
    });
  }

  const file =
    trimmed.match(/^(?:create|write|make)(?: a)? (?:markdown |text )?file (?:called |named )?([A-Za-z0-9_./-]+)(?: with (?:content |text )?([\s\S]+))?$/i) ||
    trimmed.match(/^(?:crea|scrivi|fammi)(?: un)? file (?:chiamato |di nome )?([A-Za-z0-9_./-]+)(?: con (?:contenuto |testo )?([\s\S]+))?$/i);
  if (file) {
    return stepPlan(lang === 'it' ? 'Scriverò il file dopo la tua approvazione.' : "I'll write the file after you approve it.", {
      tool: 'file.write',
      args: { path: file[1], content: file[2]?.trim() || '' },
      description: `Write ${file[1]}`,
      reason: 'You asked ALE AI to create this file.',
      consequences: 'A file is written inside the ALE workspace.',
    });
  }

  const exported =
    trimmed.match(/^export(?: a| an)? (pdf|markdown|csv|spreadsheet|presentation|docx|slides)(?: about| on| named)?\s+([\s\S]+)$/i) ||
    trimmed.match(/^(?:fammi|crea|esporta)(?: un| una)? (pdf|markdown|csv|docx|documento)(?: su| di| chiamato)?\s+([\s\S]+)$/i);
  if (exported) {
    const format = normalizeFormat(exported[1] === 'documento' ? 'pdf' : exported[1]);
    return stepPlan(lang === 'it' ? 'Esporto il documento dopo la tua approvazione.' : "I'll export the document after you approve it.", {
      tool: 'document.export',
      args: { format, title: exported[2].trim().slice(0, 80), body: exported[2].trim() },
      description: `Export a ${format} about ${exported[2].trim().slice(0, 60)}`,
      reason: 'You asked ALE AI to create a document.',
      consequences: 'A file is written to the exports folder in the ALE workspace.',
    });
  }

  const image = trimmed.match(/^(?:draw|generate|create)(?: an| a)? image of\s+([\s\S]+)$/i);
  if (image) {
    return stepPlan("I'll make the image after you approve it.", {
      tool: 'image.make',
      args: { prompt: image[1].trim() },
      description: `Make an image of ${image[1].trim().slice(0, 60)}`,
      reason: 'You asked ALE AI to create an image.',
      consequences: 'An image file is saved in the ALE workspace. A cloud image model is used only if you configured one.',
    });
  }

  const query = searchQuery(trimmed);
  if (query) {
    return stepPlan(lang === 'it' ? 'Cercherò sul web dopo la tua approvazione.' : "I'll search the web after you approve it.", {
      tool: 'web.search',
      args: { query },
      description: `Search the web for ${query}`,
      reason: 'You asked ALE AI to search the web.',
      consequences: 'ALE AI sends this search to DuckDuckGo and shows the returned titles and links.',
    });
  }

  if (/\b(quali finestre|finestre aperte|app aperte|list windows|open windows|what windows)\b/i.test(trimmed)) {
    return stepPlan(lang === 'it' ? 'Elenco le finestre aperte dopo la tua approvazione.' : "I'll list open windows after you approve it.", {
      tool: 'windows.list',
      args: {},
      description: 'List open windows',
      reason: 'You asked which windows are open.',
      consequences: 'ALE AI reads the titles of open windows.',
    });
  }

  const appRequest = trimmed.match(/^(?:open|launch|start|apri|avvia|lancia)\s+(.+)$/i);
  if (appRequest) {
    const target = appRequest[1].replace(/[.?!]+$/g, '').trim();
    if (looksLikeAppName(target) || /^(notepad|calc|explorer|chrome|edge|msedge|spotify|code|vscode|paint|cmd|powershell)$/i.test(target)) {
      const name = resolveAppName(target);
      return stepPlan(lang === 'it' ? `Aprirò ${name} dopo la tua approvazione.` : `I'll open ${name} after you approve it.`, {
        tool: 'app.open',
        args: { name: target },
        description: `Open ${name}`,
        reason: 'You asked ALE AI to open this application.',
        consequences: 'This starts an application on this computer after approval.',
      });
    }
    try {
      const url = extractWebsiteTarget(target) ?? normalizeWebsite(target);
      return stepPlan(lang === 'it' ? `Aprirò ${url} dopo la tua approvazione.` : `I'll open ${url} after you approve it.`, {
        tool: 'browser.open',
        args: { url },
        description: `Open ${url}`,
        reason: 'You asked ALE AI to open this website.',
        consequences: 'ALE AI loads the page and, on Windows, opens it in the default browser after approval.',
      });
    } catch {
      // Fall through to the model planner for unknown targets.
    }
  }

  if (/\b(vai su|go to|visita)\b/i.test(trimmed)) {
    const url = extractWebsiteTarget(trimmed);
    if (url) {
      return stepPlan(lang === 'it' ? `Aprirò ${url} dopo la tua approvazione.` : `I'll open ${url} after you approve it.`, {
        tool: 'browser.open',
        args: { url },
        description: `Open ${url}`,
        reason: 'You asked ALE AI to open this website.',
        consequences: 'ALE AI loads the page and, on Windows, opens it in the default browser after approval.',
      });
    }
  }

  const summary = trimmed.match(/^summarize(?: file)?\s+([A-Za-z0-9_./-]+)$/i);
  if (summary) {
    return stepPlan("I'll read the file after you approve it.", {
      tool: 'file.summarize',
      args: { path: summary[1] },
      description: `Summarize ${summary[1]}`,
      reason: 'You asked for a summary of this file.',
      consequences: 'ALE AI reads the file inside the workspace.',
    });
  }

  if (/\bcompare\b/i.test(lower)) {
    const urls = trimmed.match(/https?:\/\/\S+/g) ?? [];
    if (urls.length >= 2) {
      return stepPlan("I'll compare those pages after you approve it.", {
        tool: 'browser.compare',
        args: { urls },
        description: 'Compare pages',
        reason: 'You asked ALE AI to compare these pages.',
        consequences: 'ALE AI fetches each page and looks for prices in the text.',
      });
    }
  }

  return null;
}

export async function createPlan(input: {
  text: string;
  history: ModelMessage[];
  memory: string;
  model: ModelClient;
  guardian: GuardianService;
  signal?: AbortSignal;
}): Promise<PlanResult> {
  const lang = input.guardian.language();
  const level = input.guardian.public().filterLevel;
  const safety = assessSafety(input.text, level, lang);
  if (safety.decision !== 'allow') {
    return { reply: safety.explanation, clarifyingQuestion: null, steps: [], kind: 'safety' };
  }

  const localFirst = planLocally(input.text, lang);
  if (localFirst?.steps.length) return localFirst;

  const availability = await input.model.available();
  const usable = availability.ok && (availability.provider !== 'ollama' || availability.selectedInstalled);
  if (usable) {
    try {
      const raw = await input.model.complete(plannerMessages(input.text, input.history, input.memory, lang), input.signal);
      const planned = parseModelPlan(raw);
      if (planned.steps.length || planned.clarifyingQuestion) return planned;
      const local = planLocally(input.text, lang);
      if (local) return local;
      return planned;
    } catch (error) {
      const local = planLocally(input.text, lang);
      if (local) return local;
      const message = error instanceof Error ? error.message : 'The model request failed.';
      return {
        reply: `${message}\n\n${guidanceText(lang, availability.detail)}`,
        clarifyingQuestion: null,
        steps: [],
        kind: 'guidance',
      };
    }
  }

  const local = planLocally(input.text, lang);
  if (local) return local;
  if (looksLikeTask(input.text)) {
    return {
      reply:
        lang === 'it'
          ? `Non posso pianificare questa richiesta senza un modello. ${guidanceText(lang, availability.detail)}`
          : `I can't plan that request without a model. ${guidanceText(lang, availability.detail)}`,
      clarifyingQuestion: null,
      steps: [],
      kind: 'guidance',
    };
  }
  return {
    reply: guidanceText(lang, availability.detail),
    clarifyingQuestion: null,
    steps: [],
    kind: 'guidance',
  };
}

export function parseModelPlan(raw: string): PlanResult {
  const stripped = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    const parsed = planSchema.parse(JSON.parse(stripped));
    const steps: PlanStep[] = [];
    for (const step of parsed.steps.slice(0, 8)) {
      if (!TOOL_NAMES.includes(step.tool)) continue;
      const args = validateToolArgs(step.tool, step.args);
      if (!args) continue;
      steps.push({
        id: randomId(),
        tool: step.tool,
        args,
        description: step.description || step.tool,
        reason: step.reason || 'The model proposed this step.',
        consequences: step.consequences || 'This step can change data or contact another service.',
        status: 'pending',
        attempts: 0,
      });
    }
    if (parsed.clarifyingQuestion) {
      return {
        reply: parsed.reply || parsed.clarifyingQuestion,
        clarifyingQuestion: parsed.clarifyingQuestion,
        steps: [],
        kind: 'clarify',
      };
    }
    return {
      reply: parsed.reply || (steps.length ? 'Here is the plan.' : stripped),
      clarifyingQuestion: null,
      steps,
      kind: steps.length ? 'plan' : 'chat',
    };
  } catch {
    return { reply: raw.trim(), clarifyingQuestion: null, steps: [], kind: 'chat' };
  }
}

function plannerMessages(text: string, history: ModelMessage[], memory: string, lang: Language): ModelMessage[] {
  const system = [
    'You are ALE, a personal AI companion with real local tools. Reply in the user\'s language.',
    'You CAN open websites, search the web, open Windows apps, manage workspace files, and create documents, spaces, and goals.',
    'Every action needs user approval in the Always Ask window. Never claim you cannot open sites or use the computer.',
    'You cannot change permissions, guardian settings, or complete purchases.',
    'Return JSON only with this shape:',
    '{"reply":"string","clarifyingQuestion":null,"steps":[{"tool":"name","args":{},"description":"","reason":"","consequences":""}]}',
    'If the user asks to open a site, search, open an app, or create a file, steps must contain the matching tool.',
    'If the user is only chatting, steps must be [] and reply is your answer.',
    'If required details are missing, set clarifyingQuestion and leave steps empty.',
    'Normalize websites: youtube -> https://www.youtube.com, google.com -> https://google.com.',
    'Use only these tools:',
    TOOL_DOCS,
    memory ? `User memory:\n${memory}` : '',
    `UI language: ${lang}`,
  ]
    .filter(Boolean)
    .join('\n');
  return [{ role: 'system', content: system }, ...history.slice(-12), { role: 'user', content: text }];
}

function stepPlan(reply: string, step: Omit<PlanStep, 'id' | 'status' | 'attempts'>): PlanResult {
  return {
    reply,
    clarifyingQuestion: null,
    kind: 'plan',
    steps: [{ ...step, id: randomId(), status: 'pending', attempts: 0 }],
  };
}

function normalizeFormat(value: string): string {
  const lower = value.toLowerCase();
  if (lower === 'spreadsheet') return 'xlsx';
  if (lower === 'presentation' || lower === 'slides') return 'slides';
  return lower;
}
