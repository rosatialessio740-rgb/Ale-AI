import { ACTION_TYPES, type ActionType, type PermissionRequest, type PermissionRule, type PolicyMode } from '../shared/types';
import { actionHash, canonicalJson } from '../shared/hash';
import { actorLabel, canApprove, type Actor } from './auth';
import type { Bus } from './bus';
import type { AleDb } from './db';
import { AleError } from './errors';
import type { GuardianService } from './guardian';
import { randomId } from './secrets';

const CRITICAL = new Set<ActionType>([
  'purchase',
  'install_software',
  'delete_file',
  'run_script',
  'send_message',
  'connect_account',
  'external_upload',
  'open_app',
  'list_windows',
  'computer_control',
]);

const COMPUTER = new Set<ActionType>(['open_app', 'run_script', 'list_windows', 'computer_control']);
const EXTERNAL = new Set<ActionType>(['send_message', 'connect_account', 'external_upload']);
const BROWSER = new Set<ActionType>(['open_url', 'browser_navigate', 'browser_interact']);

export interface ProposeInput {
  actionType: ActionType;
  description: string;
  reason: string;
  target?: string;
  files?: string[];
  preview?: string;
  consequences: string;
  payload: Record<string, unknown>;
  runId?: string | null;
  stepId?: string | null;
}

export class PermissionService {
  constructor(
    private readonly db: AleDb,
    private readonly guardian: GuardianService,
    private readonly bus: Bus,
    private readonly now: () => Date,
  ) {
    this.seedRules();
  }

  private seedRules(): void {
    const now = this.now().toISOString();
    for (const actionType of ACTION_TYPES) {
      if (!this.db.getRule(actionType)) {
        this.db.upsertRule(actionType, 'ask', now, 'system');
      }
    }
  }

  listRules(): PermissionRule[] {
    return this.db.listRules();
  }

  listRequests(): PermissionRequest[] {
    return this.db.listRequests();
  }

  pending(): PermissionRequest[] {
    return this.db.pendingRequests();
  }

  get(id: string): PermissionRequest {
    const row = this.db.getRequest(id);
    if (!row) throw new AleError('NOT_FOUND', 'That approval request was not found.', 404);
    return row;
  }

  propose(input: ProposeInput, actor: Actor): PermissionRequest {
    if (!ACTION_TYPES.includes(input.actionType)) {
      throw new AleError('BAD_ACTION', 'Unknown action type.');
    }
    const guardian = this.guardian.public();
    const rule = this.db.getRule(input.actionType);
    const mode: PolicyMode = rule?.mode ?? 'ask';
    const target = input.target ?? '';
    const files = input.files ?? [];
    const payloadCanonical = canonicalJson(input.payload);
    const payload = JSON.parse(payloadCanonical) as Record<string, unknown>;
    const now = this.now().toISOString();
    let status: PermissionRequest['status'] = 'pending';
    let consequences = input.consequences;
    let resolvedAt: string | null = null;
    let resolvedBy: string | null = null;

    const deny = (reason: string) => {
      status = 'denied';
      consequences = `${input.consequences} ${reason}`.trim();
      resolvedAt = now;
      resolvedBy = 'policy';
    };

    if (!guardian.setupComplete) deny('Finish setup before ALE AI can take actions.');
    else if (COMPUTER.has(input.actionType) && !guardian.allowComputerControl) {
      deny('Computer control is turned off for this profile.');
    } else if (EXTERNAL.has(input.actionType) && !guardian.allowExternalConnectors) {
      deny('External accounts and messages are turned off for this profile.');
    } else if (BROWSER.has(input.actionType) && !guardian.allowBrowser) {
      deny('Web browsing is turned off for this profile.');
    } else if (
      (input.actionType === 'purchase' || input.actionType === 'install_software') &&
      guardian.profile !== 'standard'
    ) {
      deny('Purchases and software installation are not available for this profile.');
    } else if (mode === 'deny') {
      deny('This action is denied by your permission rules.');
    } else if (mode === 'allow' && guardian.profile === 'standard' && !CRITICAL.has(input.actionType)) {
      status = 'approved';
      resolvedAt = now;
      resolvedBy = 'rule';
    }

    const request: PermissionRequest = {
      id: randomId(),
      actionType: input.actionType,
      description: input.description.slice(0, 400),
      reason: input.reason.slice(0, 800),
      target: target.slice(0, 500),
      files,
      preview: (input.preview ?? payloadCanonical).slice(0, 200_000),
      consequences: consequences.slice(0, 1200),
      payload,
      actionHash: actionHash(input.actionType, target.slice(0, 500), files, payloadCanonical),
      status,
      requestedAt: now,
      resolvedAt,
      resolvedBy,
      proposedBy: actorLabel(actor),
      runId: input.runId ?? null,
      stepId: input.stepId ?? null,
    };
    this.db.insertRequest(request);
    this.db.audit(now, actorLabel(actor), 'permission_proposed', {
      id: request.id,
      actionType: request.actionType,
      status: request.status,
    });
    if (request.status === 'pending') this.bus.emit({ type: 'approval', request });
    return request;
  }

