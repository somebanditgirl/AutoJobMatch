// Editing facts, adding facts by hand, and replacing a resume with a new
// version after reviewing the diff (P2.2). A fact the user writes is their
// own statement and is saved as confirmed (user_entry). A new version is
// parsed and previewed first; nothing changes until the user applies it.
import { useState } from 'preact/hooks';
import type { ReplacePreview, ResumeView } from '../../../background/profile/profileService';
import type { Claim } from '../../../core/profile/claims';
import type { ClaimEdit } from '../../../core/profile/edits';
import type { ReplaceDiff } from '../../../core/profile/replace';
import { send } from '../api';
import { errorText, type Act } from './act';
import { readResumeFile } from './fileText';

const list = (s: string) => s.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 100);

type Fields = Record<string, string>;

/** The editable fields of a fact, as strings for the form. */
function fieldsOf(c: Claim): Fields {
  const d = c.data;
  switch (d.kind) {
    case 'role':
      return { title: d.title, company: d.company, dates: d.dates.raw, location: d.location };
    case 'achievement':
      return { text: d.text };
    case 'education':
      return { degree: d.degree, school: d.school, dates: d.dates.raw, details: d.details };
    case 'credential':
    case 'skill':
      return { name: d.name };
    case 'project':
      return { name: d.name, description: d.description, technologies: d.technologies.join(', ') };
  }
}

function toEdit(c: Claim, f: Fields): ClaimEdit {
  const v = (k: string) => (f[k] ?? '').trim();
  switch (c.data.kind) {
    case 'role':
      return { kind: 'role', title: v('title'), company: v('company'), dates: v('dates'), location: v('location') };
    case 'achievement':
      return { kind: 'achievement', text: v('text') };
    case 'education':
      return { kind: 'education', degree: v('degree'), school: v('school'), dates: v('dates'), details: v('details') };
    case 'credential':
    case 'skill':
      return { kind: c.data.kind, name: v('name') };
    case 'project':
      return { kind: 'project', name: v('name'), description: v('description'), technologies: list(v('technologies')) };
  }
}

const LABELS: Record<string, string> = {
  title: 'Title',
  company: 'Employer',
  dates: 'Dates (as you write them, e.g. Jan 2020 – Present)',
  location: 'Location',
  text: 'Achievement',
  degree: 'Degree',
  school: 'School',
  details: 'Details',
  name: 'Name',
  description: 'Description',
  technologies: 'Technologies (comma-separated)',
};
const MULTILINE = new Set(['text', 'details', 'description']);

export function EditFactForm({ claim, act, onClose }: { claim: Claim; act: Act; onClose: () => void }) {
  const [fields, setFields] = useState<Fields>(() => fieldsOf(claim));
  const save = (e: Event) => {
    e.preventDefault();
    void act(() => send({ type: 'PROFILE_EDIT_CLAIM', id: claim.id, edit: toEdit(claim, fields) }), onClose);
  };
  return (
    <form class="form fact-edit" onSubmit={save} aria-label="Edit fact">
      {Object.keys(fields).map((k) => {
        const onInput = (e: Event) => {
          setFields({ ...fields, [k]: (e.target as HTMLInputElement | HTMLTextAreaElement).value });
        };
        return (
          <label key={k}>
            {LABELS[k] ?? k}
            {MULTILINE.has(k) ? (
              <textarea rows={3} maxLength={4_000} value={fields[k]} onInput={onInput} />
            ) : (
              <input type="text" maxLength={300} value={fields[k]} onInput={onInput} />
            )}
          </label>
        );
      })}
      <p class="muted">Saving marks this fact as confirmed, in your words.</p>
      <div class="row">
        <button class="btn" type="submit">Save</button>
        <button class="btn btn-secondary" type="button" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

export function AddFactForm({ kind, act }: { kind: 'skill' | 'credential'; act: Act }) {
  const [name, setName] = useState('');
  const noun = kind === 'skill' ? 'skill' : 'certification';
  const add = (e: Event) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    void act(() => send({ type: 'PROFILE_ADD_CLAIM', add: { kind, name: trimmed } }), () => {
      setName('');
    });
  };
  return (
    <form class="row add-fact" onSubmit={add} aria-label={`Add a ${noun}`}>
      <input type="text" maxLength={300} placeholder={`Add a ${noun} you have`} value={name} onInput={(e) => { setName((e.target as HTMLInputElement).value); }} />
      <button class="btn btn-secondary btn-sm" type="submit" disabled={!name.trim()}>Add</button>
    </form>
  );
}

// ── Replace with a new version ────────────────────────────────────────────

function DiffList({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div class="diff-list">
      <h5>{title}</h5>
      <ul>
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

export function DiffSummary({ diff }: { diff: ReplaceDiff }) {
  const nothing = !diff.added.length && !diff.removed.length && !diff.changed.length;
  return (
    <div class="diff">
      <p>
        {String(diff.added.length)} new · {String(diff.changed.length)} changed · {String(diff.removed.length)} removed · {String(diff.unchanged)} unchanged
        {diff.conflicts ? ` · ${String(diff.conflicts)} to settle` : ''}
      </p>
      {nothing && <p class="muted">This version has the same facts as the current one.</p>}
      <DiffList title="New (to review)" items={diff.added.map((d) => d.label)} />
      <DiffList title="Changed (to review)" items={diff.changed.map((c) => `${c.before} → ${c.after}`)} />
      <DiffList
        title="Removed"
        items={diff.removed.map((d) => (d.kept ? `${d.label} (stays in your profile)` : d.label))}
      />
      {diff.conflicts > 0 && <p class="muted">Facts you confirmed that this version contradicts become conflicts for you to settle; nothing you confirmed is overwritten.</p>}
    </div>
  );
}

export function ReplaceFlow({ resume, act, onClose }: { resume: ResumeView; act: Act; onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReplacePreview | null>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setBusy('Reading the file…');
      const read = await readResumeFile(file);
      setBusy('Comparing with the current version…');
      setPreview(
        await send<ReplacePreview>({
          type: 'PROFILE_PREVIEW_REPLACE',
          id: resume.id,
          fileName: file.name.slice(0, 500),
          fileType: read.fileType,
          text: read.text,
          docxBase64: read.docxBase64,
        }),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };
  const cancel = () => {
    if (preview) void send({ type: 'PROFILE_CANCEL_REPLACE', token: preview.token }).catch(() => undefined);
    onClose();
  };
  const apply = () => {
    if (!preview) return;
    void act(() => send({ type: 'PROFILE_APPLY_REPLACE', token: preview.token }), onClose);
  };

  return (
    <div class="replace" role="group" aria-label={`New version of ${resume.label}`}>
      {!preview && (
        <label class="form">
          New version of “{resume.label}” (PDF, DOCX or TXT)
          <input type="file" accept=".pdf,.docx,.txt" disabled={busy !== null} onChange={(e) => void choose((e.target as HTMLInputElement).files?.[0])} />
        </label>
      )}
      <p role="status" class="muted">{busy ?? ''}</p>
      {error && (
        <p role="alert" class="notice notice-error">
          {error}
        </p>
      )}
      {preview && <DiffSummary diff={preview.diff} />}
      <div class="row">
        {preview && (
          <button class="btn" type="button" onClick={apply}>
            Apply new version
          </button>
        )}
        <button class="btn btn-secondary" type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
