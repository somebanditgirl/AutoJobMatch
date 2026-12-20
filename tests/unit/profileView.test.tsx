import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileView as ProfileData, ResumeView } from '../../src/background/profile/profileService';
import type { Claim } from '../../src/core/profile/claims';
import { parseDateRange } from '../../src/core/profile/dates';
import { ProfileView, parseTracks } from '../../src/ui/app/profile/ProfileView';
import { fileTypeOf, readResumeFile, toBase64 } from '../../src/ui/app/profile/fileText';

// Invented people and companies only (AGENTS §9).
function resume(id: string, label: string, extra: Partial<ResumeView> = {}): ResumeView {
  return {
    id,
    label,
    roleTracks: [],
    fileName: `${id}.pdf`,
    fileType: 'pdf',
    contact: { name: 'Sam Example', email: '', phone: '', location: '', linkedin: '', website: '' },
    summary: '',
    isDefault: false,
    createdAt: 1,
    updatedAt: 1,
    parsedAt: 1,
    hasDocx: false,
    textLength: 100,
    ...extra,
  };
}

function claim(id: string, data: Claim['data'], extra: Partial<Claim> = {}): Claim {
  return { id, status: 'proposed', source: 'resume_parse', sourceResumeIds: ['A'], data, createdAt: 1, updatedAt: 1, ...extra };
}

const role = (company: string, title: string, dates: string) => ({ kind: 'role' as const, company, title, dates: parseDateRange(dates), location: '' });

const DATA: ProfileData = {
  resumes: [resume('A', 'Backend', { isDefault: true, roleTracks: ['Backend'] }), resume('B', 'Data')],
  claims: [
    claim('r1', role('Acme', 'Engineer', '2020 - 2022')),
    claim('r2', role('Acme', 'Engineer', '2019 - 2022'), { sourceResumeIds: ['B'] }),
    claim('a1', { kind: 'achievement', roleId: 'r1', text: 'Shipped search' }),
    claim('s1', { kind: 'skill', name: 'Python' }, { sourceResumeIds: ['A', 'B'] }),
    claim('s2', { kind: 'skill', name: 'Go' }, { status: 'confirmed' }),
    claim('s3', { kind: 'skill', name: '<img src=x onerror=alert(1)>' }),
  ],
  conflicts: [{ id: 'f1', field: 'dates', claimIds: ['r1', 'r2'], status: 'open', createdAt: 1, resolvedAt: null }],
};

let root: HTMLElement;
let sendMessage: ReturnType<typeof vi.fn>;
let replies: Record<string, unknown>;

beforeEach(() => {
  replies = { PROFILE_GET: DATA };
  sendMessage = vi.fn((msg: { type: string }) => {
    const data = replies[msg.type];
    if (data instanceof Error) return Promise.resolve({ success: false, error: data.message });
    return Promise.resolve({ success: true, data: data ?? null });
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage, getURL: (p: string) => `chrome-extension://test/${p}` } });
  vi.stubGlobal('confirm', vi.fn(() => true));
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
    render(<ProfileView />, root);
  });
  await flush();
}

const button = (name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name);
const sent = (type: string) => sendMessage.mock.calls.map((c) => c[0] as { type: string }).filter((m) => m.type === type);

