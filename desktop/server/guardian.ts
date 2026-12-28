import type { AgeProfile, FilterLevel, GuardianPublic, Language } from '../shared/types';
import type { Actor } from './auth';
import type { AleDb, GuardianRow } from './db';
import { AleError } from './errors';
import { hashPin, verifyPin } from './secrets';

export interface ProfileDefaults {
  retentionDays: number;
  allowVoice: boolean;
  allowBrowser: boolean;
  allowComputerControl: boolean;
  allowExternalConnectors: boolean;
  filterLevel: FilterLevel;
}

export function defaultsFor(profile: AgeProfile): ProfileDefaults {
  if (profile === 'child') {
    return {
      retentionDays: 14,
      allowVoice: true,
      allowBrowser: false,
      allowComputerControl: false,
      allowExternalConnectors: false,
      filterLevel: 'strict',
    };
  }
  if (profile === 'teen') {
    return {
      retentionDays: 30,
      allowVoice: true,
      allowBrowser: true,
      allowComputerControl: true,
      allowExternalConnectors: false,
      filterLevel: 'moderate',
    };
  }
  return {
    retentionDays: 90,
    allowVoice: true,
    allowBrowser: true,
    allowComputerControl: true,
    allowExternalConnectors: true,
    filterLevel: 'standard',
  };
}

export class GuardianService {
  private failures = 0;
  private lockedUntil = 0;

  constructor(
    private readonly db: AleDb,
    private readonly now: () => Date,
  ) {
    if (!this.db.getGuardian()) {
      const defaults = defaultsFor('child');
      this.db.saveGuardian({
        profile: 'child',
        pinHash: null,
        pinSalt: null,
        ...defaults,
        guardianName: '',
        setupComplete: false,
        updatedAt: this.now().toISOString(),
      });
    }
  }

  row(): GuardianRow {
    const row = this.db.getGuardian();
    if (!row) throw new AleError('GUARDIAN_MISSING', 'Guardian settings are missing.', 500);
    return row;
  }

  public(): GuardianPublic {
    const row = this.row();
    return {
      profile: row.profile,
      pinSet: Boolean(row.pinHash && row.pinSalt),
      retentionDays: row.retentionDays,
      allowVoice: row.allowVoice,
      allowBrowser: row.allowBrowser,
      allowComputerControl: row.allowComputerControl,
      allowExternalConnectors: row.allowExternalConnectors,
      allowPurchases: false,
      filterLevel: row.filterLevel,
      guardianName: row.guardianName,
      setupComplete: row.setupComplete,
      updatedAt: row.updatedAt,
    };
  }

  language(): Language {
    const ui = this.db.getSetting<{ language?: Language }>('ui', {});
    return ui.language === 'it' ? 'it' : 'en';
  }

  checkPin(pin: string): boolean {
    const now = this.now().getTime();
    if (this.lockedUntil > now) {
      throw new AleError('PIN_LOCKED', 'Too many incorrect PIN attempts. Wait a minute and try again.', 429);
    }
    const row = this.row();
    if (!row.pinHash || !row.pinSalt) return false;
    const ok = verifyPin(pin, row.pinSalt, row.pinHash);
    if (!ok) {
      this.failures += 1;
      if (this.failures >= 5) {
        this.lockedUntil = now + 60_000;
        this.failures = 0;
      }
      return false;
    }
    this.failures = 0;
    return true;
  }

  setup(
    input: {
      profile: AgeProfile;
      pin: string | null;
      guardianName: string;
      allowBrowser?: boolean;
      language?: Language;
    },
    actor: Actor,
  ): GuardianPublic {
    this.assertUser(actor, 'Only the person at this computer can finish setup.');
    if (this.row().setupComplete) {
      throw new AleError('ALREADY_SETUP', 'Setup is already complete. Change the profile from Guardian settings.', 409);
    }
    if (input.profile !== 'child' && input.profile !== 'teen' && input.profile !== 'standard') {
      throw new AleError('BAD_PROFILE', 'Choose child, teen, or standard.');
    }
    if ((input.profile === 'child' || input.profile === 'teen') && !input.pin) {
      throw new AleError('PIN_REQUIRED', 'A guardian PIN is required for child and teen profiles.');
    }
    if (input.pin && !/^\d{4,8}$/.test(input.pin)) {
      throw new AleError('BAD_PIN', 'The PIN must be 4 to 8 digits.');
    }
    const defaults = defaultsFor(input.profile);
    const pin = input.pin ? hashPin(input.pin) : null;
    const allowBrowser = input.profile === 'child' ? Boolean(input.allowBrowser) : defaults.allowBrowser;
    this.db.saveGuardian({
      profile: input.profile,
      pinHash: pin?.hash ?? null,
      pinSalt: pin?.salt ?? null,
      retentionDays: defaults.retentionDays,
      allowVoice: defaults.allowVoice,
      allowBrowser,
      allowComputerControl: defaults.allowComputerControl,
      allowExternalConnectors: defaults.allowExternalConnectors,
      filterLevel: defaults.filterLevel,
      guardianName: input.guardianName.slice(0, 80),
      setupComplete: true,
      updatedAt: this.now().toISOString(),
    });
    if (input.language) {
      const ui = this.db.getSetting<Record<string, unknown>>('ui', {});
      this.db.setSetting('ui', { ...ui, language: input.language });
    }
    this.db.audit(this.now().toISOString(), 'user', 'guardian_setup', { profile: input.profile });
    return this.public();
  }

