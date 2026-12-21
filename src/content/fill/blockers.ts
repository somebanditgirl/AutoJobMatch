// Blocker probes (P4.5, AGENTS §6.3): CAPTCHA, sign-in, MFA and
// account-creation walls. Detection only: nothing here clicks, solves,
// hides or fills these (Hard Rule 5). The panel shows what was found and
// the user does the human part.
import type { Probe } from '../../core/fill/blockers';
import { isVisible } from './detect';
import { textOf } from './labels';

const CAPTCHA_FRAME = /(^|\.)(google\.com|recaptcha\.net)\/recaptcha\/|hcaptcha\.com|challenges\.cloudflare\.com/i;
const CAPTCHA_WIDGET = '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]';

function frames(root: ParentNode): HTMLIFrameElement[] {
  return Array.from(root.querySelectorAll('iframe'));
}

/** A visible CAPTCHA challenge, or one that may appear at submit. */
export function probeCaptcha(root: ParentNode): Probe | null {
  // Invisible CAPTCHAs keep their frames in hidden containers until they challenge.
  const challenge = frames(root).find((f) => CAPTCHA_FRAME.test(f.src) && !/size=invisible/i.test(f.src) && isVisible(f));
  const widgets = Array.from(root.querySelectorAll<HTMLElement>(CAPTCHA_WIDGET));
  const visibleWidget = widgets.find((w) => w.getAttribute('data-size') !== 'invisible' && isVisible(w));
  if (challenge || visibleWidget) {
    return { type: 'captcha', severity: 'blocker', message: 'This page shows a CAPTCHA. Complete it yourself; AutoJobMatch never solves CAPTCHAs.' };
  }
  const hidden = widgets.length > 0 || frames(root).some((f) => CAPTCHA_FRAME.test(f.src)) || root.querySelector('[name="h-captcha-response"], [name="g-recaptcha-response"], [name="cf-turnstile-response"]') !== null;
  if (hidden) return { type: 'captcha', severity: 'notice', message: 'This form has a CAPTCHA that may appear when you submit. Complete it yourself if it does.' };
  return null;
}

const SIGN_IN = /\b(sign in|log in|login|signin)\b/i;
const CREATE = /\b(create (an |your )?account|sign up|register|new user)\b/i;
const MFA = /\b(verification code|one[- ]time (pass)?code|authenticat(ion|or) code|two[- ]factor|2fa|security code)\b/i;
const VERIFY_EMAIL = /\b(verify (your )?email|check your (email|inbox)|confirm your email)\b/i;

function headingText(root: ParentNode): string {
  return Array.from(root.querySelectorAll('h1, h2, h3, legend, [role="heading"], button, [type="submit"]'))
    .filter(isVisible)
    .map((e) => (e instanceof HTMLInputElement ? e.value : textOf(e)))
    .join(' \n ')
    .slice(0, 5_000);
}

/** Sign-in, MFA, account-creation and email-verification walls. */
export function probeWalls(root: ParentNode): Probe | null {
  const passwords = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="password"]')).filter(isVisible);
  const otp = Array.from(root.querySelectorAll<HTMLInputElement>('input[autocomplete="one-time-code"]')).filter(isVisible);
  const text = headingText(root);
  // Text alone only counts on small pages, so an application that mentions "sign up" or a code isn't a wall.
  const inputs = Array.from(root.querySelectorAll('input:not([type="hidden"]), select, textarea')).filter(isVisible).length;
  const small = inputs > 0 && inputs <= 3;
  if (otp.length > 0 || (small && passwords.length === 0 && MFA.test(text))) {
    return { type: 'mfa', severity: 'blocker', message: 'The site is asking for a verification code. Enter it yourself, then run AutoFill again.' };
  }
  if (passwords.length >= 2 || (passwords.length === 1 && CREATE.test(text))) {
    return { type: 'account_creation', severity: 'blocker', message: 'The site wants you to create an account before applying. Create it yourself, then run AutoFill again.' };
  }
  // A single password field; or a sign-in step that asks for the email first (Workday-style).
  if (passwords.length === 1 || (small && SIGN_IN.test(text) && root.querySelector('input[type="email"], input[autocomplete="username"]') !== null)) {
    return { type: 'login', severity: 'blocker', message: 'The site wants you to sign in before applying. Sign in yourself, then run AutoFill again.' };
  }
  if (inputs <= 3 && VERIFY_EMAIL.test(text)) {
    return { type: 'email_verification', severity: 'blocker', message: 'The site wants you to verify your email. Do that yourself, then run AutoFill again.' };
  }
  return null;
}

/** Everything the page shows that only the user can deal with. */
export function probeBlockers(root: ParentNode = document): Probe[] {
  return [probeWalls(root), probeCaptcha(root)].filter((p): p is Probe => p !== null);
}
