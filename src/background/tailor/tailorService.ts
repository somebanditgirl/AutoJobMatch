// Tailored resumes (P5.1), worker side. Builds the skeleton from confirmed
// claims, asks the reasoning-tier model for bullet text and skill order,
// verifies every line (core/tailor/verify.ts), gives the model one chance
// to rewrite failed lines, then drops whatever still fails. The result is
// saved as a new artifact version with its prompt version, model and the
// verifier's report.
//
// Capability isolation (AGENTS §5.4): the prompt carries the job's
// requirements (untrusted, delimited) and the confirmed claims the resume
// may use; no contact details, no preferences, no sensitive answers. The
// model's output can only fill the reply schema; it chooses no URLs,
// recipients or actions.
//
// MV3 lifecycle (§5.2): tailoring is started by the user and saved in one
// write when it finishes. A worker killed mid-call saves nothing; the user
// runs it again.
import type { JobExtraction } from '../../core/jobs/extraction';
import type { Job } from '../../core/jobs/job';
import type { ChatMessage } from '../../core/llm/types';
import type { Claim, Contact } from '../../core/profile/claims';
import { buildProfileIndex } from '../../core/scoring/rubric';
import {
  assembleResume,
  buildSkeleton,
  buildTailorPrompt,
  dropReport,
  plainResume,
  type Assembled,
  type TailorJob,
  type TailorReply,
} from '../../core/tailor/resume';
import { assembleLetter, buildCoverLetterPrompt, type AssembledLetter, type CoverLetterReply } from '../../core/tailor/coverLetter';
import { buildVerifyContext } from '../../core/tailor/verify';
import type { ArtifactStore, LetterArtifact, ResumeArtifact } from '../../storage/artifactStore';

/** One tailor_resume call's reply and where it came from. */
export interface TailorCall {
  data: TailorReply;
  promptVersion: number;
  provider: string;
  model: string;
  usd: number | null;
}

/** One tailor_cover_letter call's reply and where it came from. */
export type LetterCall = Omit<TailorCall, 'data'> & { data: CoverLetterReply };

export interface TailorAi {
  available: () => Promise<boolean>;
  /** One tailor_resume call; `jobId` attributes its cost. */
  tailor: (messages: readonly ChatMessage[], jobId: string) => Promise<TailorCall>;
  /** One tailor_cover_letter call; `jobId` attributes its cost. */
  letter: (messages: readonly ChatMessage[], jobId: string) => Promise<LetterCall>;
}

export interface TailorDeps {
  job: (jobId: string) => Promise<Job | undefined>;
  extraction: (jobId: string) => Promise<JobExtraction | null>;
  claims: () => Promise<Claim[]>;
  /** The default resume's contact details (empty strings when there is none). */
  contact: () => Promise<Contact>;
  promiscuity: () => Promise<number>;
  artifacts: ArtifactStore;
  ai: TailorAi;
  now: () => number;
  log: { info: (msg: string, ctx?: Record<string, unknown>) => void; warn: (msg: string, ctx?: Record<string, unknown>) => void };
}

/** A failure the page can show as is: plain words, no model output. */
export class TailorError extends Error {
  constructor(
    readonly kind: 'not_found' | 'no_facts' | 'no_ai' | 'unverified',
    message: string,
  ) {
    super(message);
    this.name = 'TailorError';
  }
}

