import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type {
  ActionType,
  AgeProfile,
  AgentRun,
  AppNotification,
  AttachmentMeta,
  AuditEvent,
  ChatMessage,
  ConcernReport,
  ConnectorInfo,
  Conversation,
  DocumentRecord,
  FilterLevel,
  Goal,
  JobRecord,
  MemoryEntry,
  Milestone,
  PermissionRequest,
  PermissionRule,
  PermissionStatus,
  PlanStep,
  PolicyMode,
  Reminder,
  SpaceDef,
  SpaceRecord,
} from '../shared/types';
import { SCHEMA } from './schema';
import { randomId } from './secrets';

const originalEmitWarning = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
  const message = typeof warning === 'string' ? warning : warning.message;
  if (message.includes('SQLite')) return;
  return (originalEmitWarning as (warning: string | Error, ...rest: unknown[]) => void)(warning, ...args);
}) as typeof process.emitWarning;

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
type DatabaseSync = InstanceType<typeof DatabaseSync>;

type Row = Record<string, unknown>;

function rowOf(value: unknown): Row | undefined {
  if (!value || typeof value !== 'object') return undefined;
  return { ...(value as Row) };
}

function rowsOf(values: unknown[]): Row[] {
  return values.map((value) => rowOf(value) ?? {});
}

function str(row: Row, key: string): string {
  const value = row[key];
  return value == null ? '' : String(value);
}

function num(row: Row, key: string): number {
  return Number(row[key] ?? 0);
}

function flag(row: Row, key: string): boolean {
  return Number(row[key] ?? 0) === 1;
}

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export interface GuardianRow {
  profile: AgeProfile;
  pinHash: string | null;
  pinSalt: string | null;
  retentionDays: number;
  allowVoice: boolean;
  allowBrowser: boolean;
  allowComputerControl: boolean;
  allowExternalConnectors: boolean;
  filterLevel: FilterLevel;
  guardianName: string;
  setupComplete: boolean;
  updatedAt: string;
}

export class AleDb {
  readonly db: DatabaseSync;
  readonly file: string;
  private closed = false;

