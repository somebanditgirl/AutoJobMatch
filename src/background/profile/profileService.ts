// Service-worker side of the Master Profile (P2.2): the handlers behind the
// PROFILE_* messages, and the one-time import of the legacy resume slots.
// All PROFILE_* messages are extension-page-only (they are not in
// CONTENT_SCRIPT_ALLOWED), because they return the whole profile.
import { z } from 'zod';
import type { Claim, ClaimConflict, Resume } from '../../core/profile/claims';
import { extractClaims, type ParsedResume } from '../../core/profile/extract';
import { legacySlotImports, type LegacyFile, type LegacySlots } from '../../core/profile/legacySlots';
import type { Database } from '../../storage/db';
import { KV_STORE } from '../../storage/dataDb';
import type { ProfileStore, UserClaimStatus } from '../../storage/profileStore';
import { defineRecord } from '../../storage/record';
import { kvRecord } from '../../storage/repos/kv';

export const PROFILE_IMPORT_KEY = 'profileLegacyImport';

const importMarkerSchema = z.object({
  at: z.number(),
  imported: z.array(z.number().int()),
  skipped: z.array(z.number().int()),
});
export type ImportMarker = z.infer<typeof importMarkerSchema>;
const IMPORT_MARKER = defineRecord({ name: 'profileLegacyImport', version: 1, schema: importMarkerSchema });

export interface ProfileServiceDeps {
  db: Database;
  store: ProfileStore;
  /** The legacy slots and their files (userData.ts). */
  legacy: { slots: () => Promise<LegacySlots>; files: () => Promise<(LegacyFile | null)[]> };
  /** Runs the parse_resume task on resume text. */
  parse: (text: string) => Promise<ParsedResume>;
  now: () => number;
  newId: () => string;
  log: { info: (msg: string, ctx?: Record<string, unknown>) => void };
}

/** A resume as pages see it: the DOCX bytes and full text stay in the worker. */
export type ResumeView = Omit<Resume, 'docxBase64' | 'text'> & { hasDocx: boolean; textLength: number };

export interface ProfileView {
  resumes: ResumeView[];
  claims: Claim[];
  conflicts: ClaimConflict[];
}

export interface AddResumeInput {
  label: string;
  roleTracks: string[];
  fileName: string;
  fileType: 'pdf' | 'docx' | 'txt';
  text: string;
  docxBase64?: string | null | undefined;
  makeDefault?: boolean | undefined;
}

export interface AddResumeResult {
  resumeId: string;
  added: number;
  matched: number;
  conflicts: number;
}

function view(r: Resume): ResumeView {
  const { docxBase64, text, ...rest } = r;
  return { ...rest, hasDocx: docxBase64 !== null, textLength: text.length };
}

export function profileService(deps: ProfileServiceDeps) {
  const { store } = deps;
  const marker = kvRecord(deps.db, KV_STORE, PROFILE_IMPORT_KEY, IMPORT_MARKER);
  let importing: Promise<ImportMarker> | null = null;

  /**
   * Imports the legacy slots once. Idempotent and safe to interrupt: slot
   * resumes have fixed ids, an import already done is skipped, and the
   * marker is written only after every slot is in. The legacy slots are left
   * as they are: the classic profile page and the content scripts still read
   * them.
   */
  async function runImport(): Promise<ImportMarker> {
    const done = await marker.get();
    if (done) return done;
    const now = deps.now();
    const { imports, skipped } = legacySlotImports(await deps.legacy.slots(), await deps.legacy.files(), now);
    const imported: number[] = [];
    for (const imp of imports) {
      if (!(await store.resumes.get(imp.resume.id))) {
        try {
          await store.resumes.add(imp.resume, imp.extracted, { makeDefault: imp.makeDefault });
        } catch (err) {
          // Another context imported it first; anything else is a real failure.
          if (!(await store.resumes.get(imp.resume.id))) throw err;
        }
      }
      imported.push(imp.slot);
    }
    const result: ImportMarker = { at: now, imported, skipped };
    await marker.set(result);
    if (imported.length || skipped.length) deps.log.info('legacy resume slots imported into the profile', { imported, skipped });
    return result;
  }

  function ensureImported(): Promise<ImportMarker> {
    importing ??= runImport().finally(() => {
      importing = null;
    });
    return importing;
  }

  async function get(): Promise<ProfileView> {
    await ensureImported();
    const [resumes, claims, conflicts] = await Promise.all([store.resumes.list(), store.claims.list(), store.conflicts.open()]);
    return { resumes: resumes.map(view), claims, conflicts };
  }

  async function addResume(input: AddResumeInput): Promise<AddResumeResult> {
    await ensureImported();
    const parsed = await deps.parse(input.text);
    const extracted = extractClaims(parsed);
    const now = deps.now();
    const resumeId = deps.newId();
    const result = await store.resumes.add(
      {
        id: resumeId,
        label: input.label,
        roleTracks: input.roleTracks,
        fileName: input.fileName,
        fileType: input.fileType,
        docxBase64: input.fileType === 'docx' ? (input.docxBase64 ?? null) : null,
        text: input.text,
        contact: extracted.contact,
        summary: extracted.summary,
        createdAt: now,
        updatedAt: now,
        parsedAt: now,
      },
      extracted,
      { makeDefault: input.makeDefault === true },
    );
    return { resumeId, added: result.added.length, matched: result.matched.length, conflicts: result.conflicts.length };
  }

  return {
    ensureImported,
    get,
    addResume,
    updateResume: async (id: string, patch: { label?: string | undefined; roleTracks?: string[] | undefined; isDefault?: true | undefined }) => {
      await ensureImported();
      const clean: { label?: string; roleTracks?: string[]; isDefault?: true } = {};
      if (patch.label !== undefined) clean.label = patch.label;
      if (patch.roleTracks !== undefined) clean.roleTracks = patch.roleTracks;
      if (patch.isDefault) clean.isDefault = true;
      return view(await store.resumes.update(id, clean, deps.now()));
    },
    removeResume: async (id: string) => {
      await ensureImported();
      return store.resumes.remove(id, deps.now());
    },
    setClaimStatus: async (id: string, status: UserClaimStatus) => {
      await ensureImported();
      return store.claims.setStatus(id, status, deps.now());
    },
    settleConflict: async (id: string, keep: 'first' | 'second' | 'both') => {
      await ensureImported();
      return store.conflicts.settle(id, keep, deps.now());
    },
  };
}

export type ProfileService = ReturnType<typeof profileService>;
