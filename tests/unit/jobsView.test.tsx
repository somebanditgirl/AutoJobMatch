import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobsView as JobsData, ListedJob } from '../../src/background/discovery/discoveryService';
import type { JobScore } from '../../src/core/scoring/rubric';
import type { Job } from '../../src/core/jobs/job';
import type { JobSource } from '../../src/core/jobs/source';
import { JobsView } from '../../src/ui/app/jobs/JobsView';

let root: HTMLElement;
let sendMessage: ReturnType<typeof vi.fn>;
let request: ReturnType<typeof vi.fn>;
let replies: Record<string, unknown>;

const source: JobSource = { id: 'lever:acme', ats: 'lever', board: 'acme', label: 'Acme', enabled: true, createdAt: 1, lastRun: { at: 1, ok: true, found: 2, added: 2, closed: 0, skipped: 0, error: null } };
const job: Job = {
  id: 'lever:acme:1',
  origin: 'lever',
  sourceId: 'lever:acme',
  externalId: '1',
  url: 'https://jobs.lever.co/acme/1',
  applyUrl: null,
  title: '<img src=x onerror=alert(1)>Backend Engineer',
  company: 'Acme',
  locations: ['Remote'],
  workplace: 'remote',
  employmentType: '',
  department: '',
  salary: { min: 150000, max: 200000, currency: 'USD', period: 'year' },
  description: '',
  postedAt: null,
  firstSeenAt: 1,
  lastSeenAt: 1,
  closedAt: null,
  dedupeKey: 'k',
  duplicateOf: null,
};
const closed: Job = { ...job, id: 'lever:acme:2', title: 'Old role', closedAt: 5 };
const filteredJob: Job = { ...job, id: 'lever:acme:3', title: 'Recruiter' };
const lowJob: Job = { ...job, id: 'lever:acme:4', title: 'Data Analyst' };

function score(total: number): JobScore {
  return {
    total,
    criteria: [
      { id: 'must_haves', weight: 30, score: 0.5, rationale: 'You meet 1 of 2 required. Missing: Terraform.' },
      { id: 'compensation', weight: 10, score: null, rationale: 'No pay posted.' },
    ],
    partial: false,
    matched: ['Python'],
    missing: ['Terraform'],
    inferredUsed: ['SQL'],
    version: 1,
  };
}
const listed = (j: Job, total: number): ListedJob => ({ job: j, assessment: { state: total >= 60 ? 'shortlisted' : 'below', reasons: [], score: score(total) }, read: 'done' });
const jobs: ListedJob[] = [
  listed(job, 82),
  listed(closed, 90),
  listed(lowJob, 40),
  { job: filteredJob, assessment: { state: 'filtered', reasons: [{ code: 'dealbreaker', text: 'It mentions “agency”, one of your dealbreakers.' }], score: null }, read: 'not_needed' },
];

function data(extra: Partial<JobsData> = {}): JobsData {
  return {
    sources: [source],
    jobs,
    scoring: { aiAvailable: true, shortlistAt: 60, stopped: null, pending: 0 },
    total: 4,
    lastRunAt: 1,
    running: false,
    nextRunInMinutes: 300,
    ...extra,
  };
}