  constructor(file: string) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 3000');
    try {
      this.db.exec('PRAGMA journal_mode = WAL');
    } catch {
      // WAL is unavailable on some filesystems; the database still works.
    }
    this.db.exec(SCHEMA);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  nowIso(now: Date): string {
    return now.toISOString();
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = rowOf(this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key));
    if (!row) return fallback;
    return parseJson(str(row, 'value_json'), fallback);
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value));
  }

  getGuardian(): GuardianRow | null {
    const row = rowOf(this.db.prepare('SELECT * FROM guardian WHERE id = 1').get());
    if (!row) return null;
    return {
      profile: str(row, 'profile') as AgeProfile,
      pinHash: row.pin_hash == null ? null : str(row, 'pin_hash'),
      pinSalt: row.pin_salt == null ? null : str(row, 'pin_salt'),
      retentionDays: num(row, 'retention_days'),
      allowVoice: flag(row, 'allow_voice'),
      allowBrowser: flag(row, 'allow_browser'),
      allowComputerControl: flag(row, 'allow_computer_control'),
      allowExternalConnectors: flag(row, 'allow_external_connectors'),
      filterLevel: str(row, 'filter_level') as FilterLevel,
      guardianName: str(row, 'guardian_name'),
      setupComplete: flag(row, 'setup_complete'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  saveGuardian(row: GuardianRow): void {
    this.db
      .prepare(
        `INSERT INTO guardian (
          id, profile, pin_hash, pin_salt, retention_days, allow_voice, allow_browser,
          allow_computer_control, allow_external_connectors, allow_purchases, filter_level,
          guardian_name, setup_complete, updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          profile = excluded.profile,
          pin_hash = excluded.pin_hash,
          pin_salt = excluded.pin_salt,
          retention_days = excluded.retention_days,
          allow_voice = excluded.allow_voice,
          allow_browser = excluded.allow_browser,
          allow_computer_control = excluded.allow_computer_control,
          allow_external_connectors = excluded.allow_external_connectors,
          allow_purchases = 0,
          filter_level = excluded.filter_level,
          guardian_name = excluded.guardian_name,
          setup_complete = excluded.setup_complete,
          updated_at = excluded.updated_at`,
      )
      .run(
        row.profile,
        row.pinHash,
        row.pinSalt,
        row.retentionDays,
        row.allowVoice ? 1 : 0,
        row.allowBrowser ? 1 : 0,
        row.allowComputerControl ? 1 : 0,
        row.allowExternalConnectors ? 1 : 0,
        row.filterLevel,
        row.guardianName,
        row.setupComplete ? 1 : 0,
        row.updatedAt,
      );
  }

  audit(ts: string, actor: string, event: string, detail: Record<string, unknown>): void {
    this.db
      .prepare('INSERT INTO audit_log (id, ts, actor, event, detail_json) VALUES (?, ?, ?, ?, ?)')
      .run(randomId(), ts, actor, event, JSON.stringify(detail));
  }

  listAudit(limit = 80): AuditEvent[] {
    return rowsOf(this.db.prepare('SELECT * FROM audit_log ORDER BY ts DESC LIMIT ?').all(limit)).map((row) => ({
      id: str(row, 'id'),
      ts: str(row, 'ts'),
      actor: str(row, 'actor'),
      event: str(row, 'event'),
      detail: parseJson(str(row, 'detail_json'), {}),
    }));
  }

  listRules(): PermissionRule[] {
    return rowsOf(this.db.prepare('SELECT * FROM permission_rules ORDER BY action_type').all()).map((row) => ({
      actionType: str(row, 'action_type') as ActionType,
      mode: str(row, 'mode') as PolicyMode,
      updatedAt: str(row, 'updated_at'),
      updatedBy: str(row, 'updated_by'),
    }));
  }

  getRule(actionType: string): PermissionRule | null {
    const row = rowOf(this.db.prepare('SELECT * FROM permission_rules WHERE action_type = ?').get(actionType));
    if (!row) return null;
    return {
      actionType: str(row, 'action_type') as ActionType,
      mode: str(row, 'mode') as PolicyMode,
      updatedAt: str(row, 'updated_at'),
      updatedBy: str(row, 'updated_by'),
    };
  }

  upsertRule(actionType: string, mode: PolicyMode, updatedAt: string, updatedBy: string): void {
    this.db
      .prepare(
        `INSERT INTO permission_rules (action_type, mode, updated_at, updated_by)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(action_type) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .run(actionType, mode, updatedAt, updatedBy);
  }

  insertRequest(request: PermissionRequest): void {
    this.db
      .prepare(
        `INSERT INTO permission_requests (
          id, action_type, description, reason, target, files_json, preview, consequences,
          payload_json, action_hash, status, requested_at, resolved_at, resolved_by, proposed_by, run_id, step_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        request.id,
        request.actionType,
        request.description,
        request.reason,
        request.target,
        JSON.stringify(request.files),
        request.preview,
        request.consequences,
        JSON.stringify(request.payload),
        request.actionHash,
        request.status,
        request.requestedAt,
        request.resolvedAt,
        request.resolvedBy,
        request.proposedBy,
        request.runId,
        request.stepId,
      );
  }

  getRequest(id: string): PermissionRequest | null {
    const row = rowOf(this.db.prepare('SELECT * FROM permission_requests WHERE id = ?').get(id));
    return row ? this.mapRequest(row) : null;
  }

  listRequests(limit = 100): PermissionRequest[] {
    return rowsOf(
      this.db.prepare('SELECT * FROM permission_requests ORDER BY requested_at DESC LIMIT ?').all(limit),
    ).map((row) => this.mapRequest(row));
  }

  pendingRequests(): PermissionRequest[] {
    return rowsOf(
      this.db.prepare(`SELECT * FROM permission_requests WHERE status = 'pending' ORDER BY requested_at ASC`).all(),
    ).map((row) => this.mapRequest(row));
  }

  resolveRequest(id: string, status: PermissionStatus, resolvedAt: string, resolvedBy: string): void {
    this.db
      .prepare(
        `UPDATE permission_requests SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'pending'`,
      )
      .run(status, resolvedAt, resolvedBy, id);
  }

  stopPending(resolvedAt: string): void {
    this.db
      .prepare(
        `UPDATE permission_requests SET status = 'stopped', resolved_at = ?, resolved_by = 'stop' WHERE status = 'pending'`,
      )
      .run(resolvedAt);
  }

  private mapRequest(row: Row): PermissionRequest {
    return {
      id: str(row, 'id'),
      actionType: str(row, 'action_type') as ActionType,
      description: str(row, 'description'),
      reason: str(row, 'reason'),
      target: str(row, 'target'),
      files: parseJson(str(row, 'files_json'), []),
      preview: str(row, 'preview'),
      consequences: str(row, 'consequences'),
      payload: parseJson(str(row, 'payload_json'), {}),
      actionHash: str(row, 'action_hash'),
      status: str(row, 'status') as PermissionStatus,
      requestedAt: str(row, 'requested_at'),
      resolvedAt: row.resolved_at == null ? null : str(row, 'resolved_at'),
      resolvedBy: row.resolved_by == null ? null : str(row, 'resolved_by'),
      proposedBy: str(row, 'proposed_by'),
      runId: row.run_id == null ? null : str(row, 'run_id'),
      stepId: row.step_id == null ? null : str(row, 'step_id'),
    };
  }

  createConversation(title: string, now: string): Conversation {
    const id = randomId();
    this.db
      .prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, title, now, now);
    return { id, title, createdAt: now, updatedAt: now };
  }

  listConversations(): Conversation[] {
    return rowsOf(this.db.prepare('SELECT * FROM conversations ORDER BY updated_at DESC').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    }));
  }

  getConversation(id: string): Conversation | null {
    const row = rowOf(this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
    if (!row) return null;
    return {
      id: str(row, 'id'),
      title: str(row, 'title'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  renameConversation(id: string, title: string, now: string): void {
    this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, now, id);
  }

  touchConversation(id: string, now: string): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, id);
  }

  deleteConversation(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  addMessage(input: {
    conversationId: string;
    role: ChatMessage['role'];
    content: string;
    kind: ChatMessage['kind'];
    attachments: AttachmentMeta[];
    createdAt: string;
  }): ChatMessage {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, role, content, kind, attachments_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.conversationId,
        input.role,
        input.content,
        input.kind,
        JSON.stringify(input.attachments),
        input.createdAt,
      );
    this.touchConversation(input.conversationId, input.createdAt);
    return {
      id,
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      kind: input.kind,
      attachments: input.attachments,
      createdAt: input.createdAt,
    };
  }

  listMessages(conversationId: string): ChatMessage[] {
    return rowsOf(
      this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC').all(conversationId),
    ).map((row) => ({
      id: str(row, 'id'),
      conversationId: str(row, 'conversation_id'),
      role: str(row, 'role') as ChatMessage['role'],
      content: str(row, 'content'),
      kind: str(row, 'kind') as ChatMessage['kind'],
      attachments: parseJson(str(row, 'attachments_json'), []),
      createdAt: str(row, 'created_at'),
    }));
  }

  addMemory(input: Omit<MemoryEntry, 'id'>): MemoryEntry {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO memory_entries (id, kind, content, source, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.kind, input.content, input.source, input.enabled ? 1 : 0, input.createdAt, input.updatedAt);
    return { id, ...input };
  }

  listMemory(): MemoryEntry[] {
    return rowsOf(this.db.prepare('SELECT * FROM memory_entries ORDER BY updated_at DESC').all()).map((row) => ({
      id: str(row, 'id'),
      kind: str(row, 'kind') as MemoryEntry['kind'],
      content: str(row, 'content'),
      source: str(row, 'source'),
      enabled: flag(row, 'enabled'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    }));
  }

  updateMemory(id: string, patch: { content?: string; enabled?: boolean; kind?: MemoryEntry['kind'] }, now: string): void {
    const current = this.listMemory().find((item) => item.id === id);
    if (!current) return;
    this.db
      .prepare('UPDATE memory_entries SET content = ?, enabled = ?, kind = ?, updated_at = ? WHERE id = ?')
      .run(
        patch.content ?? current.content,
        (patch.enabled ?? current.enabled) ? 1 : 0,
        patch.kind ?? current.kind,
        now,
        id,
      );
  }

  deleteMemory(id: string): void {
    this.db.prepare('DELETE FROM memory_entries WHERE id = ?').run(id);
  }

  addGoal(title: string, description: string, now: string): Goal {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO goals (id, title, description, status, progress, created_at, updated_at)
         VALUES (?, ?, ?, 'active', 0, ?, ?)`,
      )
      .run(id, title, description, now, now);
    return {
      id,
      title,
      description,
      status: 'active',
      progress: 0,
      createdAt: now,
      updatedAt: now,
      milestones: [],
    };
  }

  listGoals(): Goal[] {
    return rowsOf(this.db.prepare('SELECT * FROM goals ORDER BY updated_at DESC').all()).map((row) => this.mapGoal(row));
  }

  getGoal(id: string): Goal | null {
    const row = rowOf(this.db.prepare('SELECT * FROM goals WHERE id = ?').get(id));
    return row ? this.mapGoal(row) : null;
  }

  updateGoal(id: string, patch: { title?: string; description?: string; status?: Goal['status'] }, now: string): void {
    const current = this.getGoal(id);
    if (!current) return;
    this.db
      .prepare('UPDATE goals SET title = ?, description = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(patch.title ?? current.title, patch.description ?? current.description, patch.status ?? current.status, now, id);
    this.refreshGoalProgress(id, now);
  }

  addMilestone(goalId: string, title: string): Milestone {
    const ordRow = rowOf(this.db.prepare('SELECT COUNT(*) AS n FROM milestones WHERE goal_id = ?').get(goalId));
    const ord = ordRow ? num(ordRow, 'n') : 0;
    const id = randomId();
    this.db.prepare('INSERT INTO milestones (id, goal_id, title, done, ord) VALUES (?, ?, ?, 0, ?)').run(id, goalId, title, ord);
    this.refreshGoalProgress(goalId, new Date().toISOString());
    return { id, goalId, title, done: false, ord };
  }

  setMilestoneDone(id: string, done: boolean, now: string): void {
    const row = rowOf(this.db.prepare('SELECT goal_id FROM milestones WHERE id = ?').get(id));
    this.db.prepare('UPDATE milestones SET done = ? WHERE id = ?').run(done ? 1 : 0, id);
    if (row) this.refreshGoalProgress(str(row, 'goal_id'), now);
  }

  private refreshGoalProgress(goalId: string, now: string): void {
    const rows = rowsOf(this.db.prepare('SELECT done FROM milestones WHERE goal_id = ?').all(goalId));
    const progress = rows.length === 0 ? 0 : rows.filter((row) => flag(row, 'done')).length / rows.length;
    const status = progress >= 1 && rows.length > 0 ? 'done' : 'active';
    this.db.prepare('UPDATE goals SET progress = ?, status = ?, updated_at = ? WHERE id = ?').run(progress, status, now, goalId);
  }

  private mapGoal(row: Row): Goal {
    const id = str(row, 'id');
    const milestones = rowsOf(
      this.db.prepare('SELECT * FROM milestones WHERE goal_id = ? ORDER BY ord ASC').all(id),
    ).map((item) => ({
      id: str(item, 'id'),
      goalId: str(item, 'goal_id'),
      title: str(item, 'title'),
      done: flag(item, 'done'),
      ord: num(item, 'ord'),
    }));
    return {
      id,
      title: str(row, 'title'),
      description: str(row, 'description'),
      status: str(row, 'status') as Goal['status'],
      progress: num(row, 'progress'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
      milestones,
    };
  }

  addReminder(title: string, dueAt: string, now: string): Reminder {
    const id = randomId();
    this.db
      .prepare('INSERT INTO reminders (id, title, due_at, done, notified, created_at) VALUES (?, ?, ?, 0, 0, ?)')
      .run(id, title, dueAt, now);
    return { id, title, dueAt, done: false, notified: false, createdAt: now };
  }

  listReminders(): Reminder[] {
    return rowsOf(this.db.prepare('SELECT * FROM reminders ORDER BY due_at ASC').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      dueAt: str(row, 'due_at'),
      done: flag(row, 'done'),
      notified: flag(row, 'notified'),
      createdAt: str(row, 'created_at'),
    }));
  }

  dueReminders(nowIso: string): Reminder[] {
    return this.listReminders().filter((item) => !item.done && !item.notified && item.dueAt <= nowIso);
  }

  markReminderNotified(id: string): void {
    this.db.prepare('UPDATE reminders SET notified = 1 WHERE id = ?').run(id);
  }

  markReminderDone(id: string): void {
    this.db.prepare('UPDATE reminders SET done = 1, notified = 1 WHERE id = ?').run(id);
  }

  addNotification(title: string, body: string, kind: string, now: string): AppNotification {
    const id = randomId();
    this.db
      .prepare('INSERT INTO notifications (id, title, body, read, kind, created_at) VALUES (?, ?, ?, 0, ?, ?)')
      .run(id, title, body, kind, now);
    return { id, title, body, read: false, kind, createdAt: now };
  }

  listNotifications(): AppNotification[] {
    return rowsOf(this.db.prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      body: str(row, 'body'),
      read: flag(row, 'read'),
      kind: str(row, 'kind'),
      createdAt: str(row, 'created_at'),
    }));
  }

  markNotificationRead(id: string): void {
    this.db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(id);
  }

  markAllNotificationsRead(): void {
    this.db.prepare('UPDATE notifications SET read = 1').run();
  }

  addSpace(input: { name: string; description: string; template: string; definition: SpaceDef; now: string }): SpaceRecord {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO spaces (id, name, description, template, definition_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.description, input.template, JSON.stringify(input.definition), input.now, input.now);
    return {
      id,
      name: input.name,
      description: input.description,
      template: input.template,
      definition: input.definition,
      createdAt: input.now,
      updatedAt: input.now,
    };
  }

  listSpaces(): SpaceRecord[] {
    return rowsOf(this.db.prepare('SELECT * FROM spaces ORDER BY updated_at DESC').all()).map((row) => this.mapSpace(row));
  }

  getSpace(id: string): SpaceRecord | null {
    const row = rowOf(this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id));
    return row ? this.mapSpace(row) : null;
  }

  updateSpace(id: string, definition: SpaceDef, now: string): void {
    this.db
      .prepare('UPDATE spaces SET name = ?, definition_json = ?, updated_at = ? WHERE id = ?')
      .run(definition.title, JSON.stringify(definition), now, id);
  }

  deleteSpace(id: string): void {
    this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
  }

  private mapSpace(row: Row): SpaceRecord {
    return {
      id: str(row, 'id'),
      name: str(row, 'name'),
      description: str(row, 'description'),
      template: str(row, 'template'),
      definition: parseJson(str(row, 'definition_json'), {
        version: 1,
        title: str(row, 'name'),
        subtitle: '',
        blocks: [],
      }),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  upsertConnector(info: ConnectorInfo, now: string): void {
    this.db
      .prepare(
        `INSERT INTO connectors (id, type, name, status, status_detail, permissions_json, config_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           status_detail = excluded.status_detail,
           permissions_json = excluded.permissions_json,
           config_json = excluded.config_json,
           name = excluded.name`,
      )
      .run(
        info.id,
        info.type,
        info.name,
        info.status,
        info.statusDetail,
        JSON.stringify(info.permissions),
        JSON.stringify(info.config),
        now,
      );
  }

  listConnectors(): ConnectorInfo[] {
    return rowsOf(this.db.prepare('SELECT * FROM connectors ORDER BY name').all()).map((row) => ({
      id: str(row, 'id'),
      type: str(row, 'type'),
      name: str(row, 'name'),
      status: str(row, 'status') as ConnectorInfo['status'],
      statusDetail: str(row, 'status_detail'),
      permissions: parseJson(str(row, 'permissions_json'), { read: true, write: true }),
      config: parseJson(str(row, 'config_json'), {}),
    }));
  }

  getConnector(id: string): ConnectorInfo | null {
    return this.listConnectors().find((item) => item.id === id) ?? null;
  }

  setSecret(name: string, ciphertext: string, now: string): void {
    this.db
      .prepare(
        `INSERT INTO secrets (id, name, ciphertext, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext`,
      )
      .run(randomId(), name, ciphertext, now);
  }

  getSecret(name: string): string | null {
    const row = rowOf(this.db.prepare('SELECT ciphertext FROM secrets WHERE name = ?').get(name));
    return row ? str(row, 'ciphertext') : null;
  }

  hasSecret(name: string): boolean {
    return this.getSecret(name) != null;
  }

  deleteSecret(name: string): void {
    this.db.prepare('DELETE FROM secrets WHERE name = ?').run(name);
  }

  createRun(input: { conversationId: string | null; goal: string; now: string }): AgentRun {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO runs (id, conversation_id, goal, status, reply, clarifying_question, steps_json, error, created_at, updated_at)
         VALUES (?, ?, ?, 'queued', '', NULL, '[]', NULL, ?, ?)`,
      )
      .run(id, input.conversationId, input.goal, input.now, input.now);
    return this.getRun(id)!;
  }

  getRun(id: string): AgentRun | null {
    const row = rowOf(this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id));
    return row ? this.mapRun(row) : null;
  }

  listRuns(): AgentRun[] {
    return rowsOf(this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT 50').all()).map((row) => this.mapRun(row));
  }

  saveRun(run: AgentRun): void {
    this.db
      .prepare(
        `UPDATE runs SET status = ?, reply = ?, clarifying_question = ?, steps_json = ?, error = ?, updated_at = ?, conversation_id = ?
         WHERE id = ?`,
      )
      .run(
        run.status,
        run.reply,
        run.clarifyingQuestion,
        JSON.stringify(run.steps),
        run.error,
        run.updatedAt,
        run.conversationId,
        run.id,
      );
  }

  private mapRun(row: Row): AgentRun {
    return {
      id: str(row, 'id'),
      conversationId: row.conversation_id == null ? null : str(row, 'conversation_id'),
      goal: str(row, 'goal'),
      status: str(row, 'status') as AgentRun['status'],
      reply: str(row, 'reply'),
      clarifyingQuestion: row.clarifying_question == null ? null : str(row, 'clarifying_question'),
      steps: parseJson<PlanStep[]>(str(row, 'steps_json'), []),
      error: row.error == null ? null : str(row, 'error'),
      createdAt: str(row, 'created_at'),
      updatedAt: str(row, 'updated_at'),
    };
  }

  addJob(input: { kind: string; title: string; payload: Record<string, unknown>; nextRunAt: string | null; now: string }): JobRecord {
    const id = randomId();
    this.db
      .prepare(
        `INSERT INTO jobs (id, kind, title, status, payload_json, last_run_at, next_run_at, last_hash, created_at)
         VALUES (?, ?, ?, 'active', ?, NULL, ?, NULL, ?)`,
      )
      .run(id, input.kind, input.title, JSON.stringify(input.payload), input.nextRunAt, input.now);
    return this.getJob(id)!;
  }

  getJob(id: string): JobRecord | null {
    const row = rowOf(this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id));
    return row ? this.mapJob(row) : null;
  }

  listJobs(): JobRecord[] {
    return rowsOf(this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all()).map((row) => this.mapJob(row));
  }

  saveJob(job: JobRecord): void {
    this.db
      .prepare(
        `UPDATE jobs SET status = ?, payload_json = ?, last_run_at = ?, next_run_at = ?, last_hash = ? WHERE id = ?`,
      )
      .run(job.status, JSON.stringify(job.payload), job.lastRunAt, job.nextRunAt, job.lastHash, job.id);
  }

  private mapJob(row: Row): JobRecord {
    return {
      id: str(row, 'id'),
      kind: str(row, 'kind'),
      title: str(row, 'title'),
      status: str(row, 'status') as JobRecord['status'],
      payload: parseJson(str(row, 'payload_json'), {}),
      lastRunAt: row.last_run_at == null ? null : str(row, 'last_run_at'),
      nextRunAt: row.next_run_at == null ? null : str(row, 'next_run_at'),
      lastHash: row.last_hash == null ? null : str(row, 'last_hash'),
      createdAt: str(row, 'created_at'),
    };
  }

  addDocument(title: string, format: string, filePath: string, now: string): DocumentRecord {
    const id = randomId();
    this.db
      .prepare('INSERT INTO documents (id, title, format, path, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, format, filePath, now);
    return { id, title, format, path: filePath, createdAt: now };
  }

  listDocuments(): DocumentRecord[] {
    return rowsOf(this.db.prepare('SELECT * FROM documents ORDER BY created_at DESC').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      format: str(row, 'format'),
      path: str(row, 'path'),
      createdAt: str(row, 'created_at'),
    }));
  }

  getDocument(id: string): DocumentRecord | null {
    return this.listDocuments().find((item) => item.id === id) ?? null;
  }

  addPairCode(codeHash: string, expiresAt: string, now: string): void {
    this.db
      .prepare('INSERT INTO pair_codes (id, code_hash, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)')
      .run(randomId(), codeHash, expiresAt, now);
  }

  consumePairCode(codeHash: string, now: string): boolean {
    const row = rowOf(
      this.db
        .prepare(`SELECT id FROM pair_codes WHERE code_hash = ? AND used = 0 AND expires_at > ?`)
        .get(codeHash, now),
    );
    if (!row) return false;
    this.db.prepare('UPDATE pair_codes SET used = 1 WHERE id = ?').run(str(row, 'id'));
    return true;
  }

  addDevice(tokenHash: string, label: string, now: string): string {
    const id = randomId();
    this.db
      .prepare('INSERT INTO devices (id, token_hash, label, created_at, revoked) VALUES (?, ?, ?, ?, 0)')
      .run(id, tokenHash, label, now);
    return id;
  }

  findDevice(tokenHash: string): { id: string; label: string } | null {
    const row = rowOf(this.db.prepare('SELECT id, label FROM devices WHERE token_hash = ? AND revoked = 0').get(tokenHash));
    if (!row) return null;
    return { id: str(row, 'id'), label: str(row, 'label') };
  }

  addReport(message: string, now: string): ConcernReport {
    const id = randomId();
    this.db.prepare('INSERT INTO reports (id, message, created_at) VALUES (?, ?, ?)').run(id, message, now);
    return { id, message, createdAt: now };
  }

  listReports(): ConcernReport[] {
    return rowsOf(this.db.prepare('SELECT * FROM reports ORDER BY created_at DESC').all()).map((row) => ({
      id: str(row, 'id'),
      message: str(row, 'message'),
      createdAt: str(row, 'created_at'),
    }));
  }

  addTask(title: string, now: string): { id: string; title: string; done: boolean; createdAt: string } {
    const id = randomId();
    this.db.prepare('INSERT INTO tasks (id, title, done, created_at) VALUES (?, ?, 0, ?)').run(id, title, now);
    return { id, title, done: false, createdAt: now };
  }

  listTasks(): Array<{ id: string; title: string; done: boolean; createdAt: string }> {
    return rowsOf(this.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      done: flag(row, 'done'),
      createdAt: str(row, 'created_at'),
    }));
  }

  setTaskDone(id: string, done: boolean): void {
    this.db.prepare('UPDATE tasks SET done = ? WHERE id = ?').run(done ? 1 : 0, id);
  }

  addCalendarEvent(title: string, startsAt: string, notes: string, now: string): {
    id: string;
    title: string;
    startsAt: string;
    notes: string;
    createdAt: string;
  } {
    const id = randomId();
    this.db
      .prepare('INSERT INTO calendar_events (id, title, starts_at, notes, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, title, startsAt, notes, now);
    return { id, title, startsAt, notes, createdAt: now };
  }

  listCalendarEvents(): Array<{ id: string; title: string; startsAt: string; notes: string; createdAt: string }> {
    return rowsOf(this.db.prepare('SELECT * FROM calendar_events ORDER BY starts_at ASC').all()).map((row) => ({
      id: str(row, 'id'),
      title: str(row, 'title'),
      startsAt: str(row, 'starts_at'),
      notes: str(row, 'notes'),
      createdAt: str(row, 'created_at'),
    }));
  }

  applyRetention(cutoffIso: string): void {
    this.db.prepare('DELETE FROM messages WHERE created_at < ?').run(cutoffIso);
    this.db.prepare('DELETE FROM notifications WHERE created_at < ?').run(cutoffIso);
    this.db.prepare('DELETE FROM audit_log WHERE ts < ?').run(cutoffIso);
    this.db
      .prepare(
        `DELETE FROM conversations WHERE updated_at < ? AND id NOT IN (SELECT conversation_id FROM messages)`,
      )
      .run(cutoffIso);
  }

  exportUserData(): Record<string, unknown> {
    return {
      conversations: this.listConversations(),
      messages: this.listConversations().flatMap((conversation) => this.listMessages(conversation.id)),
      memory: this.listMemory(),
      goals: this.listGoals(),
      reminders: this.listReminders(),
      spaces: this.listSpaces(),
      tasks: this.listTasks(),
      calendar: this.listCalendarEvents(),
      reports: this.listReports(),
    };
  }

  deleteUserContent(): void {
    const tables = [
      'messages',
      'conversations',
      'memory_entries',
      'milestones',
      'goals',
      'reminders',
      'notifications',
      'spaces',
      'runs',
      'jobs',
      'documents',
      'reports',
      'tasks',
      'calendar_events',
    ];
    for (const table of tables) this.db.exec(`DELETE FROM ${table}`);
  }
}
