/**
 * jobs/job-log.ts — Structured job logging.
 * Only identifiers, counts, durations and error messages are logged. Never
 * payloads, contact details, tokens or credentials.
 */
import { logInfo, logWarn, logError } from '../config/logger';

export interface JobLogFields {
  job: string;
  outcome?: string;
  eventId?: string;
  eventType?: string;
  correlationId?: string;
  messageId?: string;
  attempt?: number;
  durationMs?: number;
  count?: number;
  error?: string;
  [key: string]: string | number | boolean | undefined;
}

const clean = (fields: JobLogFields) =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));

export const jobInfo = (msg: string, fields: JobLogFields) => logInfo(`[job] ${msg}`, clean(fields));
export const jobWarn = (msg: string, fields: JobLogFields) => logWarn(`[job] ${msg}`, clean(fields));
export const jobError = (msg: string, fields: JobLogFields) =>
  logError(`[job] ${msg}`, new Error(fields.error || msg), clean(fields));

export const errorMessage = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).slice(0, 500);