  resolve(id: string, decision: 'approved' | 'rejected' | 'stopped', actor: Actor): PermissionRequest {
    if (!canApprove(actor)) {
      this.db.audit(this.now().toISOString(), actorLabel(actor), 'permission_resolve_blocked', { id });
      throw new AleError('AGENT_CANNOT_RESOLVE', 'ALE AI cannot approve its own requests.', 403);
    }
    const current = this.get(id);
    if (current.status !== 'pending') {
      throw new AleError('NOT_PENDING', 'That request is no longer waiting for a decision.', 409);
    }
    if (decision === 'approved' && this.requiresPin(current) && !actor.pinVerified) {
      throw new AleError('PIN_REQUIRED', 'Enter the guardian PIN to approve this action.', 403);
    }
    const now = this.now().toISOString();
    this.db.resolveRequest(id, decision, now, actorLabel(actor));
    const updated = this.get(id);
    this.db.audit(now, actorLabel(actor), 'permission_resolved', { id, decision });
    this.bus.emit({ type: 'approval-resolved', request: updated });
    if (decision === 'stopped') this.stopAll('Approval stop');
    return updated;
  }

  updateRule(actionType: ActionType, mode: PolicyMode, actor: Actor): PermissionRule {
    if (actor.kind !== 'user' || !actor.uiSession) {
      this.db.audit(this.now().toISOString(), actorLabel(actor), 'permission_rule_blocked', { actionType, mode });
      throw new AleError('AGENT_CANNOT_CHANGE_POLICY', 'ALE AI cannot change its own permission rules.', 403);
    }
    const guardian = this.guardian.public();
    if (guardian.pinSet && !actor.pinVerified) {
      throw new AleError('PIN_REQUIRED', 'Enter the guardian PIN to change permission rules.', 403);
    }
    if (!ACTION_TYPES.includes(actionType)) throw new AleError('BAD_ACTION', 'Unknown action type.');
    if (mode !== 'ask' && mode !== 'allow' && mode !== 'deny') {
      throw new AleError('BAD_MODE', 'Permission mode must be ask, allow, or deny.');
    }
    if (mode === 'allow' && (guardian.profile !== 'standard' || CRITICAL.has(actionType))) {
      throw new AleError(
        'CANNOT_ALLOW',
        'This action must stay on Ask or Deny. ALE AI will not silently allow it.',
        403,
      );
    }
    const now = this.now().toISOString();
    this.db.upsertRule(actionType, mode, now, 'user');
    this.db.audit(now, 'user', 'permission_rule_updated', { actionType, mode });
    const rule = this.db.getRule(actionType);
    if (!rule) throw new AleError('NOT_FOUND', 'Rule missing after update.', 500);
    return rule;
  }

  assertApproved(id: string): PermissionRequest {
    const request = this.get(id);
    if (request.status !== 'approved') {
      throw new AleError('NOT_APPROVED', 'That action is not approved.', 403);
    }
    const expected = actionHash(
      request.actionType,
      request.target,
      request.files,
      canonicalJson(request.payload),
    );
    if (expected !== request.actionHash) {
      throw new AleError('HASH_MISMATCH', 'The approval no longer matches the requested action.', 409);
    }
    return request;
  }

  async waitFor(id: string, signal: AbortSignal, generation: number, currentGeneration: () => number): Promise<PermissionRequest['status']> {
    for (;;) {
      if (signal.aborted || currentGeneration() !== generation) return 'stopped';
      const row = this.db.getRequest(id);
      if (!row) return 'stopped';
      if (row.status !== 'pending') return row.status;
      await delay(20);
    }
  }

  stopAll(reason: string): void {
    const now = this.now().toISOString();
    this.db.stopPending(now);
    this.db.audit(now, 'user', 'emergency_stop', { reason });
    this.bus.emit({ type: 'stop', reason });
  }

  requiresPin(request: PermissionRequest): boolean {
    const guardian = this.guardian.public();
    if (guardian.profile === 'child') return true;
    if (guardian.profile === 'teen') {
      return (
        CRITICAL.has(request.actionType) ||
        request.actionType === 'browser_interact' ||
        request.actionType === 'modify_file'
      );
    }
    if (!guardian.pinSet) return false;
    return CRITICAL.has(request.actionType) || request.actionType === 'delete_file';
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
