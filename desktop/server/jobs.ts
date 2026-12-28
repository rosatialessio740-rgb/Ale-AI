import { sha256Hex } from '../shared/hash';
import type { AleRuntime } from './runtime';
import { htmlToText } from './browser';

export class JobService {
  constructor(private readonly runtime: AleRuntime) {}

  async tick(): Promise<void> {
    const now = this.runtime.now();
    const nowIso = now.toISOString();
    for (const reminder of this.runtime.db.dueReminders(nowIso)) {
      this.runtime.db.markReminderNotified(reminder.id);
      const notification = this.runtime.db.addNotification('Reminder', reminder.title, 'reminder', nowIso);
      this.runtime.bus.emit({ type: 'notification', notification });
    }

    for (const job of this.runtime.db.listJobs()) {
      if (job.status !== 'active') continue;
      if (job.nextRunAt && job.nextRunAt > nowIso) continue;
      if (job.kind === 'http-watch') {
        this.runtime.setMascot('running');
        await this.runWatch(job.id);
        this.runtime.setMascot('idle');
      }
    }

    const last = this.runtime.db.getSetting<string>('retention_ran', '');
    if (!last || now.getTime() - Date.parse(last) > 60 * 60 * 1000) {
      const days = this.runtime.guardian.public().retentionDays;
      const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
      this.runtime.db.applyRetention(cutoff);
      this.runtime.db.setSetting('retention_ran', nowIso);
    }
  }

  private async runWatch(id: string): Promise<void> {
    const job = this.runtime.db.getJob(id);
    if (!job) return;
    const url = String(job.payload.url ?? '');
    const approvalId = String(job.payload.approvalId ?? '');
    try {
      this.runtime.permissions.assertApproved(approvalId);
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      const text = htmlToText(await response.text());
      const hash = sha256Hex(text);
      const changed = Boolean(job.lastHash && job.lastHash !== hash);
      const interval = Number(job.payload.intervalMinutes ?? 60);
      job.lastHash = hash;
      job.lastRunAt = this.runtime.now().toISOString();
      job.nextRunAt = new Date(this.runtime.now().getTime() + interval * 60_000).toISOString();
      job.status = 'active';
      this.runtime.db.saveJob(job);
      if (changed) {
        const notification = this.runtime.db.addNotification(
          'Page changed',
          `${job.title} looks different from the last check.`,
          'watch',
          this.runtime.now().toISOString(),
        );
        this.runtime.bus.emit({ type: 'notification', notification });
      }
    } catch (error) {
      job.status = 'error';
      job.lastRunAt = this.runtime.now().toISOString();
      this.runtime.db.saveJob(job);
      const notification = this.runtime.db.addNotification(
        'Watch failed',
        error instanceof Error ? error.message : 'The page could not be checked.',
        'watch',
        this.runtime.now().toISOString(),
      );
      this.runtime.bus.emit({ type: 'notification', notification });
    }
  }
}
