// One job's place in /jobs (P3.4–P3.5): filtered out (with reasons), or
// scored and either shortlisted or below the user's shortlist threshold.
// Pure: computed on read from the job, its stored extraction, the current
// preferences and claims, so a preference change re-ranks at once without
// another model call.
import type { Job } from '../jobs/job';
import type { JobExtraction } from '../jobs/extraction';
import type { Preferences } from '../preferences/schema';
import { filterJob, type FilterReason } from './filters';
import { scoreJob, type JobScore, type ProfileIndex } from './rubric';

export type Assessment =
  | { state: 'filtered'; reasons: FilterReason[]; score: null }
  | { state: 'shortlisted' | 'below'; reasons: []; score: JobScore };

export function assessJob(job: Job, extraction: JobExtraction | null, prefs: Preferences, index: ProfileIndex): Assessment {
  const reasons = filterJob(job, extraction, prefs);
  if (reasons.length > 0) return { state: 'filtered', reasons, score: null };
  const score = scoreJob(job, extraction, prefs, index);
  return { state: score.total >= prefs.shortlistAt ? 'shortlisted' : 'below', reasons: [], score };
}
