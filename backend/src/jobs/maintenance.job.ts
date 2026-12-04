/**
 * jobs/maintenance.job.ts — Cleanup and queue health monitoring (cron).
 * Deletes only short-lived security records that have already expired:
 * Google sign-in challenges and OTP tokens. No business data is deleted.
 */
import { prisma } from '../lib/prisma';
import { outboxRepository } from '../repositories/outbox.repository';
import { deleteExpiredChallenges } from '../services/auth-challenge.service';
import { jobInfo, jobWarn } from './job-log';

const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_OUTBOX_AFTER_MS = 15 * 60 * 1000;

export const runMaintenance = async (): Promise<{ challenges: number; otpTokens: number }> => {
  const started = Date.now();
  const challenges = await deleteExpiredChallenges(DAY_MS);
  const otp = await prisma.otpToken.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - DAY_MS) } } });
  jobInfo('Maintenance finished', {
    job: 'maintenance', outcome: 'ok', challenges, otpTokens: otp.count, durationMs: Date.now() - started,
  });
  return { challenges, otpTokens: otp.count };
};

/** Logs a warning when events are dead-lettered or pending for too long. */
export const checkOutboxHealth = async (): Promise<{ dead: number; stale: number; pending: number }> => {
  const counts = await outboxRepository.getHealthCounts(STALE_OUTBOX_AFTER_MS);
  if (counts.dead > 0 || counts.stale > 0) {
    jobWarn('Outbox needs attention', { job: 'health', outcome: 'degraded', ...counts });
  } else {
    jobInfo('Outbox healthy', { job: 'health', outcome: 'ok', ...counts });
  }
  return counts;
};