describe('ProfileView', () => {
  it('lists resumes with default, tracks and fact counts', async () => {
    await mount();
    const resumes = [...root.querySelectorAll('.resume')];
    expect(resumes.map((r) => r.querySelector('strong')?.textContent)).toEqual(['Backend', 'Data']);
    expect(resumes[0]?.textContent).toContain('Default');
    expect(resumes[0]?.textContent).toContain('5 facts');
    // Only the non-default resume offers "Make default".
    expect(resumes[0]?.textContent).not.toContain('Make default');
    expect(resumes[1]?.textContent).toContain('Make default');
  });

  it('shows facts to review first, with their sources, as text only', async () => {
    await mount();
    expect(root.querySelector('.chip[aria-pressed="true"]')?.textContent).toBe('To review (5)');
    const text = root.querySelector('#facts-heading')?.parentElement?.textContent ?? '';
    expect(text).toContain('Shipped search');
    expect(text).toContain('from Backend, Data');
    expect(text).not.toContain('Go'); // confirmed: hidden under "To review"
    expect(root.querySelector('img')).toBeNull();
    expect(text).toContain('<img src=x onerror=alert(1)>');
  });

  it('confirm sends the status change and reloads', async () => {
    await mount();
    await act(() => {
      button('Confirm: Python')?.click();
    });
    await flush();
    expect(sent('PROFILE_SET_CLAIM_STATUS')).toEqual([{ type: 'PROFILE_SET_CLAIM_STATUS', id: 's1', status: 'confirmed' }]);
    expect(sent('PROFILE_GET').length).toBeGreaterThanOrEqual(2);
  });

  it('confirm-all asks first and does nothing if declined', async () => {
    await mount();
    vi.mocked(confirm).mockReturnValueOnce(false);
    await act(() => {
      button('Confirm all 2')?.click();
    });
    await flush();
    expect(sent('PROFILE_SET_CLAIM_STATUS')).toEqual([]);
  });

  it('confirm-all in Experience confirms the role and its achievements', async () => {
    await mount();
    const group = [...root.querySelectorAll('.fact-group')].find((g) => g.querySelector('h4')?.textContent === 'Experience');
    const all = [...(group?.querySelectorAll('button') ?? [])].find((b) => b.textContent.startsWith('Confirm all'));
    await act(() => {
      all?.click();
    });
    await flush();
    expect(sent('PROFILE_SET_CLAIM_STATUS').map((m) => (m as unknown as { id: string }).id).sort()).toEqual(['a1', 'r1', 'r2']);
  });

  it('settles a conflict', async () => {
    await mount();
    expect(root.querySelector('#conflicts-heading')?.textContent).toBe('Settle 1 conflict');
    await act(() => {
      button('Both: separate stints')?.click();
    });
    await flush();
    expect(sent('PROFILE_SETTLE_CONFLICT')).toEqual([{ type: 'PROFILE_SETTLE_CONFLICT', id: 'f1', keep: 'both' }]);
  });

  it('edits a resume label and tracks', async () => {
    await mount();
    await act(() => {
      button('Edit')?.click();
    });
    const form = root.querySelector('form[aria-label="Edit Backend"]');
    const [label, tracks] = [...(form?.querySelectorAll('input') ?? [])];
    await act(() => {
      if (label) {
        label.value = 'Platform';
        label.dispatchEvent(new Event('input'));
      }
      if (tracks) {
        tracks.value = 'Infra, infra, SRE';
        tracks.dispatchEvent(new Event('input'));
      }
    });
    await act(() => {
      form?.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await flush();
    expect(sent('PROFILE_UPDATE_RESUME')).toEqual([{ type: 'PROFILE_UPDATE_RESUME', id: 'A', label: 'Platform', roleTracks: ['Infra', 'SRE'] }]);
  });

  it('removing asks first', async () => {
    await mount();
    await act(() => {
      button('Remove')?.click();
    });
    await flush();
    expect(confirm).toHaveBeenCalled();
    expect(sent('PROFILE_REMOVE_RESUME')).toEqual([{ type: 'PROFILE_REMOVE_RESUME', id: 'A' }]);
  });

  it('shows a worker error in an alert and keeps the page', async () => {
    replies.PROFILE_SET_CLAIM_STATUS = new Error('No such claim');
    await mount();
    await act(() => {
      button('Reject: Python')?.click();
    });
    await flush();
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('No such claim');
    expect(root.querySelector('#facts-heading')).not.toBeNull();
  });

  it('shows a load error', async () => {
    replies.PROFILE_GET = new Error('boom');
    await mount();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('boom');
  });

  it('uploads a text resume and reports what was added', async () => {
    replies.PROFILE_ADD_RESUME = { resumeId: 'r9', added: 4, matched: 2, conflicts: 1 };
    await mount();
    const form = root.querySelector('#upload-heading')?.parentElement?.querySelector('form');
    const fileInput = form?.querySelector<HTMLInputElement>('input[type="file"]');
    const file = new File(['Sam Example, Engineer at Acme since 2020. Python.'], 'sam-cv.txt', { type: 'text/plain' });
    await act(() => {
      if (fileInput) {
        Object.defineProperty(fileInput, 'files', { value: [file] });
        fileInput.dispatchEvent(new Event('change'));
      }
    });
    await act(() => {
      form?.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await flush();
    expect(sent('PROFILE_ADD_RESUME')).toEqual([
      {
        type: 'PROFILE_ADD_RESUME',
        label: 'sam-cv',
        roleTracks: [],
        fileName: 'sam-cv.txt',
        fileType: 'txt',
        text: 'Sam Example, Engineer at Acme since 2020. Python.',
        docxBase64: null,
      },
    ]);
    expect(root.textContent).toContain('Added. 4 new facts to review, 2 already in your profile, 1 conflicts with other resumes.');
  });
});

describe('profile helpers', () => {
  it('parseTracks trims, dedupes case-insensitively and caps', () => {
    expect(parseTracks(' Backend , backend, Data Eng,, ')).toEqual(['Backend', 'Data Eng']);
    expect(parseTracks(Array.from({ length: 30 }, (_, i) => `t${String(i)}`).join(','))).toHaveLength(20);
  });

  it('fileTypeOf accepts only PDF, DOCX and TXT', () => {
    expect(fileTypeOf('CV.PDF')).toBe('pdf');
    expect(fileTypeOf('a.docx')).toBe('docx');
    expect(fileTypeOf('a.doc')).toBeNull();
    expect(fileTypeOf('noext')).toBeNull();
  });

  it('readResumeFile refuses other types, huge files and near-empty text', async () => {
    await expect(readResumeFile(new File(['x'], 'a.exe'))).rejects.toThrow('PDF, DOCX or TXT');
    const big = new File(['x'], 'a.txt');
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    await expect(readResumeFile(big)).rejects.toThrow('over 10 MB');
    await expect(readResumeFile(new File(['hi'], 'a.txt'))).rejects.toThrow('almost no text');
  });

  it('toBase64 round-trips bytes', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 255]);
    expect(Uint8Array.from(atob(toBase64(bytes.buffer)), (c) => c.charCodeAt(0))).toEqual(bytes);
  });
});

describe('ProfileView: edits and new versions', () => {
  async function typeInto(el: HTMLInputElement | HTMLTextAreaElement | undefined | null, value: string) {
    await act(() => {
      if (!el) return;
      el.value = value;
      el.dispatchEvent(new Event('input'));
    });
  }

  it('edits a role: sends the typed fields, and says it will be confirmed', async () => {
    await mount();
    await act(() => {
      button('Edit: Engineer at Acme (2020 - 2022)')?.click();
    });
    const form = root.querySelector<HTMLFormElement>('form[aria-label="Edit fact"]');
    expect(form?.textContent).toContain('confirmed, in your words');
    const inputs = [...(form?.querySelectorAll('input') ?? [])];
    await typeInto(inputs[2], 'Jan 2020 - Dec 2022');
    await act(() => {
      form?.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await flush();
    expect(sent('PROFILE_EDIT_CLAIM')).toEqual([
      { type: 'PROFILE_EDIT_CLAIM', id: 'r1', edit: { kind: 'role', title: 'Engineer', company: 'Acme', dates: 'Jan 2020 - Dec 2022', location: '' } },
    ]);
  });

  it('adds a skill by hand', async () => {
    await mount();
    const form = root.querySelector<HTMLFormElement>('form[aria-label="Add a skill"]');
    await typeInto(form?.querySelector('input'), '  Rust ');
    await act(() => {
      form?.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    await flush();
    expect(sent('PROFILE_ADD_CLAIM')).toEqual([{ type: 'PROFILE_ADD_CLAIM', add: { kind: 'skill', name: 'Rust' } }]);
  });

  async function startReplace() {
    replies.PROFILE_PREVIEW_REPLACE = {
      token: 'tok1',
      diff: {
        added: [{ kind: 'skill', label: 'Go' }],
        changed: [{ kind: 'role', before: 'Engineer at Acme (2020 - 2022)', after: 'Engineer at Acme (2019 - 2022)' }],
        removed: [{ kind: 'skill', label: 'Perl', status: 'confirmed', kept: true }, { kind: 'skill', label: 'Cobol', status: 'proposed', kept: false }],
        unchanged: 3,
        conflicts: 1,
      },
    };
    await mount();
    await act(() => {
      button('Upload new version')?.click();
    });
    const group = root.querySelector('[aria-label="New version of Backend"]');
    const input = group?.querySelector<HTMLInputElement>('input[type="file"]');
    await act(() => {
      if (!input) return;
      Object.defineProperty(input, 'files', { value: [new File(['Sam Example, Engineer at Acme 2019-2022. Go, Python.'], 'v2.txt')] });
      input.dispatchEvent(new Event('change'));
    });
    await flush();
    return group;
  }

  it('previews a new version as a diff, writing nothing yet', async () => {
    const group = await startReplace();
    expect(sent('PROFILE_PREVIEW_REPLACE')).toMatchObject([{ id: 'A', fileName: 'v2.txt', fileType: 'txt' }]);
    const text = group?.textContent ?? '';
    expect(text).toContain('1 new · 1 changed · 2 removed · 3 unchanged · 1 to settle');
    expect(text).toContain('Engineer at Acme (2020 - 2022) → Engineer at Acme (2019 - 2022)');
    expect(text).toContain('Perl (stays in your profile)');
    expect(text).toContain('Cobol');
    expect(text).not.toContain('Cobol (stays');
    expect(sent('PROFILE_APPLY_REPLACE')).toEqual([]);
  });

  it('applies by token', async () => {
    await startReplace();
    await act(() => {
      button('Apply new version')?.click();
    });
    await flush();
    expect(sent('PROFILE_APPLY_REPLACE')).toEqual([{ type: 'PROFILE_APPLY_REPLACE', token: 'tok1' }]);
    expect(root.querySelector('[aria-label="New version of Backend"]')).toBeNull();
  });

  it('cancel discards the preview', async () => {
    await startReplace();
    await act(() => {
      button('Cancel')?.click();
    });
    await flush();
    expect(sent('PROFILE_CANCEL_REPLACE')).toEqual([{ type: 'PROFILE_CANCEL_REPLACE', token: 'tok1' }]);
    expect(sent('PROFILE_APPLY_REPLACE')).toEqual([]);
  });
});
