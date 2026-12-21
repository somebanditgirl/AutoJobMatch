// Typed LLM errors (AGENTS §8): a user-facing message plus context for the
// log. Never carries the API key, the prompt or the model's output.

export type LlmErrorKind =
  | 'no_key'
  | 'auth'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'timeout'
  | 'bad_request'
  | 'refusal'
  | 'truncated'
  | 'invalid_output'
  | 'budget';

export interface LlmErrorContext {
  task?: string;
  provider?: string;
  model?: string;
  status?: number;
  /** Seconds the provider asked us to wait, when it said. */
  retryAfterS?: number;
  /** Zod issue paths for invalid_output (no values). */
  issues?: string[];
}

const MESSAGES: Record<LlmErrorKind, string> = {
  no_key: 'No API key configured. Go to Profile → AI Settings.',
  auth: 'Invalid API key. Please check your API key in settings.',
  rate_limited: 'Rate limit exceeded. Please wait a moment and try again.',
  unavailable: 'AI provider is temporarily unavailable. Please try again later.',
  network: 'Could not connect to AI provider. Please check your internet connection.',
  timeout: 'AI request timed out. Please try again.',
  bad_request: 'AI request failed.',
  refusal: 'The model declined this request. Try rephrasing it, or pick a different model in Settings.',
  truncated: 'The response was cut off before it was complete. Try again, or pick a model with a larger output limit.',
  invalid_output: 'The AI response did not have the expected shape, even after a retry. Please try again or pick a different model.',
  budget: 'Daily AI budget reached. AI features pause until midnight, or you can raise the limit in AI Settings.',
};

/** The user-facing message for a kind, without the provider's detail. */
export function llmErrorMessage(kind: LlmErrorKind): string {
  return MESSAGES[kind];
}

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | undefined;
  readonly context: LlmErrorContext;

  constructor(kind: LlmErrorKind, context: LlmErrorContext = {}, detail?: string, options?: { cause?: unknown }) {
    super(detail ? `${MESSAGES[kind]} ${detail}` : MESSAGES[kind], options);
    this.name = 'LlmError';
    this.kind = kind;
    this.status = context.status;
    this.context = context;
  }
}

/** Short, single-line excerpt of a provider error body for the user message. */
export function briefBody(body: string, max = 200): string {
  const s = body.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
