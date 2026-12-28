import { redactSecrets } from '../shared/redact';
import type { AgentRun, MascotState, PlanStep } from '../shared/types';
import type { Actor } from './auth';
import { errorMessage } from './errors';
import { createPlan, type PlanResult } from './planner';
import type { AleRuntime } from './runtime';
import { getTool } from './tools';

export class AgentService {
  private controllers = new Map<string, AbortController>();

  constructor(private readonly runtime: AleRuntime) {}

  start(goal: string, actor: Actor, conversationId?: string | null): { runId: string; done: Promise<AgentRun> } {
    this.runtime.guardian.assertReady();
    const conversation =
      conversationId && this.runtime.db.getConversation(conversationId)
        ? this.runtime.db.getConversation(conversationId)
        : this.runtime.db.createConversation(goal.slice(0, 48) || 'New chat', this.runtime.now().toISOString());
    const run = this.runtime.db.createRun({
      conversationId: conversation?.id ?? null,
      goal,
      now: this.runtime.now().toISOString(),
    });
    const controller = new AbortController();
    this.controllers.set(run.id, controller);
    const generation = this.runtime.stopGeneration;
    const done = this.execute(run.id, goal, actor, controller, generation);
    return { runId: run.id, done };
  }

  abortAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.runtime.os.killAll();
  }

  private async execute(
    runId: string,
    goal: string,
    actor: Actor,
    controller: AbortController,
    generation: number,
  ): Promise<AgentRun> {
    const run = this.runtime.db.getRun(runId);
    if (!run) throw new Error('Run missing');
    try {
      this.runtime.setMascot('blinking');
      this.runtime.setMascot('thinking');
      run.status = 'running';
      this.save(run);

      const history = run.conversationId
        ? this.runtime.db.listMessages(run.conversationId).slice(-12).map((message) => ({
            role: message.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: redactSecrets(message.content).slice(0, 4000),
          }))
        : [];
      const memory = this.runtime.db
        .listMemory()
        .filter((item) => item.enabled)
        .map((item) => `- ${item.content}`)
        .join('\n')
        .slice(0, 4000);

      const plan = await createPlan({
        text: goal,
        history,
        memory,
        model: this.runtime.model,
        guardian: this.runtime.guardian,
        signal: controller.signal,
      });
      run.reply = plan.reply;
      run.clarifyingQuestion = plan.clarifyingQuestion;
      run.steps = plan.steps;
      if (plan.kind === 'safety') {
        run.status = 'blocked';
        this.runtime.setMascot('confused');
        this.finishMessage(run, plan.reply, 'safety');
        this.save(run);
        return run;
      }
      if (plan.clarifyingQuestion) {
        run.status = 'needs_input';
        this.runtime.setMascot('confused');
        this.finishMessage(run, plan.clarifyingQuestion, 'chat');
        this.save(run);
        return run;
      }
      if (plan.steps.length === 0) {
        run.status = 'done';
        this.runtime.setMascot(plan.kind === 'guidance' ? 'idle' : 'talking');
        this.finishMessage(run, plan.reply, plan.kind === 'guidance' ? 'guidance' : 'chat');
        this.runtime.setMascot('idle');
        this.save(run);
        return run;
      }

      for (let index = 0; index < run.steps.length; index += 1) {
        if (controller.signal.aborted || this.runtime.stopGeneration !== generation) {
          run.status = 'stopped';
          run.steps[index].status = 'stopped';
          this.save(run);
          this.runtime.setMascot('idle');
          return run;
        }
        const step = run.steps[index];
        const outcome = await this.runStep(run, step, index, actor, controller, generation);
        if (outcome === 'stopped') {
          run.status = 'stopped';
          this.save(run);
          this.runtime.setMascot('idle');
          return run;
        }
        this.save(run);
      }

      const failed = run.steps.some((step) => step.status === 'failed');
      const rejected = run.steps.every((step) => step.status === 'rejected' || step.status === 'skipped');
      run.status = failed ? 'failed' : rejected ? 'blocked' : 'done';
      const report = this.report(run);
      run.reply = `${run.reply}\n\n${report}`.trim();
      this.finishMessage(run, run.reply, 'report');
      this.notify(failed ? 'ALE AI hit a problem' : 'ALE AI finished', report);
      this.runtime.setMascot(failed ? 'error' : rejected ? 'confused' : 'celebrating');
      this.save(run);
      return run;
    } catch (error) {
      run.status = controller.signal.aborted ? 'stopped' : 'failed';
      run.error = errorMessage(error);
      this.save(run);
      this.runtime.setMascot(run.status === 'stopped' ? 'idle' : 'error');
      return run;
    } finally {
      this.controllers.delete(runId);
    }
  }

  private async runStep(
    run: AgentRun,
    step: PlanStep,
    index: number,
    actor: Actor,
    controller: AbortController,
    generation: number,
  ): Promise<'ok' | 'stopped'> {
    const tool = getTool(step.tool);
    const preview = tool.preview(step.args, this.runtime);
    step.status = 'awaiting_permission';
    run.status = 'awaiting_permission';
    this.save(run);
    this.runtime.setMascot('waiting_permission');
    const request = this.runtime.permissions.propose(
      {
        actionType: preview.actionType,
        description: step.description,
        reason: step.reason,
        target: preview.target,
        files: preview.files,
        preview: preview.preview,
        consequences: preview.consequences || step.consequences,
        payload: { tool: step.tool, args: step.args },
        runId: run.id,
        stepId: step.id,
      },
      actor,
    );
    const decision =
      request.status === 'pending'
        ? await this.runtime.permissions.waitFor(request.id, controller.signal, generation, () => this.runtime.stopGeneration)
        : request.status;
    if (decision === 'stopped') {
      step.status = 'stopped';
      return 'stopped';
    }
    if (decision !== 'approved') {
      step.status = decision === 'rejected' ? 'rejected' : 'skipped';
      step.error = decision === 'denied' ? request.consequences : `The request was ${decision}.`;
      return 'ok';
    }

    const approved = this.runtime.permissions.assertApproved(request.id);
    const payload = approved.payload as { tool?: string; args?: Record<string, unknown> };
    if (payload.tool !== step.tool) {
      step.status = 'failed';
      step.error = 'The approved payload no longer matches this step.';
      return 'ok';
    }

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      step.attempts = attempt;
      step.status = 'running';
      run.status = 'running';
      this.save(run);
      this.runtime.setMascot(poseForStep(tool.mascot, index));
      try {
        const result = await tool.run(payload.args ?? step.args, this.runtime, controller.signal);
        step.result = redactResult(result);
        step.status = 'done';
        step.error = undefined;
        return 'ok';
      } catch (error) {
        step.error = errorMessage(error);
        if (attempt === 1 && isRetryable(step.error)) {
          this.runtime.setMascot('breathing');
          await delay(40);
          continue;
        }
        step.status = 'failed';
        this.runtime.setMascot('error');
        return 'ok';
      }
    }
    return 'ok';
  }

  private save(run: AgentRun): void {
    run.updatedAt = this.runtime.now().toISOString();
    this.runtime.db.saveRun(run);
    const fresh = this.runtime.db.getRun(run.id);
    if (fresh) this.runtime.bus.emit({ type: 'run', run: fresh });
  }

  private finishMessage(run: AgentRun, content: string, kind: 'chat' | 'guidance' | 'safety' | 'report'): void {
    if (!run.conversationId) return;
    this.runtime.db.addMessage({
      conversationId: run.conversationId,
      role: 'assistant',
      content,
      kind,
      attachments: [],
      createdAt: this.runtime.now().toISOString(),
    });
  }

  private report(run: AgentRun): string {
    const lines = run.steps.map((step, index) => {
      const detail = step.error ? ` — ${step.error}` : '';
      const result = summarizeResult(step.result);
      return `${index + 1}. ${step.description} — ${step.status}${detail}${result ? `\n${result}` : ''}`;
    });
    return `Completed work:\n${lines.join('\n')}`;
  }

  private notify(title: string, body: string): void {
    const notification = this.runtime.db.addNotification(title, body.slice(0, 500), 'run', this.runtime.now().toISOString());
    this.runtime.bus.emit({ type: 'notification', notification });
  }
}

