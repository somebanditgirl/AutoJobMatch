// /review (P5.5): the tailored resume and cover letter for a job, each line
// with the confirmed facts it rests on; inferred skills to tick; files to
// download (each passed the ATS check); Open and fill; Mark applied.
//
// Everything shown is profile data or model text that passed the verifier;
// it's rendered through JSX text bindings only (AGENTS §8). Job links are
// the stored http(s) URLs.
import { useEffect, useState } from 'preact/hooks';
import type { ClaimView, ReviewRow, ReviewView as ReviewData } from '../../../background/tailor/reviewService';
import type { OpenResult } from '../../../background/injection/openAndFill';
import type { Line } from '../../../core/tailor/resume';
import { send } from '../api';
import { hrefFor } from '../routes';
import { errorText } from '../profile/act';

type StepReply<T> = ({ ok: true } & T) | { ok: false; error: string; problems?: string[] };

/** The `job` parameter of the current hash (#/review?job=…). */
function jobParam(): string | null {
  const query = location.hash.split('?')[1] ?? '';
  return new URLSearchParams(query).get('job');
}

export const reviewHref = (jobId: string): string => `${hrefFor('review')}?job=${encodeURIComponent(jobId)}`;

const STATUS_TEXT: Record<ClaimView['status'], string> = { confirmed: 'confirmed', inferred: 'inferred', proposed: 'not confirmed', rejected: 'removed' };

