// /jobs (P3.1–P3.5): the job boards the user watches and the jobs found on
// them, shortlisted, below the threshold or filtered out, each with why. Job text comes from untrusted web
// pages and APIs and is rendered through JSX text bindings only (AGENTS §8);
// links are the stored canonical http(s) URLs.
import { useEffect, useState } from 'preact/hooks';
import type { JobsView as JobsData, ListedJob } from '../../../background/discovery/discoveryService';
import type { Job, Salary } from '../../../core/jobs/job';
import type { JobSource, LastRun } from '../../../core/jobs/source';
import { DISCOVERY_ORIGINS, SOURCE_POLICY, parseBoardUrl, type DiscoveryAts } from '../../../core/sources/policy';
import { CRITERION_LABELS } from '../../../core/scoring/rubric';
import { send } from '../api';
import { hrefFor } from '../routes';
import { errorText } from '../profile/act';
import { reviewHref } from '../review/ReviewView';

const POLL_MS = 4_000;

/** Asks for the board's API host. Call it first in a click handler: Chrome needs the user's gesture. */
function requestHost(ats: DiscoveryAts): Promise<boolean> {
  return chrome.permissions.request({ origins: [DISCOVERY_ORIGINS[ats]] });
}

const when = (t: number | null) => (t === null ? 'never' : new Date(t).toLocaleString());

function salaryText(s: Salary): string {
  const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  const range = s.min !== null && s.max !== null ? `${fmt(s.min)}–${fmt(s.max)}` : fmt(s.min ?? s.max ?? 0);
  return `${s.currency} ${range} per ${s.period}`;
}

function runText(r: LastRun | null): string {
  if (!r) return 'Not checked yet.';
  if (!r.ok) return `${when(r.at)}: ${r.error ?? 'failed'}`;
  const parts = [`${String(r.found)} open`, `${String(r.added)} new`];
  if (r.closed) parts.push(`${String(r.closed)} closed`);
  if (r.skipped) parts.push(`${String(r.skipped)} unreadable`);
  return `${when(r.at)}: ${parts.join(', ')}.`;
}

// ── Boards ────────────────────────────────────────────────────────────────