function poseForStep(toolPose: MascotState, index: number): MascotState {
  if (toolPose === 'typing' || toolPose === 'reading' || toolPose === 'browsing') return toolPose;
  return index > 0 ? 'walking' : toolPose;
}

function isRetryable(message: string): boolean {
  return /busy|timeout|temporar|ECONNRESET|EAI_AGAIN/i.test(message);
}

function summarizeResult(result: unknown): string {
  if (!result) return '';
  if (typeof result === 'string') return result.slice(0, 800);
  if (typeof result !== 'object') return '';
  const value = result as Record<string, unknown>;
  if (typeof value.url === 'string') {
    const launch = typeof value.launchMessage === 'string' ? ` ${value.launchMessage}` : '';
    const title = typeof value.title === 'string' ? ` ${value.title}` : '';
    return `Opened ${value.url}.${title}${launch}`.trim();
  }
  if (Array.isArray(value.results)) {
    return value.results
      .slice(0, 5)
      .map((item) => {
        const hit = item as { title?: string; url?: string };
        return `- ${hit.title ?? 'Result'}: ${hit.url ?? ''}`;
      })
      .join('\n');
  }
  if (typeof value.message === 'string') return value.message;
  if (typeof value.path === 'string') return `File: ${value.path}`;
  return '';
}

function redactResult(result: unknown): unknown {
  if (typeof result === 'string') return redactSecrets(result);
  try {
    return JSON.parse(redactSecrets(JSON.stringify(result)));
  } catch {
    return result;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type { PlanResult };
