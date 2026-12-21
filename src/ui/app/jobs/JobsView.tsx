// /jobs (P3.1–P3.3; scores arrive with P3.4–P3.5): the job boards the user
// watches and the jobs found on them. Job text comes from untrusted web
// pages and APIs and is rendered through JSX text bindings only (AGENTS §8);
// links are the stored canonical http(s) URLs.
import { useEffect, useState } from 'preact/hooks';
import type { JobsView as JobsData } from '../../../background/discovery/discoveryService';
import type { Job, Salary } from '../../../core/jobs/job';
import type { JobSource, LastRun } from '../../../core/jobs/source';
import { DISCOVERY_ORIGINS, SOURCE_POLICY, parseBoardUrl, type DiscoveryAts } from '../../../core/sources/policy';
import { send } from '../api';
import { errorText } from '../profile/act';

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

function JobRow({ job }: { job: Job }) {
  const meta = [job.company, job.locations.slice(0, 3).join(' / '), WORKPLACE[job.workplace], job.salary ? salaryText(job.salary) : ''].filter(Boolean);
  return (
    <li class={`job${job.closedAt === null ? '' : ' job-closed'}`}>
      <a href={job.url} target="_blank" rel="noopener noreferrer">{job.title}</a>
      <span class="muted">{meta.join(' · ')}</span>
      <span class="muted job-when">
        {job.origin === 'manual' ? 'Saved from the panel' : 'Found'} {new Date(job.firstSeenAt).toLocaleDateString()}
        {job.closedAt !== null ? ` · closed ${new Date(job.closedAt).toLocaleDateString()}` : ''}
      </span>
    </li>
  );
}

function JobsCard({ data }: { data: JobsData }) {
  const [showClosed, setShowClosed] = useState(false);
  const shown = data.jobs.filter((j) => showClosed || j.closedAt === null);
  return (
    <section class="card" aria-labelledby="jobs-heading">
      <h3 id="jobs-heading">Jobs found</h3>
      <p class="muted">Newest first. Scores and filters by your preferences are coming next (task P3.4).</p>
      <label class="check">
        <input type="checkbox" checked={showClosed} onChange={(e) => { setShowClosed((e.target as HTMLInputElement).checked); }} /> Show closed postings
      </label>
      {shown.length === 0 ? (
        <p>{data.sources.length === 0 ? 'Add a job board to start, or save a job from the panel on any posting.' : 'No jobs yet.'}</p>
      ) : (
        <ul class="jobs">
          {shown.map((j) => (
            <JobRow key={j.id} job={j} />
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