beforeEach(() => {
  replies = { JOBS_GET: data(), JOB_SOURCE_ADD: { source, lastRun: source.lastRun }, JOB_SOURCE_SET_ENABLED: source, JOB_SOURCE_REMOVE: 2, JOBS_RUN_NOW: data() };
  sendMessage = vi.fn((msg: { type: string }) => Promise.resolve({ success: true, data: replies[msg.type] ?? null }));
  request = vi.fn(() => Promise.resolve(true));
  vi.stubGlobal('chrome', { runtime: { sendMessage }, permissions: { request } });
  vi.stubGlobal('confirm', () => true);
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}
async function mount() {
  await act(() => {
    render(<JobsView />, root);
  });
  await flush();
}
const sent = (type: string) => sendMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === type);
const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent.trim() === text);
const tab = (prefix: string) => [...root.querySelectorAll<HTMLButtonElement>('.tabs button')].find((b) => b.textContent.startsWith(prefix));
async function type(label: string, value: string) {
  const input = [...root.querySelectorAll('label')].find((l) => l.textContent.startsWith(label))?.querySelector('input');
  await act(() => {
    if (!input) return;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  });
}
async function submitAdd() {
  await act(() => {
    button('Add board')?.closest('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
  });
  await flush();
}

describe('JobsView', () => {
  it('lists boards and open jobs, rendering job text as text', async () => {
    await mount();
    expect(root.textContent).toContain('Acme');
    expect(root.textContent).toContain('2 open, 2 new.');
    const link = root.querySelector<HTMLAnchorElement>('.jobs a');
    expect(link?.textContent).toBe('<img src=x onerror=alert(1)>Backend Engineer');
    expect(root.querySelector('.jobs img')).toBeNull();
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(root.textContent).toContain('USD 150,000–200,000 per year');
    expect(root.textContent).not.toContain('Old role');
  });

  it('shows the shortlist by score with the reasons, and the other tabs on request', async () => {
    await mount();
    expect(tab('Shortlist')?.textContent).toBe('Shortlist (1)');
    expect(tab('Below threshold')?.textContent).toBe('Below threshold (1)');
    expect(tab('Filtered out')?.textContent).toBe('Filtered out (1)');
    expect(root.querySelector('.job-score')?.textContent).toBe('82');
    const why = root.querySelector('.job-why');
    expect(why?.textContent).toContain('Required skills');
    expect(why?.textContent).toContain('Missing: Terraform.');
    expect(why?.textContent).toContain('not counted');
    expect(why?.textContent).toContain("inferred and you haven't confirmed: SQL");
    expect(root.textContent).not.toContain('Data Analyst');
    await act(() => { tab('Filtered out')?.click(); });
    expect(root.textContent).toContain('Recruiter');
    expect(root.textContent).toContain('one of your dealbreakers');
    expect(root.textContent).not.toContain('Backend Engineer');
    await act(() => { tab('Below threshold')?.click(); });
    expect(root.textContent).toContain('Data Analyst');
  });

  it('says when AI is not set up or reading stopped', async () => {
    replies.JOBS_GET = data({ scoring: { aiAvailable: false, shortlistAt: 70, stopped: null, pending: 3 } });
    await mount();
    expect(root.textContent).toContain('scoring 70 or more');
    expect(root.textContent).toContain("AI isn't set up");
    expect(root.textContent).not.toContain('waiting to be read');
    render(null, root);
    replies.JOBS_GET = data({ scoring: { aiAvailable: true, shortlistAt: 60, stopped: 'Daily AI budget reached.', pending: 3 } });
    await mount();
    expect(root.textContent).toContain('Daily AI budget reached.');
    expect(root.textContent).toContain('3 postings are waiting to be read');
  });

  it('asks for the API host before adding a board', async () => {
    await mount();
    await type('Careers page URL', 'https://jobs.ashbyhq.com/acme');
    expect(root.textContent).toContain('Ashby board “acme”');
    await type('Company name', 'Acme');
    await submitAdd();
    expect(request).toHaveBeenCalledWith({ origins: ['https://api.ashbyhq.com/*'] });
    expect(sent('JOB_SOURCE_ADD')).toEqual([{ type: 'JOB_SOURCE_ADD', url: 'https://jobs.ashbyhq.com/acme', label: 'Acme' }]);
    expect(root.textContent).toContain('Added Acme: 2 open jobs.');
  });

  it('adds nothing when the permission is refused, or the URL is not a board', async () => {
    request.mockResolvedValue(false);
    await mount();
    await type('Careers page URL', 'jobs.lever.co/acme');
    await submitAdd();
    expect(sent('JOB_SOURCE_ADD')).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('needs permission');
    await type('Careers page URL', 'https://www.linkedin.com/jobs');
    await submitAdd();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Paste a careers page');
  });

  it('turning a board on asks for permission; off and remove do not', async () => {
    replies.JOBS_GET = data({ sources: [{ ...source, enabled: false }] });
    await mount();
    await act(() => { button('Turn on')?.click(); });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
    expect(sent('JOB_SOURCE_SET_ENABLED')).toEqual([{ type: 'JOB_SOURCE_SET_ENABLED', id: 'lever:acme', enabled: true }]);
    await act(() => { root.querySelector<HTMLButtonElement>('button[aria-label="Remove Acme"]')?.click(); });
    await flush();
    expect(sent('JOB_SOURCE_REMOVE')).toEqual([{ type: 'JOB_SOURCE_REMOVE', id: 'lever:acme' }]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows closed postings on request, and checks all boards now', async () => {
    await mount();
    const box = root.querySelector<HTMLInputElement>('.check input');
    await act(() => {
      if (!box) return;
      box.checked = true;
      box.dispatchEvent(new Event('change'));
    });
    expect(root.textContent).toContain('Old role');
    await act(() => { button('Check all now')?.click(); });
    await flush();
    expect(sent('JOBS_RUN_NOW')).toHaveLength(1);
  });
});
