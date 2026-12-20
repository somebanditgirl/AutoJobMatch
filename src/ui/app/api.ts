// Typed messaging from web-app pages to the service worker. The worker
// answers { success, data } or { success, error } (background.js); this
// unwraps it so views deal in values and Errors.
import type { Message } from '../../shared/messages';

interface Envelope {
  success?: unknown;
  data?: unknown;
  error?: unknown;
}

export class WorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerError';
  }
}

/** Sends `message` and resolves with the handler's result, typed by the caller. */
export async function send<T>(message: Message): Promise<T> {
  const reply = await chrome.runtime.sendMessage<Message, Envelope | undefined>(message);
  if (!reply || reply.success !== true) {
    const error = typeof reply?.error === 'string' && reply.error ? reply.error : 'The extension did not answer. Reload the page and try again.';
    throw new WorkerError(error);
  }
  return reply.data as T;
}
