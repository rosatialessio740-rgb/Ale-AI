export const MASCOT_STATES = [
  'idle',
  'blinking',
  'breathing',
  'listening',
  'thinking',
  'talking',
  'walking',
  'running',
  'typing',
  'reading',
  'browsing',
  'celebrating',
  'confused',
  'sleeping',
  'waiting_permission',
  'error',
] as const;

export type MascotState = (typeof MASCOT_STATES)[number];

export const ACTION_TYPES = [
  'open_url',
  'modify_file',
  'delete_file',
  'create_file',
  'run_script',
  'send_message',
  'connect_account',
  'external_upload',
  'install_software',
  'purchase',
  'open_app',
  'read_file',
  'memory_write',
  'space_write',
  'goal_write',
  'reminder_write',
  'browser_navigate',
  'browser_interact',
  'computer_control',
  'export_document',
  'calendar_write',
  'list_windows',
] as const;

export type ActionType = (typeof ACTION_TYPES)[number];
export type PolicyMode = 'ask' | 'allow' | 'deny';
export type AgeProfile = 'child' | 'teen' | 'standard';
export type FilterLevel = 'strict' | 'moderate' | 'standard';
export type Language = 'en' | 'it';
export type ThemeName = 'light' | 'dark';

export type PermissionStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'stopped'
  | 'denied'
  | 'expired';

export interface PermissionRequest {
  id: string;
  actionType: ActionType;
  description: string;
  reason: string;
  target: string;
  files: string[];
  preview: string;
  consequences: string;
  payload: Record<string, unknown>;
  actionHash: string;
  status: PermissionStatus;
  requestedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  proposedBy: string;
  runId: string | null;
  stepId: string | null;
}

export interface PermissionRule {
  actionType: ActionType;
  mode: PolicyMode;
  updatedAt: string;
  updatedBy: string;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  kind: 'chat' | 'guidance' | 'plan' | 'safety' | 'report';
  attachments: AttachmentMeta[];
  createdAt: string;
}

export interface AttachmentMeta {
  id: string;
  name: string;
  mime: string;
  path: string;
  extracted: boolean;
}

export interface MemoryEntry {
  id: string;
  kind: 'fact' | 'preference' | 'note';
  content: string;
  source: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Goal {
  id: string;
  title: string;
  description: string;
  status: 'active' | 'paused' | 'done';
  progress: number;
  createdAt: string;
  updatedAt: string;
  milestones: Milestone[];
}

export interface Milestone {
  id: string;
  goalId: string;
  title: string;
  done: boolean;
  ord: number;
}

export interface Reminder {
  id: string;
  title: string;
  dueAt: string;
  done: boolean;
  notified: boolean;
  createdAt: string;
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  read: boolean;
  kind: string;
  createdAt: string;
}

export type SpaceBlock =
  | { type: 'stats'; title?: string; items: { id: string; label: string; value: string }[] }
  | {
      type: 'checklist';
      title: string;
      items: { id: string; label: string; done: boolean; meta?: string }[];
    }
  | { type: 'notes'; title: string; text: string }
  | { type: 'meter'; title: string; label: string; value: number; max: number }
  | { type: 'list'; title: string; placeholder: string; items: { id: string; text: string }[] }
  | {
      type: 'habits';
      title: string;
      habits: { id: string; name: string; checks: boolean[] }[];
    }
  | {
      type: 'savings';
      title: string;
      goal: number;
      currency: string;
      entries: { id: string; label: string; amount: number }[];
    }
  | {
      type: 'schedule';
      title: string;
      items: { id: string; day: string; time: string; title: string }[];
    };

export interface SpaceDef {
  version: 1;
  title: string;
  subtitle: string;
  blocks: SpaceBlock[];
}

export interface SpaceRecord {
  id: string;
  name: string;
  description: string;
  template: string;
  definition: SpaceDef;
  createdAt: string;
  updatedAt: string;
}

export interface SpaceTemplate {
  id: string;
  name: string;
  description: string;
}

export interface ConnectorInfo {
  id: string;
  type: string;
  name: string;
  status: 'ready' | 'not_configured' | 'awaiting_oauth' | 'error' | 'disabled';
  statusDetail: string;
  permissions: { read: boolean; write: boolean };
  config: Record<string, string>;
}

export interface PlanStep {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  description: string;
  reason: string;
  consequences: string;
  status:
    | 'pending'
    | 'awaiting_permission'
    | 'running'
    | 'done'
    | 'failed'
    | 'rejected'
    | 'stopped'
    | 'skipped';
  result?: unknown;
  error?: string;
  attempts: number;
}

export interface AgentRun {
  id: string;
  conversationId: string | null;
  goal: string;
  status: 'queued' | 'running' | 'awaiting_permission' | 'needs_input' | 'done' | 'failed' | 'stopped' | 'blocked';
  reply: string;
  clarifyingQuestion: string | null;
  steps: PlanStep[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuardianPublic {
  profile: AgeProfile;
  pinSet: boolean;
  retentionDays: number;
  allowVoice: boolean;
  allowBrowser: boolean;
  allowComputerControl: boolean;
  allowExternalConnectors: boolean;
  allowPurchases: false;
  filterLevel: FilterLevel;
  guardianName: string;
  setupComplete: boolean;
  updatedAt: string;
}

export interface ModelSettings {
  provider: 'ollama' | 'openai' | 'anthropic' | 'gemini';
  ollamaUrl: string;
  ollamaModel: string;
  ollamaNumCtx: number;
  ollamaNumGpu: number;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicModel: string;
  geminiModel: string;
  temperature: number;
  whisperUrl: string;
}

export interface ModelStatus {
  ok: boolean;
  provider: string;
  model: string;
  detail: string;
  models: string[];
  selectedInstalled: boolean;
}

export interface OllamaPreset {
  id: string;
  label: string;
  detail: string;
  numCtx: number;
  numGpu: number;
}

export interface UiSettings {
  language: Language;
  theme: ThemeName;
  reducedMotion: boolean;
  readAloud: boolean;
  lanPairing: boolean;
}

export interface DocumentRecord {
  id: string;
  title: string;
  format: string;
  path: string;
  createdAt: string;
}

export interface JobRecord {
  id: string;
  kind: string;
  title: string;
  status: 'active' | 'paused' | 'stopped' | 'done' | 'error';
  payload: Record<string, unknown>;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastHash: string | null;
  createdAt: string;
}

export interface BrowserState {
  mode: 'idle' | 'playwright' | 'http' | 'unavailable';
  url: string;
  title: string;
  text: string;
  userDriving: boolean;
  running: boolean;
  detail: string;
  hasScreenshot: boolean;
}

export interface AuditEvent {
  id: string;
  ts: string;
  actor: string;
  event: string;
  detail: Record<string, unknown>;
}

export interface ConcernReport {
  id: string;
  message: string;
  createdAt: string;
}

export type ServerEvent =
  | { type: 'mascot'; state: MascotState; mouthOpen: number }
  | { type: 'approval'; request: PermissionRequest }
  | { type: 'approval-resolved'; request: PermissionRequest }
  | { type: 'run'; run: AgentRun }
  | { type: 'notification'; notification: AppNotification }
  | { type: 'stop'; reason: string }
  | { type: 'browser'; state: BrowserState };

export interface ApiErrorBody {
  error: { code: string; message: string };
}
