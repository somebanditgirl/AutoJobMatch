import { describe, expect, it } from 'vitest';
import { admitMessage, classifySender, contentProfile, rejectionError } from '../../src/background/messaging/router';
import { CONTENT_SCRIPT_ALLOWED, messageSchema, type MessageType } from '../../src/shared/messages';

const RUNTIME_ID = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_ORIGIN = `chrome-extension://${RUNTIME_ID}`;

const page = { id: RUNTIME_ID, origin: EXT_ORIGIN, url: `${EXT_ORIGIN}/profile.html#settings`, tab: { id: 7 } };
const pageNoTab = { id: RUNTIME_ID, origin: EXT_ORIGIN, url: `${EXT_ORIGIN}/offscreen.html` };
const content = { id: RUNTIME_ID, origin: 'https://boards.example.com', url: 'https://boards.example.com/jobs/1', tab: { id: 3 } };

const admit = (raw: unknown, sender: Parameters<typeof admitMessage>[1]) => admitMessage(raw, sender, RUNTIME_ID, EXT_ORIGIN);

const ALL_TYPES = messageSchema.options.map((o) => o.shape.type.value);
const PAGE_ONLY: MessageType[] = ALL_TYPES.filter((t) => !CONTENT_SCRIPT_ALLOWED.has(t));

