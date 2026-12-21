// /profile (P2.2): resumes, the facts drawn from them, and conflicts between
// them. Facts start `proposed`; only the user's click here confirms one
// (Hard Rule 2). Everything from storage, resumes or the web is rendered
// through JSX text bindings only (AGENTS §8).
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AddResumeResult, ProfileView as ProfileData, ResumeView } from '../../../background/profile/profileService';
import { claimLabel, type Claim, type ClaimConflict, type ClaimKind, type ClaimStatus } from '../../../core/profile/claims';
import { send } from '../api';
import { legacyHref } from '../routes';
import { errorText, type Act } from './act';
import { readResumeFile } from './fileText';
import { AddFactForm, EditFactForm, ReplaceFlow } from './ProfileEdits';

type Load = { state: 'loading' } | { state: 'error'; error: string } | { state: 'ready'; data: ProfileData };


export function parseTracks(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of input.split(',')) {
    const t = part.trim().slice(0, 100);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.slice(0, 20);
}

// ── Upload ────────────────────────────────────────────────────────────────

function UploadCard({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState('');
  const [tracks, setTracks] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!file) return;
    setResult(null);
    try {
      setBusy('Reading the file…');
      const read = await readResumeFile(file);
      setBusy('Finding the facts in your resume…');
      const r = await send<AddResumeResult>({
        type: 'PROFILE_ADD_RESUME',
        label: label.trim() || file.name.replace(/\.[^.]+$/, ''),
        roleTracks: parseTracks(tracks),
        fileName: file.name.slice(0, 500),
        fileType: read.fileType,
        text: read.text,
        docxBase64: read.docxBase64,
      });
      const parts = [`${String(r.added)} new facts to review`];
      if (r.matched) parts.push(`${String(r.matched)} already in your profile`);
      if (r.conflicts) parts.push(`${String(r.conflicts)} conflicts with other resumes`);
      setResult({ ok: true, text: `Added. ${parts.join(', ')}.` });
      setFile(null);
      setLabel('');
      setTracks('');
      (e.target as HTMLFormElement).reset();
      onDone();
    } catch (err) {
      setResult({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section class="card" aria-labelledby="upload-heading">
      <h3 id="upload-heading">Add a resume</h3>
      <p class="muted">PDF, DOCX or TXT. Add as many as you like: facts they share are merged, and disagreements are flagged for you.</p>
      <form class="form" onSubmit={(e) => void submit(e)}>
        <label>
          File
          <input
            type="file"
            accept=".pdf,.docx,.txt"
            required
            disabled={busy !== null}
            onChange={(e) => {
              setFile((e.target as HTMLInputElement).files?.[0] ?? null);
            }}
          />
        </label>
        <label>
          Label <span class="muted">(optional)</span>
          <input type="text" maxLength={200} placeholder="e.g. Backend" value={label} disabled={busy !== null} onInput={(e) => { setLabel((e.target as HTMLInputElement).value); }} />
        </label>
        <label>
          Role tracks <span class="muted">(comma-separated, optional)</span>
          <input type="text" placeholder="e.g. Backend, Data Eng" value={tracks} disabled={busy !== null} onInput={(e) => { setTracks((e.target as HTMLInputElement).value); }} />
        </label>
        <div>
          <button class="btn" type="submit" disabled={!file || busy !== null}>
            Add resume
          </button>
        </div>
      </form>
      <p role="status" class="muted">{busy ?? ''}</p>
      {result && (
        <p role={result.ok ? 'status' : 'alert'} class={result.ok ? 'notice' : 'notice notice-error'}>
          {result.text}
        </p>
      )}
    </section>
  );
}

// ── Resumes ───────────────────────────────────────────────────────────────

function ResumeCard({ resume, factCount, act }: { resume: ResumeView; factCount: number; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [label, setLabel] = useState(resume.label);
  const [tracks, setTracks] = useState(resume.roleTracks.join(', '));

  const save = (e: Event) => {
    e.preventDefault();
    void act(
      () => send({ type: 'PROFILE_UPDATE_RESUME', id: resume.id, label: label.trim() || resume.label, roleTracks: parseTracks(tracks) }),
      () => {
        setEditing(false);
      },
    );
  };
  const remove = () => {
    if (!confirm(`Remove "${resume.label}"? Facts only this resume supplied, and that you haven't confirmed or rejected, are removed too. Facts you confirmed stay.`)) return;
    void act(() => send({ type: 'PROFILE_REMOVE_RESUME', id: resume.id }));
  };

  return (
    <li class="resume">
      {editing ? (
        <form class="form" onSubmit={save} aria-label={`Edit ${resume.label}`}>
          <label>
            Label
            <input type="text" maxLength={200} required value={label} onInput={(e) => { setLabel((e.target as HTMLInputElement).value); }} />
          </label>
          <label>
            Role tracks
            <input type="text" value={tracks} onInput={(e) => { setTracks((e.target as HTMLInputElement).value); }} />
          </label>
          <div class="row">
            <button class="btn" type="submit">Save</button>
            <button class="btn btn-secondary" type="button" onClick={() => { setEditing(false); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <div class="resume-head">
            <strong>{resume.label}</strong>
            {resume.isDefault && <span class="tag">Default</span>}
            {resume.roleTracks.map((t) => (
              <span key={t} class="tag tag-quiet">{t}</span>
            ))}
          </div>
          <p class="muted">
            {resume.fileName} · {resume.fileType.toUpperCase()} · {String(factCount)} facts
            {resume.fileType === 'docx' && !resume.hasDocx ? ' · no DOCX template' : ''}
          </p>
          <div class="row">
            <button class="btn btn-secondary btn-sm" type="button" onClick={() => { setEditing(true); }}>Edit</button>
            {!replacing && (
              <button class="btn btn-secondary btn-sm" type="button" onClick={() => { setReplacing(true); }}>Upload new version</button>
            )}
            {!resume.isDefault && (
              <button class="btn btn-secondary btn-sm" type="button" onClick={() => void act(() => send({ type: 'PROFILE_UPDATE_RESUME', id: resume.id, isDefault: true }))}>
                Make default
              </button>
            )}
            <button class="btn btn-danger btn-sm" type="button" onClick={remove}>Remove</button>
          </div>
          {replacing && <ReplaceFlow resume={resume} act={act} onClose={() => { setReplacing(false); }} />}
        </>
      )}
    </li>
  );
}

// ── Conflicts ─────────────────────────────────────────────────────────────

function ConflictCard({ conflict, claims, sources, act }: { conflict: ClaimConflict; claims: Map<string, Claim>; sources: (c: Claim) => string; act: Act }) {
  const [a, b] = conflict.claimIds.map((id) => claims.get(id));
  if (!a || !b) return null;
  const what = conflict.field === 'dates' ? 'dates' : 'job title';
  const settle = (keep: 'first' | 'second' | 'both') => void act(() => send({ type: 'PROFILE_SETTLE_CONFLICT', id: conflict.id, keep }));
  return (
    <li class="conflict">
      <p>Your resumes disagree on the {what}:</p>
      <ul class="plain">
        <li>
          <strong>{claimLabel(a.data)}</strong> <span class="muted">({sources(a)})</span>
        </li>
        <li>
          <strong>{claimLabel(b.data)}</strong> <span class="muted">({sources(b)})</span>
        </li>
      </ul>
      <div class="row">
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => { settle('first'); }}>The first is right</button>
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => { settle('second'); }}>The second is right</button>
        <button class="btn btn-secondary btn-sm" type="button" onClick={() => { settle('both'); }}>Both: separate stints</button>
      </div>
    </li>
  );
}

// ── Facts ─────────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<ClaimStatus, string> = { proposed: 'To review', inferred: 'Suggested', confirmed: 'Confirmed', rejected: 'Rejected' };

const SECTIONS: { kind: Exclude<ClaimKind, 'achievement'>; title: string }[] = [
  { kind: 'role', title: 'Experience' },
  { kind: 'education', title: 'Education' },
  { kind: 'credential', title: 'Certifications' },
  { kind: 'skill', title: 'Skills' },
  { kind: 'project', title: 'Projects' },
];

type Filter = 'proposed' | 'inferred' | 'confirmed' | 'rejected' | 'all';

/** Why an inferred skill was suggested: its rationale and the facts it rests on. */
function InferenceWhy({ claim, labelOf }: { claim: Claim; labelOf: (id: string) => string | null }) {
  const inf = claim.inference;
  if (!inf) return null;
  const evidence = inf.evidenceClaimIds.map(labelOf).filter((l): l is string => l !== null);
  return (
    <details class="fact-why">
      <summary>Why? ({String(Math.round(inf.confidence * 100))}% sure)</summary>
      {inf.rationale && <p>{inf.rationale}</p>}
      <p>Based on: {evidence.length ? evidence.join('; ') : 'facts no longer in your profile'}</p>
    </details>
  );
}

function FactRow({ claim, sources, act, labelOf }: { claim: Claim; sources: string; act: Act; labelOf: (id: string) => string | null }) {
  const [editing, setEditing] = useState(false);
  const setStatus = (status: 'proposed' | 'confirmed' | 'rejected') => void act(() => send({ type: 'PROFILE_SET_CLAIM_STATUS', id: claim.id, status }));
  const label = claimLabel(claim.data);
  if (editing) return <EditFactForm claim={claim} act={act} onClose={() => { setEditing(false); }} />;
  return (
    <div class={`fact fact-${claim.status}`}>
      <div class="fact-text">
        <span>{label}</span>
        <span class="muted fact-source">
          {sources}
          {claim.source === 'user_entry' && claim.sourceResumeIds.length > 0 ? ' · edited by you' : ''}
        </span>
        {claim.status === 'inferred' && <InferenceWhy claim={claim} labelOf={labelOf} />}
      </div>
      <span class={`status status-${claim.status}`}>{STATUS_LABEL[claim.status]}</span>
      <div class="row">
        {claim.status !== 'confirmed' && (
          <button class="btn btn-sm" type="button" aria-label={`Confirm: ${label}`} onClick={() => { setStatus('confirmed'); }}>Confirm</button>
        )}
        {claim.status !== 'rejected' && (
          <button class="btn btn-secondary btn-sm" type="button" aria-label={`Reject: ${label}`} onClick={() => { setStatus('rejected'); }}>Reject</button>
        )}
        {claim.status !== 'proposed' && claim.status !== 'inferred' && (
          <button class="btn btn-secondary btn-sm" type="button" aria-label={`Undo: ${label}`} onClick={() => { setStatus('proposed'); }}>Undo</button>
        )}
        <button class="btn btn-secondary btn-sm" type="button" aria-label={`Edit: ${label}`} onClick={() => { setEditing(true); }}>Edit</button>
      </div>
    </div>
  );
}

function FactsSection({ data, sources, act }: { data: ProfileData; sources: (c: Claim) => string; act: Act }) {
  const proposedCount = data.claims.filter((c) => c.status === 'proposed').length;
  const [filter, setFilter] = useState<Filter>(proposedCount > 0 ? 'proposed' : 'all');
  const shown = (c: Claim) => filter === 'all' || c.status === filter;
  const achievementsOf = useMemo(() => {
    const m = new Map<string, Claim[]>();
    for (const c of data.claims) {
      if (c.data.kind !== 'achievement') continue;
      const list = m.get(c.data.roleId) ?? [];
      list.push(c);
      m.set(c.data.roleId, list);
    }
    return m;
  }, [data.claims]);

  const counts: Record<Filter, number> = {
    proposed: proposedCount,
    confirmed: data.claims.filter((c) => c.status === 'confirmed').length,
    inferred: data.claims.filter((c) => c.status === 'inferred').length,
    rejected: data.claims.filter((c) => c.status === 'rejected').length,
    all: data.claims.length,
  };
  const labelOf = useMemo(() => {
    const m = new Map(data.claims.map((c) => [c.id, claimLabel(c.data)]));
    return (id: string) => m.get(id) ?? null;
  }, [data.claims]);

  return (
    <section class="card" aria-labelledby="facts-heading">
      <h3 id="facts-heading">Facts</h3>
      <p class="muted">
        Only confirmed facts ever go into an application without you seeing it. Confirm what's true, reject what isn't.
      </p>
      <div class="filters" role="group" aria-label="Show">
        {(['proposed', 'inferred', 'confirmed', 'rejected', 'all'] as const).filter((f) => f !== 'inferred' || counts.inferred > 0).map((f) => (
          <button key={f} type="button" class="chip" aria-pressed={filter === f} onClick={() => { setFilter(f); }}>
            {f === 'all' ? 'All' : STATUS_LABEL[f]} ({String(counts[f])})
          </button>
        ))}
      </div>
      {SECTIONS.map(({ kind, title }) => {
        const items = data.claims.filter((c) => c.data.kind === kind);
        // A role shows when it, or any achievement under it, matches the filter.
        const visible = items.filter((c) => shown(c) || (kind === 'role' && (achievementsOf.get(c.id) ?? []).some(shown)));
        if (!visible.length) return null;
        const toConfirm = visible.flatMap((c) => [c, ...(kind === 'role' ? achievementsOf.get(c.id) ?? [] : [])]).filter((c) => c.status === 'proposed');
        const confirmAll = () => {
          if (!confirm(`Confirm all ${String(toConfirm.length)} facts to review in ${title}? Only do this if every one of them is true.`)) return;
          void act(async () => {
            for (const c of toConfirm) await send({ type: 'PROFILE_SET_CLAIM_STATUS', id: c.id, status: 'confirmed' });
          });
        };
        return (
          <div key={kind} class="fact-group">
            <div class="fact-group-head">
              <h4>{title}</h4>
              {toConfirm.length > 1 && (
                <button class="btn btn-secondary btn-sm" type="button" onClick={confirmAll}>Confirm all {String(toConfirm.length)}</button>
              )}
            </div>
            {visible.map((c) => (
              <div key={c.id}>
                <FactRow claim={c} sources={sources(c)} act={act} labelOf={labelOf} />
                {kind === 'role' && (
                  <div class="achievements">
                    {(achievementsOf.get(c.id) ?? []).filter(shown).map((a) => (
                      <FactRow key={a.id} claim={a} sources={sources(a)} act={act} labelOf={labelOf} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
      {counts[filter] === 0 && <p class="muted">Nothing here.</p>}
      <div class="fact-group">
        <h4>Add a fact</h4>
        <AddFactForm kind="skill" act={act} />
        <AddFactForm kind="credential" act={act} />
      </div>
    </section>
  );
}

// ── View ──────────────────────────────────────────────────────────────────


/** `only` shows one part, for the onboarding wizard; omitted, the whole view. */
export function ProfileView({ only, onChange }: { only?: 'resumes' | 'facts'; onChange?: (data: ProfileData) => void } = {}) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [actionError, setActionError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const data = await send<ProfileData>({ type: 'PROFILE_GET' });
      setLoad({ state: 'ready', data });
      onChange?.(data);
    } catch (err) {
      setLoad({ state: 'error', error: errorText(err) });
    }
  };
  useEffect(() => {
    void reload();
  }, []);

  const act: Act = async (fn, after) => {
    setActionError(null);
    try {
      await fn();
      after?.();
    } catch (err) {
      setActionError(errorText(err));
    }
    await reload();
  };

  if (load.state === 'loading') return <p class="muted" role="status">Loading your profile…</p>;
  if (load.state === 'error') {
    return (
      <p class="notice notice-error" role="alert">
        Could not load your profile: {load.error}
      </p>
    );
  }

  const { data } = load;
  const claims = new Map(data.claims.map((c) => [c.id, c]));
  const labels = new Map(data.resumes.map((r) => [r.id, r.label]));
  const sources = (c: Claim) => {
    const names = c.sourceResumeIds.map((id) => labels.get(id)).filter((n): n is string => Boolean(n));
    if (names.length) return `from ${names.join(', ')}`;
    switch (c.source) {
      case 'resume_parse':
        return 'from a removed resume';
      case 'inference':
        return 'suggested by AI from your confirmed facts';
      case 'interview':
        return 'from your answer in Profile coach';
      case 'review_approval':
        return 'approved in Review';
      case 'user_entry':
        return 'added by you';
    }
  };
  const factCount = (id: string) => data.claims.filter((c) => c.sourceResumeIds.includes(id)).length;

  return (
    <>
      {!only && <p class="lead">Your resumes and the facts drawn from them. Confirmed facts are what tailored resumes and answers are built from.</p>}
      {actionError && (
        <p class="notice notice-error" role="alert">
          {actionError}
        </p>
      )}

      {only !== 'resumes' && data.conflicts.length > 0 && (
        <section class="card card-warn" aria-labelledby="conflicts-heading">
          <h3 id="conflicts-heading">Settle {String(data.conflicts.length)} {data.conflicts.length === 1 ? 'conflict' : 'conflicts'}</h3>
          <ul class="plain">
            {data.conflicts.map((f) => (
              <ConflictCard key={f.id} conflict={f} claims={claims} sources={sources} act={act} />
            ))}
          </ul>
        </section>
      )}

      {only !== 'facts' && (
      <section class="card" aria-labelledby="resumes-heading">
        <h3 id="resumes-heading">Resumes</h3>
        {data.resumes.length === 0 ? (
          <p class="muted">No resumes yet. Add one below.</p>
        ) : (
          <ul class="plain">
            {data.resumes.map((r) => (
              <ResumeCard key={r.id} resume={r} factCount={factCount(r.id)} act={act} />
            ))}
          </ul>
        )}
      </section>

      )}

      {only !== 'facts' && <UploadCard onDone={() => void reload()} />}

      {only !== 'resumes' && <FactsSection data={data} sources={sources} act={act} />}

      {!only && (
      <p class="muted">
        Contact details, the Q&A bank and AI settings are still on the <a href={legacyHref('profile')}>classic profile page</a>.
      </p>
      )}
    </>
  );
}