  update(
    patch: {
      profile?: AgeProfile;
      pin?: string | null;
      guardianName?: string;
      retentionDays?: number;
      allowVoice?: boolean;
      allowBrowser?: boolean;
      allowComputerControl?: boolean;
      allowExternalConnectors?: boolean;
      allowPurchases?: boolean;
      filterLevel?: FilterLevel;
    },
    actor: Actor,
  ): GuardianPublic {
    this.assertUser(actor, 'ALE AI cannot change guardian settings.');
    const current = this.row();
    if (!current.setupComplete) {
      throw new AleError('SETUP_REQUIRED', 'Finish setup before changing guardian settings.', 409);
    }
    if (current.pinHash && !actor.pinVerified) {
      throw new AleError('PIN_REQUIRED', 'Enter the guardian PIN to change these settings.', 403);
    }
    if (patch.allowPurchases) {
      throw new AleError('PURCHASES_DISABLED', 'ALE AI never enables purchases.', 403);
    }
    const profile = patch.profile ?? current.profile;
    if (profile !== 'child' && profile !== 'teen' && profile !== 'standard') {
      throw new AleError('BAD_PROFILE', 'Choose child, teen, or standard.');
    }
    let pinHash = current.pinHash;
    let pinSalt = current.pinSalt;
    if (typeof patch.pin === 'string') {
      if (!/^\d{4,8}$/.test(patch.pin)) throw new AleError('BAD_PIN', 'The PIN must be 4 to 8 digits.');
      const hashed = hashPin(patch.pin);
      pinHash = hashed.hash;
      pinSalt = hashed.salt;
    }
    if ((profile === 'child' || profile === 'teen') && !pinHash) {
      throw new AleError('PIN_REQUIRED', 'Child and teen profiles need a guardian PIN.');
    }
    const defaults = defaultsFor(profile);
    const next: GuardianRow = {
      profile,
      pinHash,
      pinSalt,
      retentionDays: clampRetention(patch.retentionDays ?? (patch.profile ? defaults.retentionDays : current.retentionDays)),
      allowVoice: patch.allowVoice ?? current.allowVoice,
      allowBrowser: patch.allowBrowser ?? (patch.profile ? defaults.allowBrowser : current.allowBrowser),
      allowComputerControl:
        patch.allowComputerControl ?? (patch.profile ? defaults.allowComputerControl : current.allowComputerControl),
      allowExternalConnectors:
        patch.allowExternalConnectors ??
        (patch.profile ? defaults.allowExternalConnectors : current.allowExternalConnectors),
      filterLevel: patch.filterLevel ?? (patch.profile ? defaults.filterLevel : current.filterLevel),
      guardianName: (patch.guardianName ?? current.guardianName).slice(0, 80),
      setupComplete: true,
      updatedAt: this.now().toISOString(),
    };
    if (profile === 'child') {
      next.allowComputerControl = false;
      next.allowExternalConnectors = false;
      next.filterLevel = patch.filterLevel ?? 'strict';
    }
    if (profile === 'teen') {
      next.allowExternalConnectors = Boolean(next.allowExternalConnectors) && profile === 'teen'
        ? Boolean(patch.allowExternalConnectors ?? current.allowExternalConnectors)
        : false;
    }
    this.db.saveGuardian(next);
    this.db.audit(this.now().toISOString(), 'user', 'guardian_updated', { profile: next.profile });
    return this.public();
  }

  assertReady(): void {
    if (!this.row().setupComplete) {
      throw new AleError('SETUP_REQUIRED', 'Finish the guardian setup before using ALE AI.', 409);
    }
  }

  private assertUser(actor: Actor, message: string): void {
    if (actor.kind !== 'user' || !actor.uiSession) {
      throw new AleError('AGENT_CANNOT_CHANGE_GUARDIAN', message, 403);
    }
  }
}

function clampRetention(days: number): number {
  if (!Number.isFinite(days)) return 30;
  return Math.min(365, Math.max(1, Math.round(days)));
}