describe('classifySender', () => {
  it('treats extension-origin senders as extension pages, in a tab or not', () => {
    expect(classifySender(page, RUNTIME_ID, EXT_ORIGIN)).toBe('extension_page');
    expect(classifySender(pageNoTab, RUNTIME_ID, EXT_ORIGIN)).toBe('extension_page');
  });

  it('treats web-origin senders with a tab as content scripts', () => {
    expect(classifySender(content, RUNTIME_ID, EXT_ORIGIN)).toBe('content_script');
  });

  it('falls back to the URL when origin is missing', () => {
    expect(classifySender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/profile.html` }, RUNTIME_ID, EXT_ORIGIN)).toBe('extension_page');
    expect(classifySender({ id: RUNTIME_ID, url: 'https://x.test/', tab: {} }, RUNTIME_ID, EXT_ORIGIN)).toBe('content_script');
  });

  it('rejects other extensions', () => {
    expect(classifySender({ ...page, id: 'someotherextensionidxxxxxxxxxxxx' }, RUNTIME_ID, EXT_ORIGIN)).toBeNull();
    expect(classifySender({ ...content, id: undefined }, RUNTIME_ID, EXT_ORIGIN)).toBeNull();
  });

  it('rejects a web-origin sender with no tab', () => {
    expect(classifySender({ id: RUNTIME_ID, origin: 'https://x.test' }, RUNTIME_ID, EXT_ORIGIN)).toBeNull();
  });

  it('rejects a sender with no origin or URL', () => {
    expect(classifySender({ id: RUNTIME_ID, tab: {} }, RUNTIME_ID, EXT_ORIGIN)).toBeNull();
  });
});

describe('admitMessage', () => {
  it('admits a valid page message and returns the parsed copy', () => {
    const r = admit({ type: 'GET_SETTINGS', extra: 'dropped' }, page);
    expect(r).toEqual({ ok: true, context: 'extension_page', message: { type: 'GET_SETTINGS' } });
  });

  it('admits allowed content-script messages', () => {
    const r = admit({ type: 'ANALYZE_JOB', jobDescription: 'JD', jobTitle: 'Engineer', company: 'Acme' }, content);
    expect(r.ok && r.context).toBe('content_script');
  });

  it('blocks GET_SETTINGS from a content script', () => {
    expect(admit({ type: 'GET_SETTINGS' }, content)).toEqual({ ok: false, reason: 'forbidden', type: 'GET_SETTINGS' });
  });

  it.each(PAGE_ONLY)('blocks page-only type %s from a content script', (type) => {
    const r = admit({ type }, content);
    expect(r.ok).toBe(false);
    // Either forbidden outright, or rejected earlier for a missing payload: never admitted.
    if (!r.ok) expect(['forbidden', 'invalid_message']).toContain(r.reason);
  });

  it('keeps secrets, the raw resume and profile writes page-only', () => {
    for (const t of ['GET_SETTINGS', 'SAVE_SETTINGS', 'CLEAR_API_KEYS', 'GET_RESUME_SLOTS', 'SAVE_RESUME_SLOTS', 'DELETE_RESUME_SLOT', 'GET_MODEL_CACHE', 'GET_STATS_DATA', 'EXPORT_DEBUG_LOG', 'CLEAR_DEBUG_LOG', 'GET_LLM_USAGE', 'SAVE_LLM_BUDGET', 'LIST_MODELS', 'TEST_CONNECTION', 'GET_RAW_RESUME', 'SAVE_RAW_RESUME', 'SAVE_PROFILE', 'SAVE_QA_LIST', 'SUGGEST_QA_ANSWERS', 'IMPORT_LINKEDIN_PROFILE', 'GET_LINKEDIN_PROFILE', 'DELETE_LINKEDIN_PROFILE', 'SET_LINKEDIN_SOURCE'] as const) {
      expect(CONTENT_SCRIPT_ALLOWED.has(t)).toBe(false);
    }
  });

  it('keeps every PROFILE_* message page-only, even when well-formed', () => {
    const profileTypes = ALL_TYPES.filter((t) => t.startsWith('PROFILE_'));
    expect(profileTypes.length).toBeGreaterThanOrEqual(6);
    for (const t of profileTypes) expect(CONTENT_SCRIPT_ALLOWED.has(t)).toBe(false);
    expect(admit({ type: 'PROFILE_GET' }, content)).toEqual({ ok: false, reason: 'forbidden', type: 'PROFILE_GET' });
    expect(admit({ type: 'PROFILE_GET' }, page).ok).toBe(true);
  });

  it('keeps every COACH_* message page-only and validates its payload', () => {
    const coachTypes = ALL_TYPES.filter((t) => t.startsWith('COACH_'));
    expect(coachTypes.length).toBe(6);
    for (const t of coachTypes) expect(CONTENT_SCRIPT_ALLOWED.has(t)).toBe(false);
    expect(admit({ type: 'COACH_GET' }, content)).toEqual({ ok: false, reason: 'forbidden', type: 'COACH_GET' });
    expect(admit({ type: 'COACH_SAVE_SETTINGS', promiscuity: 50, interviewEveryDays: 21 }, page).ok).toBe(true);
    expect(admit({ type: 'COACH_SAVE_SETTINGS', promiscuity: 101, interviewEveryDays: 21 }, page).ok).toBe(false);
    expect(admit({ type: 'COACH_SAVE_SETTINGS', promiscuity: 50.5, interviewEveryDays: 21 }, page).ok).toBe(false);
    expect(admit({ type: 'COACH_SAVE_SETTINGS', promiscuity: 50, interviewEveryDays: 7 }, page).ok).toBe(false);
    // The autonomous floor isn't settable from a page message.
    const extra = admit({ type: 'COACH_SAVE_SETTINGS', promiscuity: 50, interviewEveryDays: 21, autonomousInferenceFloor: 0.1 }, page);
    expect(extra.ok && extra.message).toEqual({ type: 'COACH_SAVE_SETTINGS', promiscuity: 50, interviewEveryDays: 21 });
    expect(admit({ type: 'COACH_ANSWER', id: 'q1', answer: 'x'.repeat(2_001) }, page).ok).toBe(false);
    expect(admit({ type: 'COACH_DISMISS', id: '' }, page).ok).toBe(false);
  });

  it('keeps discovery messages page-only; a content script may only save a job, with capped text', () => {
    for (const t of ['JOBS_GET', 'JOBS_RUN_NOW', 'JOB_SOURCE_ADD', 'JOB_SOURCE_SET_ENABLED', 'JOB_SOURCE_REMOVE'] as const) {
      expect(CONTENT_SCRIPT_ALLOWED.has(t)).toBe(false);
    }
    expect(admit({ type: 'JOBS_GET' }, content)).toEqual({ ok: false, reason: 'forbidden', type: 'JOBS_GET' });
    const add = admit({ type: 'JOB_SOURCE_ADD', url: 'jobs.lever.co/acme' }, page);
    expect(add.ok && add.message).toEqual({ type: 'JOB_SOURCE_ADD', url: 'jobs.lever.co/acme', label: '' });
    expect(admit({ type: 'JOB_SOURCE_ADD', url: ' ' }, page).ok).toBe(false);
    expect(admit({ type: 'SAVE_JOB', jobData: { title: 'x', description: 'd' } }, content).ok).toBe(true);
    expect(admit({ type: 'SAVE_JOB', jobData: { title: 'x', description: 'd'.repeat(200_001) } }, content).ok).toBe(false);
  });

  it('validates PROFILE_* payloads', () => {
    const add = { type: 'PROFILE_ADD_RESUME', label: 'Backend', fileName: 'cv.pdf', fileType: 'pdf', text: 'x'.repeat(40) };
    const ok = admit(add, page);
    expect(ok.ok && ok.message).toMatchObject({ roleTracks: [] });
    expect(admit({ ...add, text: 'too short' }, page).ok).toBe(false);
    expect(admit({ ...add, label: '   ' }, page).ok).toBe(false);
    expect(admit({ ...add, fileType: 'exe' }, page).ok).toBe(false);
    expect(admit({ ...add, roleTracks: Array(21).fill('x') }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_SET_CLAIM_STATUS', id: 'c1', status: 'inferred' }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_SET_CLAIM_STATUS', id: 'c1', status: 'confirmed' }, page).ok).toBe(true);
    expect(admit({ type: 'PROFILE_UPDATE_RESUME', id: 'r1', isDefault: false }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_SETTLE_CONFLICT', id: 'f1', keep: 'neither' }, page).ok).toBe(false);
    // Edits: known kinds only, no empty facts; an achievement's role is never taken from the page.
    expect(admit({ type: 'PROFILE_EDIT_CLAIM', id: 'c1', edit: { kind: 'skill', name: 'Go' } }, page).ok).toBe(true);
    expect(admit({ type: 'PROFILE_EDIT_CLAIM', id: 'c1', edit: { kind: 'skill', name: ' ' } }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_EDIT_CLAIM', id: 'c1', edit: { kind: 'clearance', name: 'TS' } }, page).ok).toBe(false);
    const ach = admit({ type: 'PROFILE_EDIT_CLAIM', id: 'c1', edit: { kind: 'achievement', text: 'Did it', roleId: 'other' } }, page);
    expect(ach.ok && ach.message).toEqual({ type: 'PROFILE_EDIT_CLAIM', id: 'c1', edit: { kind: 'achievement', text: 'Did it' } });
    expect(admit({ type: 'PROFILE_ADD_CLAIM', add: { kind: 'role', name: 'x' } }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_APPLY_REPLACE', token: '' }, page).ok).toBe(false);
    expect(admit({ type: 'PROFILE_APPLY_REPLACE', token: 'tok' }, content)).toMatchObject({ ok: false, reason: 'forbidden' });
  });

  it('lets a content script ask for a fill plan, with valid fields only, and keeps the Q&A bank page-only', () => {
    const field = { id: 'email', kind: 'email', label: 'Email' };
    const r = admit({ type: 'FILL_PLAN', fields: [field] }, content);
    expect(r.ok && r.message).toMatchObject({ type: 'FILL_PLAN', fields: [{ id: 'email', kind: 'email', label: 'Email', options: [], required: false }] });
    expect(admit({ type: 'FILL_PLAN', fields: Array(301).fill(field) }, content).ok).toBe(false);
    expect(admit({ type: 'FILL_PLAN', fields: [{ ...field, label: 'x'.repeat(5_000) }] }, content).ok).toBe(false);
    expect(admit({ type: 'GET_QA_LIST' }, content)).toMatchObject({ ok: false, reason: 'forbidden' });
  });

  it('keeps tailoring page-only and validates the open questions a content script sends', () => {
    expect(admit({ type: 'TAILOR_RESUME', jobId: 'lever:acme:1' }, content)).toMatchObject({ ok: false, reason: 'forbidden' });
    expect(admit({ type: 'TAILOR_GET', jobId: 'lever:acme:1' }, page).ok).toBe(true);
    const q = { question_id: 'q1', question_text: 'Why us?', field_type: 'textarea' };
    const r = admit({ type: 'GENERATE_AUTOFILL', formFields: [q] }, content);
    expect(r.ok && r.message).toMatchObject({ formFields: [{ ...q, required: false, available_options: [], max_length: null }], job: null });
    expect(admit({ type: 'GENERATE_AUTOFILL', formFields: [{ ...q, field_type: 'script' }] }, content).ok).toBe(false);
    expect(admit({ type: 'GENERATE_AUTOFILL', formFields: [{ ...q, question_text: 'x'.repeat(1_001) }] }, content).ok).toBe(false);
    expect(admit({ type: 'GENERATE_AUTOFILL', formFields: [], job: { title: 'T', requirements: Array(61).fill('x') } }, content).ok).toBe(false);
  });

  it('rejects unknown types without echoing them', () => {
    const r = admit({ type: 'DROP_TABLES' }, page);
    expect(r).toEqual({ ok: false, reason: 'invalid_message', type: null });
  });

  it('rejects non-object and type-less messages', () => {
    for (const raw of [null, undefined, 'GET_SETTINGS', 42, [], {}]) {
      expect(admit(raw, page)).toMatchObject({ ok: false, reason: 'invalid_message' });
    }
  });

  it('rejects malformed payloads', () => {
    expect(admit({ type: 'BUILD_COVER_LETTER_FILE', format: 'exe', text: 'x' }, content)).toMatchObject({ ok: false, reason: 'invalid_message' });
    expect(admit({ type: 'FILL_PLAN', fields: 'not-an-array' }, content)).toMatchObject({ ok: false, reason: 'invalid_message' });
    expect(admit({ type: 'FILL_PLAN', fields: [{ id: 'x', kind: 'script' }] }, content)).toMatchObject({ ok: false, reason: 'invalid_message' });
    expect(admit({ type: 'DELETE_JOB', jobId: { $ne: null } }, content)).toMatchObject({ ok: false, reason: 'invalid_message' });
  });

  it('caps oversized page-supplied text', () => {
    const huge = 'x'.repeat(200_001);
    expect(admit({ type: 'ANALYZE_JOB', jobDescription: huge }, content)).toMatchObject({ ok: false, reason: 'invalid_message' });
    expect(admit({ type: 'ANALYZE_JOB', jobDescription: 'x'.repeat(200_000) }, content).ok).toBe(true);
  });

  it('only accepts simple OPEN_PROFILE_TAB hashes', () => {
    expect(admit({ type: 'OPEN_PROFILE_TAB', hash: 'saved' }, content).ok).toBe(true);
    expect(admit({ type: 'OPEN_PROFILE_TAB', hash: '../../evil' }, content).ok).toBe(false);
  });

  it('rejects messages from other extensions before parsing', () => {
    expect(admit({ type: 'GET_PROVIDERS' }, { ...page, id: 'nope' })).toEqual({ ok: false, reason: 'foreign_sender', type: 'GET_PROVIDERS' });
  });

  it('accepts the payload shapes the legacy callers send', () => {
    const cases: [unknown, typeof page | typeof content][] = [
      [{ type: 'SAVE_JOB', jobData: { title: 'Eng', company: 'Acme', location: '', salary: '', score: 72, url: 'https://x.test/j', date: '2026-12-12' } }, content],
      [{ type: 'MARK_APPLIED', jobData: { title: null, company: 'Acme', score: 0 } }, content],
      [{ type: 'GENERATE_COVER_LETTER', jobDescription: 'JD', analysis: { matchingSkills: ['ts'], matchScore: 80 }, jobMeta: { title: 'Eng', company: 'Acme' } }, content],
      [{ type: 'BUILD_COVER_LETTER_FILE', format: 'pdf', text: 'Body', header: { name: 'A', contactLine: 'a@x.test' }, today: 'Dec 12, 2026', jobMeta: { company: 'Acme', title: 'Eng' } }, content],
      [{ type: 'GENERATE_TAILORED_RESUME', rewrittenBullets: [{ original: 'a', improved: 'b' }], customBullets: [{ targetSection: 'experience', targetIdx: 0, text: 't' }], missingSkills: [] }, content],
      [{ type: 'GENERATE_CUSTOM_BULLET', description: 'd', targetRole: 'Eng at Acme', jobDescription: 'JD', missingSkills: ['x'], excludedSkills: [] }, content],
      [{ type: 'REWRITE_SINGLE_BULLET', originalBullet: 'o', currentEdit: '', jobDescription: 'JD', missingSkills: [], excludedSkills: [] }, content],
      [{ type: 'GENERATE_AUTOFILL', formFields: [{ question_id: 'q1', label: 'Name', type: 'text' }] }, content],
      [{ type: 'SAVE_RAW_RESUME', rawResumeBase64: null, fileType: 'pdf' }, page],
      [{ type: 'SAVE_SETTINGS', settings: { provider: 'anthropic', apiKey: 'k', model: 'm', temperature: 0.3, keys: {} } }, page],
      [{ type: 'SAVE_PROFILE', profile: { name: 'A', experience: [] } }, page],
      [{ type: 'LIST_MODELS', provider: 'openai', apiKey: 'k' }, page],
      [{ type: 'DELETE_APPLIED_JOB', jobId: '1765000000000' }, page],
      [{ type: 'SAVE_RESUME_SLOTS', state: { slots: [{ name: 'A' }, null, null], names: ['Main', 'Resume 2', 'Resume 3'], active: 0 } }, page],
      [{ type: 'GET_SLOT_SUMMARY' }, content],
      [{ type: 'SWITCH_SLOT', slot: 2 }, content],
      [{ type: 'GET_CACHED_ANALYSIS' }, content],
      [{ type: 'SET_CACHED_ANALYSIS', url: 'https://x.test/j', data: { analysis: { matchScore: 70 } } }, content],
      [{ type: 'GET_JOB_NOTES' }, content],
      [{ type: 'SAVE_JOB_NOTES', text: 'call back Tuesday' }, content],
    ];
    for (const [raw, sender] of cases) {
      const r = admit(raw, sender);
      expect(r.ok, JSON.stringify(raw)).toBe(true);
    }
  });

  it('rejects out-of-range slots and malformed slot state', () => {
    expect(admit({ type: 'SWITCH_SLOT', slot: 3 }, content).ok).toBe(false);
    expect(admit({ type: 'SAVE_RESUME_SLOTS', state: { slots: [null], names: ['a'], active: 0 } }, page).ok).toBe(false);
  });

  it('per-page messages carry no key a page could use to reach another page', () => {
    // GET_CACHED_ANALYSIS and GET_JOB_NOTES have no URL field: extra fields are stripped.
    const r = admit({ type: 'GET_JOB_NOTES', url: 'https://other.test/' }, content);
    expect(r.ok && r.message).toEqual({ type: 'GET_JOB_NOTES' });
  });

  it('preserves unknown nested fields in legacy blobs', () => {
    const r = admit({ type: 'SAVE_PROFILE', profile: { name: 'A', custom: { deep: 1 } } }, page);
    expect(r.ok && r.message).toEqual({ type: 'SAVE_PROFILE', profile: { name: 'A', custom: { deep: 1 } } });
  });
});

describe('rejectionError', () => {
  it('has a message for each reason', () => {
    expect(rejectionError('foreign_sender')).toMatch(/sender/);
    expect(rejectionError('invalid_message')).toMatch(/invalid/);
    expect(rejectionError('forbidden')).toMatch(/not allowed/);
  });
});

describe('contentProfile', () => {
  const full = {
    name: 'Ada Example',
    email: 'ada@example.test',
    phone: '555-0100',
    location: 'Springfield',
    linkedin: 'https://linkedin.example/ada',
    github: 'https://github.example/ada',
    website: '',
    summary: 'Long summary',
    resumeText: 'FULL RESUME TEXT',
    skills: ['TypeScript'],
    education: [{ school: 'U' }],
    experience: [{ title: 'Engineer', company: 'Acme', dates: '2020-2024', description: 'Secret detail' }],
    projects: [{ name: 'Proj', description: 'More detail' }],
  };

  it('keeps contact fields and role/project names only', () => {
    expect(contentProfile(full)).toEqual({
      name: 'Ada Example',
      email: 'ada@example.test',
      phone: '555-0100',
      location: 'Springfield',
      linkedin: 'https://linkedin.example/ada',
      github: 'https://github.example/ada',
      website: '',
      experience: [{ title: 'Engineer', company: 'Acme' }],
      projects: [{ name: 'Proj', title: '' }],
    });
  });

  it('never includes resume text, descriptions, skills or education', () => {
    const json = JSON.stringify(contentProfile(full));
    for (const leaked of ['FULL RESUME TEXT', 'Secret detail', 'More detail', 'Long summary', 'TypeScript', 'school']) {
      expect(json).not.toContain(leaked);
    }
  });

  it('handles missing or malformed profiles', () => {
    expect(contentProfile(null)).toBeNull();
    expect(contentProfile('x')).toBeNull();
    expect(contentProfile({ name: 5, experience: 'no', projects: [null, 1, { name: 'P' }] })).toEqual({
      name: '', email: '', phone: '', location: '', linkedin: '', github: '', website: '',
      experience: [],
      projects: [{ name: 'P', title: '' }],
    });
  });
});
