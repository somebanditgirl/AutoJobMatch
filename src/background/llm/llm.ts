// The worker's LLM router, bound to the real fetch, clock and logger.
import { log } from '../logging/log';
import { createLlmRouter } from './router';

export const llm = createLlmRouter({
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  random: () => Math.random(),
  log,
});
