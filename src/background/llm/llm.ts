// The worker's LLM router, bound to the real fetch, clock, logger and usage
// meter.
import { dataDb } from '../../storage/dataDb';
import { log } from '../logging/log';
import { createLlmRouter } from './router';
import { usageStore } from './usage';

export const usage = usageStore(dataDb());

export const llm = createLlmRouter({
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  random: () => Math.random(),
  log,
  meter: usage,
});
