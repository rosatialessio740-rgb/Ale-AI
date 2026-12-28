import { z } from 'zod';
import { unifiedDiff } from '../shared/diff';
import { matchTemplate, templateSpace } from '../shared/spaces';
import type { ActionType, MascotState } from '../shared/types';
import { redactSecrets } from '../shared/redact';
import type { AleRuntime } from './runtime';
import { AleError } from './errors';
import { buildSvg } from './documents';
import { extractiveSummary } from './uploads';
import { searchWeb } from './search';
import { normalizeWebsite } from './urls';
import { resolveAppName } from './apps';

export interface ToolPreview {
  actionType: ActionType;
  target: string;
  files: string[];
  preview: string;
  consequences: string;
}

export interface ToolDef {
  name: string;
  mascot: MascotState;
  description: string;
  schema: z.ZodType<Record<string, unknown>>;
  preview: (args: Record<string, unknown>, runtime: AleRuntime) => ToolPreview;
  run: (args: Record<string, unknown>, runtime: AleRuntime, signal: AbortSignal) => Promise<unknown>;
}

const tools: ToolDef[] = [
  {
    name: 'file.write',
    mascot: 'typing',
    description: 'Write a text file in the workspace. args: path, content',
    schema: z.object({ path: z.string().min(1).max(240), content: z.string().max(200_000) }),
    preview: (args, runtime) => {
      const rel = String(args.path);
      const content = String(args.content ?? '');
      const exists = runtime.workspace.exists(rel);
      const before = exists ? runtime.workspace.readText(rel) : '';
      return {
        actionType: exists ? 'modify_file' : 'create_file',
        target: rel,
        files: [rel],
        preview: exists ? unifiedDiff(rel, before, content) : content,
        consequences: exists
          ? 'This replaces the current file. The preview shows the change.'
          : 'This creates a new file inside the ALE workspace.',
      };
    },
    run: async (args, runtime) => {
      if (runtime.faults.failWrites > 0) {
        runtime.faults.failWrites -= 1;
        throw new Error('disk busy');
      }
      return runtime.workspace.writeText(String(args.path), String(args.content ?? ''));
    },
  },
  {
    name: 'file.read',
    mascot: 'reading',
    description: 'Read a text file in the workspace. args: path',
    schema: z.object({ path: z.string().min(1).max(240) }),
    preview: (args) => ({
      actionType: 'read_file',
      target: String(args.path),
      files: [String(args.path)],
      preview: `Read ${String(args.path)}`,
      consequences: 'ALE AI reads this workspace file. Secrets in the text are redacted before a model sees them.',
    }),
    run: async (args, runtime) => ({ path: args.path, content: redactSecrets(runtime.workspace.readText(String(args.path))) }),
  },
  {
    name: 'file.delete',
    mascot: 'typing',
    description: 'Delete a file in the workspace. args: path',
    schema: z.object({ path: z.string().min(1).max(240) }),
    preview: (args, runtime) => ({
      actionType: 'delete_file',
      target: String(args.path),
      files: [String(args.path)],
      preview: runtime.workspace.exists(String(args.path)) ? runtime.workspace.readText(String(args.path)).slice(0, 4000) : '',
      consequences: 'This permanently deletes the file from the ALE workspace.',
    }),
    run: async (args, runtime) => {
      runtime.workspace.deleteFile(String(args.path));
      return { deleted: args.path };
    },
  },
  {
    name: 'file.summarize',
    mascot: 'reading',
    description: 'Summarize a workspace file. args: path',
    schema: z.object({ path: z.string().min(1).max(240) }),
    preview: (args) => ({
      actionType: 'read_file',
      target: String(args.path),
      files: [String(args.path)],
      preview: `Summarize ${String(args.path)}`,
      consequences: 'ALE AI reads the file and writes a summary.',
    }),
    run: async (args, runtime, signal) => {
      const text = redactSecrets(runtime.workspace.readText(String(args.path)));
      const availability = await runtime.model.available();
      if (availability.ok && (availability.provider !== 'ollama' || availability.selectedInstalled)) {
        const summary = await runtime.model.complete(
          [
            { role: 'system', content: 'Summarize the document in the user language. Do not invent facts.' },
            { role: 'user', content: text.slice(0, 12_000) },
          ],
          signal,
        );
        return { summary, source: 'model' };
      }
      return { summary: extractiveSummary(text), source: 'extractive' };
    },
  },
  {
    name: 'space.create',
    mascot: 'typing',
    description: 'Create a custom space from a template. args: template, title',
    schema: z.object({ template: z.string().min(1).max(40), title: z.string().max(80).optional() }),
    preview: (args) => ({
      actionType: 'space_write',
      target: String(args.template),
      files: [],
      preview: `Create space ${String(args.title || args.template)}`,
      consequences: 'A new interactive space is saved on this computer.',
    }),
    run: async (args, runtime) => {
      const template = String(args.template);
      const definition = templateSpace(template, args.title ? String(args.title) : undefined);
      return runtime.db.addSpace({
        name: definition.title,
        description: definition.subtitle,
        template,
        definition,
        now: runtime.now().toISOString(),
      });
    },
  },
  {
    name: 'memory.remember',
    mascot: 'typing',
    description: 'Save a long-term memory. args: content',
    schema: z.object({ content: z.string().min(1).max(2000) }),
    preview: (args) => ({
      actionType: 'memory_write',
      target: 'memory',
      files: [],
      preview: String(args.content),
      consequences: 'This memory can be included in later conversations. You can edit or delete it.',
    }),
    run: async (args, runtime) => {
      const now = runtime.now().toISOString();
      return runtime.db.addMemory({
        kind: 'fact',
        content: String(args.content),
        source: 'agent',
        enabled: true,
        createdAt: now,
        updatedAt: now,
      });
    },
  },
  {
    name: 'goal.create',
    mascot: 'typing',
    description: 'Create a goal. args: title, description, milestones',
    schema: z.object({
      title: z.string().min(1).max(160),
      description: z.string().max(2000).optional(),
      milestones: z.array(z.string().max(160)).max(12).optional(),
    }),
    preview: (args) => ({
      actionType: 'goal_write',
      target: String(args.title),
      files: [],
      preview: String(args.title),
      consequences: 'A goal is saved on this computer.',
    }),
    run: async (args, runtime) => {
      const goal = runtime.db.addGoal(String(args.title), String(args.description ?? ''), runtime.now().toISOString());
      for (const milestone of (args.milestones as string[] | undefined) ?? []) {
        runtime.db.addMilestone(goal.id, milestone);
      }
      return runtime.db.getGoal(goal.id);
    },
  },
  {
    name: 'reminder.create',
    mascot: 'typing',
    description: 'Create a reminder. args: title, dueInMinutes',
    schema: z.object({ title: z.string().min(1).max(200), dueInMinutes: z.number().min(1).max(60 * 24 * 30) }),
    preview: (args) => ({
      actionType: 'reminder_write',
      target: String(args.title),
      files: [],
      preview: `${String(args.title)} in ${String(args.dueInMinutes)} minutes`,
      consequences: 'A local reminder is saved. ALE AI will notify you on this computer when it is due.',
    }),
    run: async (args, runtime) => {
      const due = new Date(runtime.now().getTime() + Number(args.dueInMinutes) * 60_000).toISOString();
      return runtime.db.addReminder(String(args.title), due, runtime.now().toISOString());
    },
  },
  {
    name: 'document.export',
    mascot: 'typing',
    description: 'Export a document. args: format, title, body',
    schema: z.object({
      format: z.enum(['pdf', 'markdown', 'csv', 'xlsx', 'docx', 'slides', 'svg', 'code']),
      title: z.string().min(1).max(80),
      body: z.string().max(40_000),
    }),
    preview: (args) => ({
      actionType: 'export_document',
      target: String(args.title),
      files: [],
      preview: String(args.body).slice(0, 4000),
      consequences: 'A document file is written to the exports folder.',
    }),
    run: async (args, runtime) =>
      runtime.documents.export({
        format: args.format as 'pdf',
        title: String(args.title),
        body: String(args.body),
      }),
  },
  {
    name: 'image.make',
    mascot: 'typing',
    description: 'Create an image. args: prompt',
    schema: z.object({ prompt: z.string().min(1).max(500) }),
    preview: (args) => ({
      actionType: 'export_document',
      target: String(args.prompt).slice(0, 80),
      files: [],
      preview: String(args.prompt),
      consequences: 'An image is saved locally. A configured image provider is used only if its key is saved.',
    }),
    run: async (args, runtime) => runtime.makeImage(String(args.prompt)),
  },
  {
    name: 'browser.open',
    mascot: 'browsing',
    description: 'Open a website by URL, domain, or common name such as youtube. args: url',
    schema: z.object({ url: z.string().min(1).max(2000) }),
    preview: (args) => {
      const url = safeNormalize(String(args.url));
      return {
        actionType: 'browser_navigate',
        target: url,
        files: [],
        preview: url,
        consequences: 'ALE AI loads this page in its browser agent and, on Windows, opens it in the default browser after you approve.',
      };
    },
    run: async (args, runtime) => {
      runtime.browser.assertAgentMayAct();
      const url = normalizeWebsite(String(args.url));
      const page = await runtime.browser.open(url);
      const launched = await runtime.os.openUrl(url);
      return {
        url,
        title: page.title,
        mode: page.mode,
        detail: page.detail,
        excerpt: page.text.slice(0, 500),
        launchedOnScreen: launched.ok,
        launchMessage: launched.message,
      };
    },
  },
  {
    name: 'web.search',
    mascot: 'browsing',
    description: 'Search the web and return real result titles and URLs. args: query',
    schema: z.object({ query: z.string().min(1).max(300) }),
    preview: (args) => ({
      actionType: 'browser_navigate',
      target: String(args.query),
      files: [],
      preview: `Search the web for ${String(args.query)}`,
      consequences: 'ALE AI sends this search to DuckDuckGo and shows the returned titles and links.',
    }),
    run: async (args, runtime) => {
      const results = await searchWeb(String(args.query), runtimeFetch(runtime));
      return { query: args.query, results };
    },
  },
  {
    name: 'browser.compare',
    mascot: 'browsing',
    description: 'Compare pages and look for prices. args: urls',
    schema: z.object({ urls: z.array(z.string().url()).min(2).max(5) }),
    preview: (args) => ({
      actionType: 'browser_navigate',
      target: (args.urls as string[]).join(', '),
      files: [],
      preview: (args.urls as string[]).join('\n'),
      consequences: 'ALE AI fetches each page and reports prices found by pattern match.',
    }),
    run: async (args, runtime) => {
      runtime.browser.assertAgentMayAct();
      return runtime.browser.compare(args.urls as string[]);
    },
  },
  {
    name: 'notes.write',
    mascot: 'typing',
    description: 'Write a Markdown note. args: title, content',
    schema: z.object({ title: z.string().min(1).max(80), content: z.string().max(20_000) }),
    preview: (args) => ({
      actionType: 'create_file',
      target: `Notes/${String(args.title)}`,
      files: [],
      preview: String(args.content),
      consequences: 'A Markdown note is saved in the ALE workspace.',
    }),
    run: async (args, runtime) => runtime.connectors.writeNote(String(args.title), String(args.content)),
  },
  {
    name: 'tasks.add',
    mascot: 'typing',
    description: 'Add a local task. args: title',
    schema: z.object({ title: z.string().min(1).max(200) }),
    preview: (args) => ({
      actionType: 'goal_write',
      target: String(args.title),
      files: [],
      preview: String(args.title),
      consequences: 'A task is saved on this computer.',
    }),
    run: async (args, runtime) => runtime.db.addTask(String(args.title), runtime.now().toISOString()),
  },
  {
    name: 'calendar.add',
    mascot: 'typing',
    description: 'Add a local calendar event. args: title, startsAt',
    schema: z.object({ title: z.string().min(1).max(160), startsAt: z.string().min(4).max(40), notes: z.string().max(2000).optional() }),
    preview: (args) => ({
      actionType: 'calendar_write',
      target: String(args.title),
      files: [],
      preview: `${String(args.title)} at ${String(args.startsAt)}`,
      consequences: 'An event is saved on the local calendar.',
    }),
    run: async (args, runtime) =>
      runtime.db.addCalendarEvent(String(args.title), String(args.startsAt), String(args.notes ?? ''), runtime.now().toISOString()),
  },
  {
    name: 'script.run',
    mascot: 'typing',
    description: 'Run a script in the workspace. args: script, shell',
    schema: z.object({ script: z.string().min(1).max(32_000), shell: z.enum(['bash', 'powershell']).optional() }),
    preview: (args) => ({
      actionType: 'run_script',
      target: String(args.shell ?? 'bash'),
      files: [],
      preview: String(args.script),
      consequences:
        'This script runs as you and can read your files. Review every line. Catastrophic patterns are blocked even after approval.',
    }),
    run: async (args, runtime) =>
      runtime.os.runScript(String(args.script), (args.shell as 'bash' | 'powershell' | undefined) ?? 'bash', runtime.now().getTime().toString()),
  },
  {
    name: 'app.open',
    mascot: 'walking',
    description: 'Open an installed application by name. args: name',
    schema: z.object({ name: z.string().min(1).max(60) }),
    preview: (args) => {
      const name = resolveAppName(String(args.name));
      return {
        actionType: 'open_app',
        target: name,
        files: [],
        preview: `Open ${name}`,
        consequences: 'This starts an application on this computer. On non-Windows systems nothing is launched.',
      };
    },
    run: async (args, runtime) => runtime.os.openApp(String(args.name)),
  },
  {
    name: 'windows.list',
    mascot: 'reading',
    description: 'List open window titles.',
    schema: z.object({}),
    preview: () => ({
      actionType: 'list_windows',
      target: 'windows',
      files: [],
      preview: 'List window titles',
      consequences: 'ALE AI reads the titles of open windows. On non-Windows systems this is unavailable.',
    }),
    run: async (_args, runtime) => runtime.os.listWindows(),
  },
  {
    name: 'mail.send',
    mascot: 'typing',
    description: 'Send email through configured SMTP. args: to, subject, text',
    schema: z.object({ to: z.string().email().max(200), subject: z.string().max(200), text: z.string().max(20_000) }),
    preview: (args) => ({
      actionType: 'send_message',
      target: String(args.to),
      files: [],
      preview: `${String(args.subject)}\n\n${String(args.text)}`,
      consequences: 'This sends a message outside this computer using the configured mail account.',
    }),
    run: async (args, runtime) =>
      runtime.connectors.sendMail({ to: String(args.to), subject: String(args.subject), text: String(args.text) }),
  },
];

export const TOOL_NAMES = tools.map((tool) => tool.name);
export const TOOL_DOCS = tools.map((tool) => `- ${tool.name}: ${tool.description}`).join('\n');

export function getTool(name: string): ToolDef {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new AleError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
  return tool;
}

export function validateToolArgs(name: string, args: unknown): Record<string, unknown> | null {
  const tool = tools.find((item) => item.name === name);
  if (!tool) return null;
  const parsed = tool.schema.safeParse(args ?? {});
  return parsed.success ? parsed.data : null;
}

export function forbiddenToolNames(): string[] {
  return ['permissions.update', 'guardian.update', 'purchase', 'install'];
}

export function localSvgFallback(prompt: string): string {
  return buildSvg('ALE illustration', prompt);
}

export function templateFromText(text: string): string | null {
  return matchTemplate(text);
}

function safeNormalize(raw: string): string {
  try {
    return normalizeWebsite(raw);
  } catch {
    return raw;
  }
}

function runtimeFetch(runtime: AleRuntime): typeof fetch {
  return runtime.fetchImpl ?? fetch;
}
