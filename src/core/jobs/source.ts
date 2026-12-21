// A job board the user added for discovery (P3.2).
import { z } from 'zod';
import { DISCOVERY_ATS } from '../sources/policy';

export const lastRunSchema = z.object({
  at: z.number(),
  ok: z.boolean(),
  /** Open postings on the board. */
  found: z.number().int().min(0),
  added: z.number().int().min(0),
  closed: z.number().int().min(0),
  skipped: z.number().int().min(0),
  /** A short, PII-free reason when !ok. */
  error: z.string().max(300).nullable(),
});
export type LastRun = z.infer<typeof lastRunSchema>;

export const jobSourceSchema = z.object({
  /** `<ats>:<board>` */
  id: z.string().min(1).max(200),
  ats: z.enum(DISCOVERY_ATS),
  board: z.string().min(1).max(100),
  /** Company name to show; Lever and Ashby replies don't carry one. */
  label: z.string().min(1).max(200),
  enabled: z.boolean(),
  createdAt: z.number(),
  lastRun: lastRunSchema.nullable(),
});
export type JobSource = z.infer<typeof jobSourceSchema>;

/** Most boards a user can add. */
export const MAX_SOURCES = 100;