function AddBoard({ onAdded }: { onAdded: () => void }) {
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const ref = url.trim() ? parseBoardUrl(url) : null;

  const submit = (e: Event) => {
    e.preventDefault();
    setNote(null);
    if (!ref) {
      setNote({ ok: false, text: 'Paste a careers page on Greenhouse, Lever or Ashby, such as jobs.lever.co/acme.' });
      return;
    }
    // The permission request must start inside the click, before any await.
    const asked = requestHost(ref.ats);
    void (async () => {
      setBusy(true);
      try {
        if (!(await asked)) {
          setNote({ ok: false, text: `Not added: AutoJobMatch needs permission to read ${SOURCE_POLICY[ref.ats]?.label ?? ''} job boards.` });
          return;
        }
        const r = await send<{ source: JobSource; lastRun: LastRun }>({ type: 'JOB_SOURCE_ADD', url: url.trim(), label: label.trim() });
        setNote({ ok: r.lastRun.ok, text: r.lastRun.ok ? `Added ${r.source.label}: ${String(r.lastRun.found)} open jobs.` : `Added ${r.source.label}, but checking it failed: ${r.lastRun.error ?? ''}` });
        setUrl('');
        setLabel('');
        onAdded();
      } catch (err) {
        setNote({ ok: false, text: errorText(err) });
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <form class="form" onSubmit={submit}>
      <label>
        Careers page URL
        <input type="text" placeholder="https://jobs.lever.co/acme" value={url} onInput={(e) => { setUrl((e.target as HTMLInputElement).value); }} />
      </label>
      {ref && <p class="muted">{SOURCE_POLICY[ref.ats]?.label} board “{ref.board}”</p>}
      <label>
        Company name
        <input type="text" placeholder="Acme" maxLength={200} value={label} onInput={(e) => { setLabel((e.target as HTMLInputElement).value); }} />
      </label>
      {note && <p class={note.ok ? 'muted' : 'notice notice-error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
      <div>
        <button class="btn" type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add board'}</button>
      </div>
    </form>
  );
}

function BoardRow({ source, reload }: { source: JobSource; reload: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setError(null);
    const turningOn = !source.enabled;
    const asked = turningOn ? requestHost(source.ats) : Promise.resolve(true);
    void (async () => {
      try {
        if (!(await asked)) {
          setError('Permission not granted; the board stays off.');
          return;
        }
        await send({ type: 'JOB_SOURCE_SET_ENABLED', id: source.id, enabled: turningOn });
        reload();
      } catch (err) {
        setError(errorText(err));
      }
    })();
  };
  const remove = async () => {
    if (!confirm(`Remove ${source.label}? Jobs found only on this board are removed too.`)) return;
    try {
      await send({ type: 'JOB_SOURCE_REMOVE', id: source.id });
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <li class="board">
      <div>
        <strong>{source.label}</strong> <span class="muted">{SOURCE_POLICY[source.ats]?.label} · {source.board}</span>
        <p class={source.lastRun?.ok === false ? 'notice notice-error' : 'muted'}>{source.enabled ? runText(source.lastRun) : 'Off.'}</p>
        {error && <p class="notice notice-error" role="alert">{error}</p>}
      </div>
      <div class="row">
        <button class="btn btn-secondary btn-sm" type="button" aria-pressed={source.enabled} onClick={toggle}>{source.enabled ? 'Turn off' : 'Turn on'}</button>
        <button class="btn btn-secondary btn-sm" type="button" aria-label={`Remove ${source.label}`} onClick={() => void remove()}>Remove</button>
      </div>
    </li>
  );
}

function BoardsCard({ data, reload, setData }: { data: JobsData; reload: () => void; setData: (d: JobsData) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const runNow = async () => {
    setBusy(true);
    setError(null);
    try {
      setData(await send<JobsData>({ type: 'JOBS_RUN_NOW' }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const enabled = data.sources.filter((s) => s.enabled).length;
  return (
    <section class="card" aria-labelledby="boards-heading">
      <h3 id="boards-heading">Job boards</h3>
      <p class="muted">
        AutoJobMatch checks these companies' public job listings every 6 hours while Chrome is open, and once at startup if it missed a check. Only the board is contacted; nothing about you is sent.
      </p>
      {data.sources.length > 0 && (
        <ul class="boards">
          {data.sources.map((s) => (
            <BoardRow key={s.id} source={s} reload={reload} />
          ))}
        </ul>
      )}
      <div class="row">
        <button class="btn btn-secondary" type="button" disabled={busy || data.running || enabled === 0} onClick={() => void runNow()}>
          {busy || data.running ? 'Checking…' : 'Check all now'}
        </button>
        <span class="muted">
          Last check: {when(data.lastRunAt)}
          {data.lastRunAt !== null && enabled > 0 ? ` · next in about ${String(Math.ceil(data.nextRunInMinutes / 60))} h` : ''}
        </span>
      </div>
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      <h4>Add a board</h4>
      <AddBoard onAdded={reload} />
    </section>
  );
}

// ── Jobs ──────────────────────────────────────────────────────────────────

const WORKPLACE: Record<Job['workplace'], string> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site', unknown: '' };

type Tab = 'shortlisted' | 'below' | 'filtered';
const TAB_LABELS: Record<Tab, string> = { shortlisted: 'Shortlist', below: 'Below threshold', filtered: 'Filtered out' };

const pct = (n: number) => `${String(Math.round(n * 100))}%`;

function Why({ item }: { item: ListedJob }) {
  const a = item.assessment;
  if (a.state === 'filtered') {
    return (
      <ul class="job-reasons">
        {a.reasons.map((r) => (
          <li key={r.code}>{r.text}</li>
        ))}
      </ul>
    );
  }
  const s = a.score;
  return (
    <details class="job-why">
      <summary>Why {String(s.total)}</summary>
      <table class="criteria">
        <tbody>
          {s.criteria.map((c) => (
            <tr key={c.id} class={c.score === null ? 'muted' : ''}>
              <th scope="row">{CRITERION_LABELS[c.id]}</th>
              <td>{c.score === null ? 'not counted' : pct(c.score)}</td>
              <td>{c.rationale}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {s.inferredUsed.length > 0 && <p class="muted">Counted skills AutoJobMatch inferred and you haven't confirmed: {s.inferredUsed.join(', ')}.</p>}
    </details>
  );
}

function readNote(item: ListedJob): string {
  if (item.assessment.state === 'filtered') return '';
  if (item.read === 'pending') return 'Requirements not read yet';
  if (item.read === 'failed') return "Couldn't read the requirements";
  return '';
}

function JobRow({ item }: { item: ListedJob }) {
  const { job, assessment } = item;
  const meta = [job.company, job.locations.slice(0, 3).join(' / '), WORKPLACE[job.workplace], job.salary ? salaryText(job.salary) : ''].filter(Boolean);
  const note = readNote(item);
  return (
    <li class={`job${job.closedAt === null ? '' : ' job-closed'}`}>
      <span class={`job-score job-score-${assessment.state}`} aria-label={assessment.score ? `Score ${String(assessment.score.total)}` : 'Filtered out'}>
        {assessment.score ? String(assessment.score.total) : '–'}
      </span>
      <div class="job-body">
        <a href={job.url} target="_blank" rel="noopener noreferrer">{job.title}</a>
        <span class="muted">{meta.join(' · ')}</span>
        {job.closedAt === null && (
          <span>
            <a class="btn btn-sm btn-secondary" href={reviewHref(job.id)}>Review</a>
          </span>
        )}
        <span class="muted job-when">
          {job.origin === 'manual' ? 'Saved from the panel' : 'Found'} {new Date(job.firstSeenAt).toLocaleDateString()}
          {job.closedAt !== null ? ` · closed ${new Date(job.closedAt).toLocaleDateString()}` : ''}
          {note ? ` · ${note}` : ''}
        </span>
        <Why item={item} />
      </div>
    </li>
  );
}

function ScoringNotes({ data }: { data: JobsData }) {
  const s = data.scoring;
  return (
    <>
      <p class="muted">
        Jobs scoring {String(s.shortlistAt)} or more are shortlisted. Scores come from your <a href={hrefFor('preferences')}>Preferences</a> and profile; the AI only reads each posting's requirements, and never reads jobs your filters remove.
      </p>
      {!s.aiAvailable ? (
        <p class="notice" role="status">AI isn't set up, so requirements aren't read and scores leave out skills. Set a provider in AI Settings to include them.</p>
      ) : s.stopped ? (
        <p class="notice" role="status">{s.stopped}</p>
      ) : null}
      {s.aiAvailable && s.pending > 0 && (
        <p class="muted">{String(s.pending)} postings are waiting to be read; up to 30 are read at each check.</p>
      )}
    </>
  );
}

function JobsCard({ data }: { data: JobsData }) {
  const [tab, setTab] = useState<Tab>('shortlisted');
  const [showClosed, setShowClosed] = useState(false);
  const visible = data.jobs.filter((j) => showClosed || j.job.closedAt === null);
  const counts: Record<Tab, number> = { shortlisted: 0, below: 0, filtered: 0 };
  for (const j of visible) counts[j.assessment.state]++;
  const shown = visible
    .filter((j) => j.assessment.state === tab)
    .sort((a, b) => (b.assessment.score?.total ?? 0) - (a.assessment.score?.total ?? 0) || b.job.firstSeenAt - a.job.firstSeenAt);
  return (
    <section class="card" aria-labelledby="jobs-heading">
      <h3 id="jobs-heading">Jobs</h3>
      <ScoringNotes data={data} />
      <div class="row tabs" role="group" aria-label="Show">
        {(Object.keys(TAB_LABELS) as Tab[]).map((t) => (
          <button key={t} type="button" class={`btn btn-sm ${tab === t ? '' : 'btn-secondary'}`} aria-pressed={tab === t} onClick={() => { setTab(t); }}>
            {TAB_LABELS[t]} ({String(counts[t])})
          </button>
        ))}
      </div>
      <label class="check">
        <input type="checkbox" checked={showClosed} onChange={(e) => { setShowClosed((e.target as HTMLInputElement).checked); }} /> Show closed postings
      </label>
      {shown.length === 0 ? (
        <p>
          {data.jobs.length === 0
            ? data.sources.length === 0
              ? 'Add a job board to start, or save a job from the panel on any posting.'
              : 'No jobs yet.'
            : tab === 'shortlisted'
              ? 'Nothing on the shortlist yet.'
              : 'None.'}
        </p>
      ) : (
        <ul class="jobs">
          {shown.map((j) => (
            <JobRow key={j.job.id} item={j} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function JobsView() {
  const [data, setData] = useState<JobsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    send<JobsData>({ type: 'JOBS_GET' })
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(errorText(err));
      });
  };
  useEffect(load, []);
  const running = data?.running === true;
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(load, POLL_MS);
    return () => { clearTimeout(t); };
  }, [running, data]);

  if (error && !data) return <p class="notice notice-error" role="alert">{error}</p>;
  if (!data) return <p class="muted" role="status">Loading…</p>;
  return (
    <>
      <p class="lead">Jobs from the company boards you watch, and the ones you save from job pages.</p>
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      <BoardsCard data={data} reload={load} setData={setData} />
      <JobsCard data={data} />
    </>
  );
}
