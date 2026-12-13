// Ollama (local models) support: permissions, request defaults and the
// diagnostics that turn its failure modes into steps the user can take
// (P1.4, gap G11).
//
// Ollama listens on localhost:11434 and, by default, only accepts browser
// requests from local web origins. An extension's requests carry
// Origin: chrome-extension://<id>, so Ollama answers 403 until the user starts
// it with OLLAMA_ORIGINS including that origin. That is the most common setup
// problem, so it gets the most specific message.
import { LlmError } from './errors';

export const OLLAMA_BASE_URL = 'http://localhost:11434';

/** Optional host permissions, requested when the user picks Ollama. */
export const OLLAMA_HOST_PERMISSIONS = ['http://localhost/*', 'http://127.0.0.1/*'] as const;

/**
 * Context window requested per call. Ollama's default is smaller than our
 * largest prompts (profile + job description + output), and it truncates
 * silently, so ask for room. Uses more memory on the user's machine.
 */
export const OLLAMA_NUM_CTX = 16_384;

/** How to let this extension through, for the user's OS-agnostic reading. */
export function originsHelp(extensionOrigin: string): string {
  return (
    `Ollama is blocking requests from this extension. Quit Ollama and start it with OLLAMA_ORIGINS set to ${extensionOrigin} ` +
    `— for example \`OLLAMA_ORIGINS=${extensionOrigin} ollama serve\`, or on macOS ` +
    `\`launchctl setenv OLLAMA_ORIGINS "${extensionOrigin}"\` and then reopen the Ollama app.`
  );
}

const notReachable = 'Can’t reach Ollama at localhost:11434. Make sure Ollama is installed and running (`ollama serve`).';

/** A user-facing error for an Ollama failure, or the original error when there's nothing more specific to say. */
export function ollamaError(err: unknown, model: string, extensionOrigin: string): unknown {
  if (!(err instanceof LlmError)) return err;
  const wrap = (message: string) => Object.assign(new Error(message, { cause: err }), { kind: err.kind, status: err.status });
  if (err.status === 403) return wrap(originsHelp(extensionOrigin));
  if (err.status === 404) return wrap(`The model "${model}" isn’t installed in Ollama. Install it with \`ollama pull ${model}\`, or pick an installed model in AI Settings (↻ lists them).`);
  if (err.kind === 'network') return wrap(notReachable);
  if (err.kind === 'timeout') return wrap('Ollama took too long to answer. The model may still be loading, or it may be too large for this computer; try again or pick a smaller model.');
  return err;
}

/** The same diagnostics for model listing, which talks to Ollama directly. */
export function ollamaListError(status: number | undefined, extensionOrigin: string): Error {
  if (status === 403) return new Error(originsHelp(extensionOrigin));
  if (status === undefined) return new Error(notReachable);
  return new Error(`Ollama returned HTTP ${String(status)} when listing models.`);
}

/** Parses GET /api/tags into [{id, name}]. Pure, for tests. */
export function parseOllamaModels(json: unknown): { id: string; name: string }[] {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return [];
  const out: { id: string; name: string }[] = [];
  for (const m of models as unknown[]) {
    const name = (m as { name?: unknown } | null)?.name;
    if (typeof name === 'string' && name.trim()) out.push({ id: name, name });
  }
  return out;
}
