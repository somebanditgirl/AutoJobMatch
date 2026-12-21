import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoachView as CoachData } from '../../src/background/profile/coachService';
import type { ProfileView as ProfileData } from '../../src/background/profile/profileService';
import { toQuestion } from '../../src/core/interview/questions';
import { defaultCoachSettings, defaultCoachState } from '../../src/core/interview/settings';
import type { Claim } from '../../src/core/profile/claims';
import { CoachView, sliderText } from '../../src/ui/app/coach/CoachView';
import { ProfileView } from '../../src/ui/app/profile/ProfileView';

let root: HTMLElement;
let sendMessage: ReturnType<typeof vi.fn>;
let replies: Record<string, unknown>;

const django: Claim = { id: 'c1', status: 'confirmed', source: 'resume_parse', sourceResumeIds: ['r1'], data: { kind: 'skill', name: 'Django' }, createdAt: 1, updatedAt: 1 };
const python: Claim = {
  id: 'c2',
  status: 'inferred',
  source: 'inference',
  sourceResumeIds: [],
  data: { kind: 'skill', name: 'Python' },
  inference: { tier: 'entailed', confidence: 0.92, evidenceClaimIds: ['c1'], rationale: '<b>Django</b> is a Python framework.', promptVersion: 1, inferredAt: 1 },
  createdAt: 1,
  updatedAt: 1,
};
const textQ = toQuestion(
  { generator: 'deepen', topic: 'achievement_detail', text: 'What changed because of the search rewrite?', answerKind: 'text', claimId: 'a1', roleId: 'r0', dedupeKey: 'k1', promptVersion: 1 },
  { id: 'q1', now: 1 },
);
const yesNoQ = toQuestion(
  { generator: 'periodic', topic: 'titles', text: 'Are you still looking for these roles: Staff Engineer?', answerKind: 'yes_no', claimId: null, roleId: null, dedupeKey: 'k2', promptVersion: null },
  { id: 'q2', now: 1 },
);

function coachData(extra: Partial<CoachData> = {}): CoachData {
  return {
    settings: defaultCoachSettings(),
    questions: [textQ, yesNoQ],
    inferred: [python],
    evidence: { c1: 'Django' },
    inference: { ...defaultCoachState().inference, status: 'done', dirty: false },
    nextPeriodicAt: null,
    aiAvailable: true,
    ...extra,
  };
}

