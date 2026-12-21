import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultPreferences, newOnboarding, type Onboarding } from '../../src/core/preferences/schema';
import { OnboardingView } from '../../src/ui/app/onboarding/OnboardingView';
import { PreferencesView } from '../../src/ui/app/preferences/PreferencesView';

let root: HTMLElement;
let sendMessage: ReturnType<typeof vi.fn>;
let replies: Record<string, unknown>;

beforeEach(() => {
  replies = {
    PREFERENCES_GET: { preferences: defaultPreferences(), titleSuggestions: ['Senior Engineer'] },
    PREFERENCES_SAVE: defaultPreferences(),
    PROFILE_GET: { resumes: [], claims: [], conflicts: [] },
    GET_LLM_USAGE: { today: { usd: 0.42 }, budget: { dailyUsd: 5 } },
  };
  sendMessage = vi.fn((msg: { type: string }) => {
    const r = replies[msg.type];
    if (r instanceof Error) return Promise.resolve({ success: false, error: r.message });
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
const byText = (sel: string, text: string) => [...root.querySelectorAll<HTMLElement>(sel)].find((e) => e.textContent.trim() === text);
/** The input, select or textarea inside the label starting with `label` (all have .value). */
const labelled = (label: string) => {
  const l = [...root.querySelectorAll('label')].find((x) => x.textContent.startsWith(label));
  return l?.querySelector<HTMLInputElement>('input, select, textarea') ?? null;
};

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null, value: string, event = 'input') {
  await act(() => {
    if (!el) return;
    el.value = value;
    el.dispatchEvent(new Event(event));
  });
}

async function submit() {
  await act(() => {
    root.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
  });
  await flush();
}

describe('PreferencesView', () => {
  it('shows every section, with EEO on decline and other sensitive answers unanswered', async () => {
    await mount(<PreferencesView />);
    expect([...root.querySelectorAll('legend')].map((l) => l.textContent)).toEqual(["What you're looking for", 'Benefits', 'Companies, industries and dealbreakers', 'Sensitive answers']);
    expect(labelled('Gender')?.value).toBe('decline');
    expect(labelled('Will you need visa sponsorship')?.value).toBe('');
  });

  it('adds a suggested title, edits fields and saves the cleaned preferences', async () => {
    await mount(<PreferencesView />);
    await act(() => {
      byText('button', '+ Senior Engineer')?.click();
    });
    expect(labelled('Target job titles')?.value).toBe('Senior Engineer');
    await typeInto(labelled('Salary floor'), '150000');
    await typeInto(labelled('Will you need visa sponsorship'), 'no', 'change');
    await act(() => {
      byText('button', 'Add a country')?.click();
    });
    await act(() => {
      byText('button', 'Add a country')?.click();
    });
    const countries = root.querySelectorAll<HTMLInputElement>('input[aria-label="Country"]');
    await typeInto(countries[0] ?? null, ' United States ');
    await submit();
    const [saved] = sent('PREFERENCES_SAVE');
    const prefs = saved?.preferences as ReturnType<typeof defaultPreferences>;
    expect(prefs.titles).toEqual(['Senior Engineer']);
    expect(prefs.salary.floor).toBe(150_000);
    expect(prefs.sensitive.sponsorship).toBe('no');
    // The blank second row is dropped; the first is trimmed.
    expect(prefs.sensitive.workAuthorization).toEqual([{ country: 'United States', authorized: 'yes' }]);
    expect(root.textContent).toContain('Saved.');
  });

  it('shows a save error from the worker', async () => {
    replies.PREFERENCES_SAVE = new Error('Message rejected: unknown type or invalid payload');
    await mount(<PreferencesView />);
    await submit();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('invalid payload');
  });
});

describe('OnboardingView', () => {
  function withState(o: Onboarding) {
    replies.ONBOARDING_GET = o;
    replies.ONBOARDING_COMPLETE_STEP = (m: { step: string }) => ({ ...o, completed: [...o.completed, m.step] });
    replies.ONBOARDING_GO_TO = (m: { step: string }) => ({ ...o, current: m.step });
  }

  it('resumes at the saved step', async () => {
    withState({ ...newOnboarding(1), current: 'sensitive', completed: ['resumes', 'facts', 'preferences'] });
    await mount(<OnboardingView />);
    expect(root.querySelector('.step-title')?.textContent).toBe('Step 4 of 5: Sensitive answers');
    expect(root.querySelector('[aria-current="step"]')?.textContent).toContain('Sensitive answers');
    expect([...root.querySelectorAll('.step-n')].map((s) => s.textContent)).toEqual(['✓', '✓', '✓', '4', '5']);
  });

  it('needs a resume before continuing', async () => {
    withState(newOnboarding(1));
    await mount(<OnboardingView />);
    expect(byText('button', 'Continue')?.hasAttribute('disabled')).toBe(true);
    expect(root.textContent).toContain('Add at least one resume');
  });

  it('continues once there is a resume', async () => {
    withState(newOnboarding(1));
    replies.PROFILE_GET = { resumes: [{ id: 'A', label: 'Backend', roleTracks: [], fileName: 'a.pdf', fileType: 'pdf', isDefault: true, hasDocx: false }], claims: [], conflicts: [] };
    await mount(<OnboardingView />);
    await act(() => {
      byText('button', 'Continue')?.click();
    });
    await flush();
    expect(sent('ONBOARDING_COMPLETE_STEP')).toEqual([{ type: 'ONBOARDING_COMPLETE_STEP', step: 'resumes' }]);
  });

  it('the preferences step offers the skill-suggestion slider beside the preferences form', async () => {
    replies.COACH_GET = { settings: { promiscuity: 50, autonomousInferenceFloor: 0.65, interviewEveryDays: 21, updatedAt: 0 } };
    replies.COACH_SAVE_SETTINGS = replies.COACH_GET;
    withState({ ...newOnboarding(1), current: 'preferences' });
    await mount(<OnboardingView />);
    const range = root.querySelector<HTMLInputElement>('input[type="range"]');
    expect(range?.value).toBe('50');
    await typeInto(range, '30');
    await act(() => {
      byText('button', 'Save this setting')?.click();
    });
    await flush();
    expect(sent('COACH_SAVE_SETTINGS')).toEqual([{ type: 'COACH_SAVE_SETTINGS', promiscuity: 30, interviewEveryDays: 21 }]);
    await act(() => {
      byText('button', 'Save and continue')?.click();
    });
    await flush();
    expect(sent('ONBOARDING_COMPLETE_STEP')).toEqual([{ type: 'ONBOARDING_COMPLETE_STEP', step: 'preferences' }]);
  });

  it('the sensitive step saves and completes', async () => {
    withState({ ...newOnboarding(1), current: 'sensitive' });
    await mount(<OnboardingView />);
    expect([...root.querySelectorAll('legend')].map((l) => l.textContent)).toEqual(['Sensitive answers']);
    await submit();
    expect(sent('PREFERENCES_SAVE')).toHaveLength(1);
    expect(sent('ONBOARDING_COMPLETE_STEP')).toEqual([{ type: 'ONBOARDING_COMPLETE_STEP', step: 'sensitive' }]);
  });

  it('the budget step validates, saves and finishes', async () => {
    withState({ ...newOnboarding(1), current: 'budget' });
    await mount(<OnboardingView />);
    expect(root.textContent).toContain('Spent today: $0.42');
    const input = labelled('Daily AI budget');
    await typeInto(input, '0');
    await submit();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('$0.10 to $1,000');
    expect(sent('SAVE_LLM_BUDGET')).toEqual([]);
    await typeInto(input, '3');
    await submit();
    expect(sent('SAVE_LLM_BUDGET')).toEqual([{ type: 'SAVE_LLM_BUDGET', dailyUsd: 3 }]);
    expect(sent('ONBOARDING_COMPLETE_STEP')).toEqual([{ type: 'ONBOARDING_COMPLETE_STEP', step: 'budget' }]);
  });

  it('shows the finish page once every step is done', async () => {
    withState({ current: 'budget', completed: ['resumes', 'facts', 'preferences', 'sensitive', 'budget'], startedAt: 1, finishedAt: 5 });
    await mount(<OnboardingView />);
    expect(root.textContent).toContain("You're set up");
  });
});