export function tailorService(deps: TailorDeps) {
  async function tailor(jobId: string): Promise<ResumeArtifact> {
    const job = await deps.job(jobId);
    if (!job) throw new TailorError('not_found', 'That job is no longer in your list.');
    const [claims, contact, promiscuity, extraction] = await Promise.all([deps.claims(), deps.contact(), deps.promiscuity(), deps.extraction(jobId)]);
    const confirmed = claims.filter((c) => c.status === 'confirmed');
    if (!confirmed.some((c) => c.data.kind === 'role')) {
      throw new TailorError('no_facts', 'Confirm at least one role on your Profile first: the resume is built only from facts you confirmed.');
    }
    const sk = buildSkeleton(claims, contact, promiscuity);
    const months = buildProfileIndex(confirmed, deps.now()).months;
    const tjob: TailorJob = { title: job.title, company: job.company, mustHaves: extraction?.mustHaves ?? [], niceToHaves: extraction?.niceToHaves ?? [] };
    const ctx = buildVerifyContext({ claims, jobTerms: [...tjob.mustHaves, ...tjob.niceToHaves], targetCompany: job.company, contact });

    const base = { jobId, kind: 'resume' as const, createdAt: deps.now() };
    if (!(await deps.ai.available())) {
      return deps.artifacts.add({ ...base, origin: { promptVersion: 0, provider: null, model: null, usd: null }, resume: plainResume(sk, months), report: { dropped: [], regenerated: false } });
    }

    const first = await deps.ai.tailor(buildTailorPrompt(sk, tjob), jobId);
    let result: Assembled = assembleResume(sk, first.data, ctx, months);
    let last = first;
    let usd = first.usd;
    let regenerated = false;
    if (result.failures.length > 0) {
      try {
        const second = await deps.ai.tailor(buildTailorPrompt(sk, tjob, result.failures), jobId);
        result = assembleResume(sk, second.data, ctx, months);
        last = second;
        usd = usd === null && second.usd === null ? null : (usd ?? 0) + (second.usd ?? 0);
        regenerated = true;
      } catch (err) {
        // Keep the first attempt's verified lines; its failures are dropped.
        deps.log.warn('tailor regeneration failed', { error: err });
      }
    }
    const artifact = await deps.artifacts.add({
      ...base,
      origin: { promptVersion: last.promptVersion, provider: last.provider, model: last.model, usd },
      resume: result.resume,
      report: { dropped: dropReport(result.failures), regenerated },
    });
    deps.log.info('resume tailored', { version: artifact.version, dropped: result.failures.length, regenerated, fallbackRoles: result.resume.roles.filter((r) => r.fallback).length });
    return artifact;
  }

  /**
   * A cover letter whose every paragraph passed verification. Needs AI: with
   * none set up there is no letter (the user's own words can't be assembled
   * into one). Throws `unverified` when fewer than two paragraphs pass even
   * after one rewrite.
   */
  async function coverLetter(jobId: string): Promise<LetterArtifact> {
    const job = await deps.job(jobId);
    if (!job) throw new TailorError('not_found', 'That job is no longer in your list.');
    if (!(await deps.ai.available())) throw new TailorError('no_ai', 'Cover letters need an AI provider. Add one in Settings.');
    const [claims, contact, extraction] = await Promise.all([deps.claims(), deps.contact(), deps.extraction(jobId)]);
    if (!claims.some((c) => c.status === 'confirmed' && c.data.kind === 'role')) {
      throw new TailorError('no_facts', 'Confirm at least one role on your Profile first: the letter is written only from facts you confirmed.');
    }
    const tjob: TailorJob = { title: job.title, company: job.company, mustHaves: extraction?.mustHaves ?? [], niceToHaves: extraction?.niceToHaves ?? [] };
    const ctx = buildVerifyContext({ claims, jobTerms: [...tjob.mustHaves, ...tjob.niceToHaves], targetCompany: job.company, contact });

    const first = await deps.ai.letter(buildCoverLetterPrompt(claims, tjob), jobId);
    let result: AssembledLetter = assembleLetter(first.data, ctx);
    let last = first;
    let usd = first.usd;
    let regenerated = false;
    if (result.failures.length > 0) {
      try {
        const second = await deps.ai.letter(buildCoverLetterPrompt(claims, tjob, result.failures), jobId);
        const retry = assembleLetter(second.data, ctx);
        usd = usd === null && second.usd === null ? null : (usd ?? 0) + (second.usd ?? 0);
        regenerated = true;
        // Keep the first attempt if the rewrite came out worse.
        if (retry.letter || !result.letter) {
          result = retry;
          last = second;
        }
      } catch (err) {
        deps.log.warn('cover letter regeneration failed', { error: err });
      }
    }
    if (!result.letter) {
      deps.log.warn('cover letter failed verification', { failures: result.failures.length });
      throw new TailorError('unverified', "The letter didn't pass the fact check, so it wasn't saved. Confirm more facts on your Profile, or try again.");
    }
    const artifact = await deps.artifacts.add({
      jobId,
      kind: 'cover_letter' as const,
      createdAt: deps.now(),
      origin: { promptVersion: last.promptVersion, provider: last.provider, model: last.model, usd },
      letter: result.letter,
      report: { dropped: dropReport(result.failures), regenerated },
    });
    deps.log.info('cover letter written', { version: artifact.version, dropped: result.failures.length, regenerated });
    return artifact;
  }

  return {
    tailor,
    coverLetter,
    latest: (jobId: string) => deps.artifacts.latestResume(jobId),
    latestLetter: (jobId: string) => deps.artifacts.latestLetter(jobId),
    versions: (jobId: string) => deps.artifacts.forJob(jobId),
  };
}

export type TailorService = ReturnType<typeof tailorService>;