beforeEach(() => {
  replies = {
    COACH_GET: coachData(),
    COACH_ANSWER: { question: textQ, claim: { id: 'new' } },
    COACH_DISMISS: textQ,
    COACH_ASK_MORE: { added: 0 },
    COACH_FIND_SKILLS: coachData(),
    COACH_SAVE_SETTINGS: coachData(),
    PROFILE_SET_CLAIM_STATUS: python,
  };
  sendMessage = vi.fn((msg: { type: string }) => {
    const r = replies[msg.type];
    const data = typeof r === 'function' ? (r as (m: unknown) => unknown)(msg) : r;
    return Promise.resolve({ success: true, data: data ?? null });
  });
  vi.stubGlobal('chrome', { runtime: { sendMessage, getURL: (p: string) => `chrome-extension://test/${p}` } });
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

async function mount(el: preact.JSX.Element) {
  await act(() => {
    render(el, root);
  });
  await flush();
}

const sent = (type: string) => sendMessage.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((m) => m.type === type);
const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent.trim() === text);
async function click(el: HTMLElement | undefined) {
  await act(() => {
    el?.click();
  });
  await flush();
}

describe('CoachView', () => {
  it('shows questions and suggested skills with their reasons, as text', async () => {
    await mount(<CoachView />);
    expect(root.textContent).toContain('What changed because of the search rewrite?');
    expect(root.textContent).toContain('Implied by your facts · 92% sure');
    expect(root.textContent).toContain('Based on: Django');
    // Model text is never parsed as HTML.
    expect(root.querySelector('.inferred-card b')).toBeNull();
    expect(root.textContent).toContain('<b>Django</b> is a Python framework.');
  });

  it('saves a text answer and says where the new fact went', async () => {
    await mount(<CoachView />);
    const area = root.querySelector<HTMLTextAreaElement>('#answer-q1');
    await act(() => {
      if (!area) return;
      area.value = 'Served 2M searches a day';
      area.dispatchEvent(new Event('input'));
    });
    await click(button('Save answer'));
    expect(sent('COACH_ANSWER')).toEqual([{ type: 'COACH_ANSWER', id: 'q1', answer: 'Served 2M searches a day' }]);
    expect(root.textContent).toContain('Saved as a new fact to review on Profile');
  });

  it('a "no" to a preferences check links to Preferences and changes nothing itself', async () => {
    replies.COACH_ANSWER = { question: yesNoQ, claim: null };
    await mount(<CoachView />);
    await click(button('No'));
    expect(sent('COACH_ANSWER')).toEqual([{ type: 'COACH_ANSWER', id: 'q2', answer: 'no' }]);
    expect(root.querySelector('a[href="#/preferences"]')).not.toBeNull();
    expect(sent('PREFERENCES_SAVE')).toEqual([]);
  });

  it('confirms or rejects a suggested skill like any other fact', async () => {
    await mount(<CoachView />);
    await click(root.querySelector<HTMLButtonElement>('button[aria-label="Yes, I have Python"]') ?? undefined);
    await click(root.querySelector<HTMLButtonElement>('button[aria-label="No, I don\'t have Python"]') ?? undefined);
    expect(sent('PROFILE_SET_CLAIM_STATUS').map((m) => m.status)).toEqual(['confirmed', 'rejected']);
  });

  it('needs an AI provider to suggest skills', async () => {
    replies.COACH_GET = coachData({ aiAvailable: false, inferred: [] });
    await mount(<CoachView />);
    expect(button('Suggest skills now')?.disabled).toBe(true);
    expect(root.textContent).toContain('Skill suggestions need an AI provider.');
  });

  it('saves the slider and cadence', async () => {
    await mount(<CoachView />);
    const range = root.querySelector<HTMLInputElement>('input[type="range"]');
    await act(() => {
      if (!range) return;
      range.value = '20';
      range.dispatchEvent(new Event('input'));
    });
    expect(root.textContent).toContain(sliderText(20));
    await click(button('Save settings'));
    expect(sent('COACH_SAVE_SETTINGS')).toEqual([{ type: 'COACH_SAVE_SETTINGS', promiscuity: 20, interviewEveryDays: 21 }]);
  });

  it('describes each slider band', () => {
    expect(sliderText(0)).toMatch(/^Off/);
    expect(sliderText(20)).toContain('directly imply');
    expect(sliderText(20)).toContain('80%');
    expect(sliderText(50)).toContain('commonly used with your stack');
    expect(sliderText(80)).toContain('typical for your roles');
  });
});

describe('ProfileView: inferred skills', () => {
  it('are marked as suggestions with a Why? showing the evidence, and no Undo', async () => {
    const data: ProfileData = { resumes: [], claims: [django, python], conflicts: [] };
    replies.PROFILE_GET = data;
    await mount(<ProfileView />);
    await click(button('Suggested (1)'));
    const row = root.querySelector('.fact-inferred');
    expect(row?.textContent).toContain('Python');
    expect(row?.textContent).toContain('suggested by AI from your confirmed facts');
    expect(row?.querySelector('summary')?.textContent).toBe('Why? (92% sure)');
    expect(row?.textContent).toContain('Based on: Django');
    expect(row?.querySelector('button[aria-label="Undo: Python"]')).toBeNull();
    expect(row?.querySelector('button[aria-label="Confirm: Python"]')).not.toBeNull();
  });
});