function Sources({ ids, claims }: { ids: readonly string[]; claims: ReviewData['claims'] }) {
  if (ids.length === 0) return null;
  return (
    <details class="sources">
      <summary>Sources ({String(ids.length)})</summary>
      <ul>
        {ids.map((id) => {
          const c = claims[id];
          return (
            <li key={id}>
              {c ? c.text : id} {c && c.status !== 'confirmed' ? <span class="tag">{STATUS_TEXT[c.status]}</span> : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function LineItem({ line, claims, note }: { line: Line; claims: ReviewData['claims']; note?: string }) {
  return (
    <li>
      <span>{line.text}</span> {note ? <span class="tag">{note}</span> : null}
      <Sources ids={line.sourceClaimIds} claims={claims} />
    </li>
  );
}

/** Saves a base64 file the worker built, as a download. */
function download(file: { bytesBase64: string; mime: string; filename: string }): void {
  const bin = atob(file.bytesBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename;
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); }, 10_000);
}

function Downloads({ jobId, kind }: { jobId: string; kind: 'resume' | 'cover_letter' }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ error: string; problems: string[] } | null>(null);
  const get = (format: 'docx' | 'pdf') => {
    setBusy(true);
    setProblem(null);
    const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    send<StepReply<{ file: { bytesBase64: string; mime: string; filename: string } }>>({ type: 'TAILOR_BUILD_FILE', jobId, kind, format, today })
      .then((r) => {
        if (r.ok) download(r.file);
        else setProblem({ error: r.error, problems: r.problems ?? [] });
      })
      .catch((err: unknown) => { setProblem({ error: errorText(err), problems: [] }); })
      .finally(() => { setBusy(false); });
  };
  return (
    <div>
      <div class="row">
        <button type="button" class="btn btn-sm" disabled={busy} onClick={() => { get('docx'); }}>Download DOCX</button>
        <button type="button" class="btn btn-sm btn-secondary" disabled={busy} onClick={() => { get('pdf'); }}>Download PDF</button>
      </div>
      <p class="muted">Each file is read back before you get it, the way an applicant-tracking system would; a file whose text doesn't come through intact isn't offered.</p>
      {problem && (
        <div class="notice notice-error" role="alert">
          {problem.error}
          {problem.problems.length > 0 && (
            <ul>
              {problem.problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Origin({ origin, createdAt, version, report }: { origin: { model: string | null; promptVersion: number }; createdAt: number; version: number; report: { dropped: { text: string; reasons: string[] }[]; regenerated: boolean } }) {
  return (
    <>
      <p class="muted">
        Version {String(version)}, {new Date(createdAt).toLocaleString()} · {origin.model ? `written by ${origin.model}, checked against your confirmed facts` : 'your own confirmed wording (AI not set up)'}
        {report.regenerated ? ' · some lines were rewritten after failing the fact check' : ''}
      </p>
      {report.dropped.length > 0 && (
        <details class="sources">
          <summary>{String(report.dropped.length)} lines left out because they failed the fact check</summary>
          <ul>
            {report.dropped.map((d, i) => (
              <li key={String(i)}>
                “{d.text}” — {d.reasons.join('; ')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function SkillTicks({ data, onChange }: { data: ReviewData; onChange: (ids: string[]) => void }) {
  const resume = data.resume;
  if (!resume) return null;
  const ticked = new Set(data.application.approvedSkillIds);
  const confirmed = resume.resume.skills.filter((s) => s.status === 'confirmed');
  const inferred = resume.resume.skills.filter((s) => s.status === 'inferred');
  const applied = data.application.status === 'applied';
  return (
    <>
      <h4>Skills</h4>
      <p>{confirmed.map((s) => s.name).join(', ') || 'None confirmed yet.'}</p>
      {inferred.length > 0 && (
        <fieldset class="ticks">
          <legend>Skills you probably have but haven't confirmed</legend>
          <p class="muted">Ticked skills go into the skills section of the files. When you mark this job applied, the ones you ticked become confirmed on your Profile. Unticked ones are left out.</p>
          {inferred.map((s) => (
            <label key={s.claimId} class="check">
              <input
                type="checkbox"
                checked={ticked.has(s.claimId)}
                disabled={applied}
                onChange={(e) => {
                  const next = new Set(ticked);
                  if ((e.target as HTMLInputElement).checked) next.add(s.claimId);
                  else next.delete(s.claimId);
                  onChange([...next]);
                }}
              />{' '}
              {s.name} <span class="muted">({s.tier ?? 'inferred'}{s.confidence !== null ? `, ${String(Math.round(s.confidence * 100))}% sure` : ''})</span>
              <Sources ids={[s.claimId]} claims={data.claims} />
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

function ResumeCard({ data, busy, onTailor, onSkills }: { data: ReviewData; busy: boolean; onTailor: () => void; onSkills: (ids: string[]) => void }) {
  const a = data.resume;
  return (
    <section class="card" aria-labelledby="resume-heading">
      <h3 id="resume-heading">Resume</h3>
      <div class="row">
        <button type="button" class={`btn btn-sm${a ? ' btn-secondary' : ''}`} disabled={busy} onClick={onTailor}>
          {a ? 'Tailor again' : 'Tailor resume'}
        </button>
      </div>
      {!a ? (
        <p>Not tailored yet. The resume is built only from facts you confirmed on your <a href={hrefFor('profile')}>Profile</a>.</p>
      ) : (
        <>
          <Origin origin={a.origin} createdAt={a.createdAt} version={a.version} report={a.report} />
          {a.resume.summary && (
            <>
              <h4>Summary</h4>
              <ul class="lines">
                <LineItem line={a.resume.summary} claims={data.claims} />
              </ul>
            </>
          )}
          <h4>Experience</h4>
          {a.resume.roles.map((r) => (
            <div key={r.claimId} class="role">
              <strong>{[r.title, r.company].filter(Boolean).join(', ')}</strong> <span class="muted">{[r.location, r.dates].filter(Boolean).join(' | ')}</span>
              <ul class="lines">
                {r.bullets.map((b, i) => (
                  <LineItem key={String(i)} line={b} claims={data.claims} note={r.fallback ? 'your original wording' : undefined} />
                ))}
              </ul>
            </div>
          ))}
          <SkillTicks data={data} onChange={onSkills} />
          <Downloads jobId={data.job.id} kind="resume" />
        </>
      )}
    </section>
  );
}

function LetterCard({ data, busy, onWrite }: { data: ReviewData; busy: boolean; onWrite: () => void }) {
  const a = data.letter;
  return (
    <section class="card" aria-labelledby="letter-heading">
      <h3 id="letter-heading">Cover letter</h3>
      <div class="row">
        <button type="button" class="btn btn-sm btn-secondary" disabled={busy || !data.resume} onClick={onWrite}>
          {a ? 'Write again' : 'Write cover letter'}
        </button>
      </div>
      {!data.resume && <p class="muted">Tailor the resume first: the letter uses its contact details.</p>}
      {a && (
        <>
          <Origin origin={a.origin} createdAt={a.createdAt} version={a.version} report={a.report} />
          <p>{a.letter.salutation}</p>
          <ul class="lines">
            {a.letter.paragraphs.map((p, i) => (
              <LineItem key={String(i)} line={p} claims={data.claims} />
            ))}
          </ul>
          <p>{a.letter.signOff}</p>
          <Downloads jobId={data.job.id} kind="cover_letter" />
        </>
      )}
    </section>
  );
}

const OPEN_TEXT: Record<Exclude<OpenResult, { started: true }>['reason'], string> = {
  assist_only: 'Opened. On this site AutoJobMatch only fills when you ask: click the AutoJobMatch icon, then AutoFill.',
  no_access: 'Opened. Click the AutoJobMatch icon on that page, then AutoFill.',
  not_loaded: 'Opened, but the page took too long to load. Click the AutoJobMatch icon there, then AutoFill.',
};

function ApplyCard({ data, onApplied }: { data: ReviewData; onApplied: (d: ReviewData['application']) => void }) {
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const app = data.application;
  const open = () => {
    setNote(null);
    send<StepReply<{ open: OpenResult }>>({ type: 'REVIEW_OPEN_AND_FILL', jobId: data.job.id })
      .then((r) => {
        if (!r.ok) setNote({ ok: false, text: r.error });
        else setNote({ ok: true, text: r.open.started ? 'Opened and started AutoFill. Check the values in the panel, apply them, attach the files you downloaded, and submit when you are ready.' : OPEN_TEXT[r.open.reason] });
      })
      .catch((err: unknown) => { setNote({ ok: false, text: errorText(err) }); });
  };
  const markApplied = () => {
    setBusy(true);
    send<StepReply<{ application: ReviewData['application'] }>>({ type: 'REVIEW_MARK_APPLIED', jobId: data.job.id })
      .then((r) => {
        if (r.ok) onApplied(r.application);
        else setNote({ ok: false, text: r.error });
      })
      .catch((err: unknown) => { setNote({ ok: false, text: errorText(err) }); })
      .finally(() => { setBusy(false); });
  };
  return (
    <section class="card" aria-labelledby="apply-heading">
      <h3 id="apply-heading">Apply</h3>
      <div class="row">
        <button type="button" class="btn btn-sm" onClick={open}>Open and fill</button>
        <button type="button" class="btn btn-sm btn-secondary" disabled={busy || app.status === 'applied'} onClick={markApplied}>
          {app.status === 'applied' ? 'Applied' : 'Mark applied'}
        </button>
      </div>
      <p class="muted">
        You review every value and submit the application yourself. Screening answers are checked in the panel's review list when it fills the form. Mark applied (here or in the panel) records the resume and letter versions; from the panel it also records the values in the form.
      </p>
      {note && <p class={`notice${note.ok ? '' : ' notice-error'}`} role="status">{note.text}</p>}
      {app.status === 'applied' && app.appliedAt !== null && (
        <>
          <p>
            Applied {new Date(app.appliedAt).toLocaleString()}
            {app.artifacts.resume ? ` with resume version ${String(app.artifacts.resume.version)}` : ''}
            {app.artifacts.coverLetter ? ` and cover letter version ${String(app.artifacts.coverLetter.version)}` : ''}.
          </p>
          {app.submitted.length > 0 && (
            <details class="sources">
              <summary>What you submitted ({String(app.submitted.length)} fields)</summary>
              <dl class="submitted">
                {app.submitted.map((s, i) => (
                  <div key={String(i)}>
                    <dt>{s.label}</dt>
                    <dd>{s.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
        </>
      )}
    </section>
  );
}

function ReviewJob({ jobId }: { jobId: string }) {
  const [data, setData] = useState<ReviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => {
    send<StepReply<{ view: ReviewData }>>({ type: 'REVIEW_GET', jobId })
      .then((r) => {
        if (r.ok) {
          setData(r.view);
          setError(null);
        } else setError(r.error);
      })
      .catch((err: unknown) => { setError(errorText(err)); });
  };
  useEffect(load, [jobId]);

  const step = (label: string, message: Parameters<typeof send>[0]) => {
    setBusy(label);
    setError(null);
    send<StepReply<object>>(message)
      .then((r) => {
        if (r.ok) load();
        else setError(r.error);
      })
      .catch((err: unknown) => { setError(errorText(err)); })
      .finally(() => { setBusy(null); });
  };

  if (error && !data) return <p class="notice notice-error" role="alert">{error}</p>;
  if (!data) return <p class="muted" role="status">Loading…</p>;
  return (
    <>
      <p class="lead">
        <a href={data.job.url} target="_blank" rel="noopener noreferrer">{data.job.title}</a> <span class="muted">at {data.job.company}</span>
      </p>
      <p><a href={hrefFor('review')}>All reviews</a></p>
      {error && <p class="notice notice-error" role="alert">{error}</p>}
      {busy && <p class="muted" role="status">{busy}…</p>}
      <ResumeCard
        data={data}
        busy={busy !== null}
        onTailor={() => { step('Tailoring the resume', { type: 'TAILOR_RESUME', jobId }); }}
        onSkills={(ids) => {
          // Optimistic: show the tick at once; the worker validates and stores it.
          setData({ ...data, application: { ...data.application, approvedSkillIds: ids } });
          step('Saving', { type: 'REVIEW_SET_SKILLS', jobId, approvedSkillIds: ids });
        }}
      />
      <LetterCard data={data} busy={busy !== null} onWrite={() => { step('Writing the cover letter', { type: 'TAILOR_COVER_LETTER', jobId }); }} />
      <ApplyCard data={data} onApplied={(application) => { setData({ ...data, application }); }} />
    </>
  );
}

function ReviewList() {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    send<ReviewRow[]>({ type: 'REVIEW_LIST' })
      .then(setRows)
      .catch((err: unknown) => { setError(errorText(err)); });
  }, []);
  if (error) return <p class="notice notice-error" role="alert">{error}</p>;
  if (!rows) return <p class="muted" role="status">Loading…</p>;
  return (
    <>
      <p class="lead">Tailored resumes and cover letters, each line traced to your confirmed facts.</p>
      <section class="card">
        {rows.length === 0 ? (
          <p>
            Nothing here yet. Open <a href={hrefFor('jobs')}>Jobs</a> and click <strong>Review</strong> on a job to tailor a resume for it.
          </p>
        ) : (
          <ul class="jobs">
            {rows.map((r) => (
              <li key={r.jobId} class="job">
                <div class="job-body">
                  <a href={reviewHref(r.jobId)}>{r.title || 'Job no longer listed'}</a>
                  <span class="muted">
                    {[r.company, r.resumeVersion !== null ? `resume v${String(r.resumeVersion)}` : '', r.letterVersion !== null ? `letter v${String(r.letterVersion)}` : '', r.status === 'applied' && r.appliedAt !== null ? `applied ${new Date(r.appliedAt).toLocaleDateString()}` : 'not applied']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export function ReviewView() {
  const [job, setJob] = useState<string | null>(jobParam());
  useEffect(() => {
    const on = () => { setJob(jobParam()); };
    window.addEventListener('hashchange', on);
    return () => { window.removeEventListener('hashchange', on); };
  }, []);
  return job ? <ReviewJob key={job} jobId={job} /> : <ReviewList />;
}
