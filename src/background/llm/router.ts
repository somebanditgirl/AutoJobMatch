// The LLM router (P1.4, gap G8; AGENTS §5.4). Every model call in the
// extension goes through run():
//
// 1. The task's Zod schema becomes the provider's native structured-output
//    parameter (or JSON mode, or a schema in the prompt; config.ts).
// 2. Transport: a timeout and AbortController on every request; exponential
//    backoff with full jitter on 429/5xx/529 and network errors, honoring
//    retry-after; 400/401/403 are never retried. A 400 that rejects the
//    structured-output parameter itself is retried once in prompt mode.
// 3. The reply is parsed and validated against the Zod schema. A reply that
//    fails gets one repair retry (the issues, never the values, are sent
//    back), then the step fails with a typed LlmError.
//
// Worker-only: it handles the API key, which never leaves this module except
// in the provider request's auth header.
import type { z } from 'zod';
import { modelForTier, structuredModeFor, TIERS } from '../../core/llm/config';
import { briefBody, LlmError, type LlmErrorContext } from '../../core/llm/errors';
import { backoffDelay, isRetryableStatus, MAX_ATTEMPTS, MAX_DELAY_MS, parseRetryAfter } from '../../core/llm/retry';
import { issuePaths, parseModelJson, toWireSchema } from '../../core/llm/schema';
import type { ChatMessage, LlmResult, LlmTask, ProviderConfig, StructuredMode, Usage } from '../../core/llm/types';
import { buildRequest, readResponse, rejectsStructuredOutput, type WireResponse } from '../../core/llm/wire';
import type { Logger } from '../../shared/logger';
import type { UsageEntry } from './usage';

export interface RouterDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  random: () => number;
  log: Logger;
  /** Usage metering and the daily budget (usage.ts). Omit to skip both. */
  meter?: Meter;
}

export interface Meter {
  /** Throws LlmError('budget') when today's budget is spent. */
  check(): Promise<void>;
  /** Records one call's usage; resolves with its USD cost, or null when unpriced. */
  record(entry: UsageEntry): Promise<number | null>;
}

export interface CallSettings {
  provider: string;
  model: string;
  apiKey: string;
}

export interface RunArgs<S extends z.ZodType> {
  task: LlmTask<S>;
  messages: readonly ChatMessage[];
  settings: CallSettings;
  config: ProviderConfig;
  /** Cancels the whole call, including retries. */
  signal?: AbortSignal;
  /** The job page the call is for (normalized URL), for per-job cost. */
  job?: string;
}

/** Longest model reply echoed back in a repair request. */
const REPAIR_ECHO_MAX = 8_000;

interface CallState {
  mode: StructuredMode;
  requests: number;
  /** Replies read (each may have billed tokens). */
  responses: number;
  usage: Usage;
}

export function createLlmRouter(deps: RouterDeps) {
  const log = deps.log.child('llm');

  async function send(args: RunArgs<z.ZodType>, model: string, schema: Record<string, unknown>, messages: readonly ChatMessage[], state: CallState, ctx: LlmErrorContext): Promise<WireResponse> {
    const { task, settings, config } = args;
    let degraded = false;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const req = buildRequest({
        config,
        apiKey: settings.apiKey,
        model,
        messages,
        maxTokens: task.maxTokens,
        temperature: task.temperature,
        tier: task.tier,
        mode: state.mode,
        schemaName: task.id,
        schema,
      });
      state.mode = req.mode;
      if (args.signal?.aborted) throw args.signal.reason;

      const controller = new AbortController();
      const timeout = { hit: false };
      const timer = setTimeout(() => {
        timeout.hit = true;
        controller.abort();
      }, TIERS[task.tier].timeoutMs);
      const onAbort = () => {
        controller.abort();
      };
      args.signal?.addEventListener('abort', onAbort, { once: true });

      let resp: Response;
      state.requests++;
      try {
        resp = await deps.fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: controller.signal });
      } catch (err) {
        if (timeout.hit) throw new LlmError('timeout', ctx, undefined, { cause: err });
        if (args.signal?.aborted) throw args.signal.reason;
        // fetch rejects with TypeError on network failure: retryable.
        if (attempt < MAX_ATTEMPTS) {
          await deps.sleep(backoffDelay(attempt, deps.random));
          continue;
        }
        throw new LlmError('network', ctx, undefined, { cause: err });
      } finally {
        clearTimeout(timer);
        args.signal?.removeEventListener('abort', onAbort);
      }

      if (resp.ok) {
        let data: unknown;
        try {
          data = await resp.json();
        } catch (err) {
          throw new LlmError('unavailable', { ...ctx, status: resp.status }, 'The provider sent an unreadable response.', { cause: err });
        }
        return readResponse(config.apiStyle, data);
      }

      const status = resp.status;
      const body = await resp.text().catch(() => '');
      const errCtx = { ...ctx, status };
      if (!degraded && state.mode !== 'prompt' && rejectsStructuredOutput(status, body)) {
        // This model doesn't take the structured-output parameter: ask in the prompt instead.
        degraded = true;
        log.warn('structured output rejected; retrying with the schema in the prompt', { ...errCtx, mode: state.mode });
        state.mode = 'prompt';
        attempt--;
        continue;
      }
      if (status === 401 || status === 403) throw new LlmError('auth', errCtx);
      if (!isRetryableStatus(status)) throw new LlmError('bad_request', errCtx, briefBody(body));

      const kind = status === 429 ? 'rate_limited' : 'unavailable';
      const retryAfter = parseRetryAfter(resp.headers, deps.now());
      const retryCtx = retryAfter === undefined ? errCtx : { ...errCtx, retryAfterS: Math.ceil(retryAfter / 1_000) };
      if (attempt >= MAX_ATTEMPTS) throw new LlmError(kind, retryCtx);
      // A long requested wait isn't spent holding the worker open.
      if (retryAfter !== undefined && retryAfter > MAX_DELAY_MS) {
        throw new LlmError(kind, retryCtx, `The provider asked to wait ${String(Math.ceil(retryAfter / 1_000))} s.`);
      }
      await deps.sleep(retryAfter ?? backoffDelay(attempt, deps.random));
    }
    // Unreachable: the loop always returns or throws.
    throw new LlmError('unavailable', ctx);
  }

  async function run<S extends z.ZodType>(args: RunArgs<S>): Promise<LlmResult<z.output<S>>> {
    const { task, settings, config } = args;
    const started = deps.now();
    const model = modelForTier(task.tier, settings.model, config.defaultModel);
    const ctx: LlmErrorContext = { task: `${task.id}@${String(task.promptVersion)}`, provider: settings.provider, model };
    const state: CallState = { mode: structuredModeFor(settings.provider), requests: 0, responses: 0, usage: { inputTokens: 0, outputTokens: 0 } };
    let repaired = false;
    let usd: number | null | undefined;

    const summary = () => ({ ...ctx, tier: task.tier, mode: state.mode, requests: state.requests, repaired, ...state.usage, usd, ms: deps.now() - started });

    // Bills whatever the provider charged for, whether the call succeeded or not.
    let metered = false;
    const meterUsage = async () => {
      if (!deps.meter || state.responses === 0 || metered) return;
      metered = true;
      try {
        usd = await deps.meter.record({ task: task.id, provider: settings.provider, model, usage: { ...state.usage }, job: args.job });
      } catch (err) {
        log.warn('usage not recorded', { ...ctx, error: err });
      }
    };

    try {
      if (!settings.apiKey && !config.noKey) throw new LlmError('no_key', ctx);
      if (deps.meter) await deps.meter.check();
      const schema = toWireSchema(task.schema);
      let messages: readonly ChatMessage[] = args.messages;
      for (let pass = 0; pass < 2; pass++) {
        const res = await send(args, model, schema, messages, state, ctx);
        state.responses++;
        state.usage.inputTokens += res.usage.inputTokens;
        state.usage.outputTokens += res.usage.outputTokens;
        if (res.stop === 'refusal') throw new LlmError('refusal', ctx);

        let issues: string[];
        try {
          const parsed = task.schema.safeParse(parseModelJson(res.text));
          if (parsed.success) {
            await meterUsage();
            const result: LlmResult<z.output<S>> = {
              data: parsed.data,
              task: task.id,
              promptVersion: task.promptVersion,
              provider: settings.provider,
              model,
              usage: { ...state.usage },
              requests: state.requests,
              repaired,
              usd: usd ?? null,
              ms: deps.now() - started,
            };
            log.info('llm call', summary());
            return result;
          }
          issues = issuePaths(parsed.error);
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
          issues = ['(root): the reply was not a JSON object'];
        }
        // A cut-off reply won't be fixed by asking again with the same budget.
        if (res.stop === 'max_tokens') throw new LlmError('truncated', { ...ctx, issues });
        if (pass === 1) throw new LlmError('invalid_output', { ...ctx, issues });
        repaired = true;
        messages = [
          ...args.messages,
          { role: 'assistant', content: res.text.slice(0, REPAIR_ECHO_MAX) || '(empty reply)' },
          {
            role: 'user',
            content: `Your reply did not match the required JSON schema:\n- ${issues.join('\n- ')}\nReply again with only the corrected JSON object.`,
          },
        ];
      }
      throw new LlmError('invalid_output', ctx);
    } catch (err) {
      await meterUsage();
      const e = err instanceof LlmError ? { kind: err.kind, status: err.status, issues: err.context.issues } : { error: err };
      log.warn('llm call failed', { ...summary(), ...e });
      throw err;
    }
  }

  return { run };
}

export type LlmRouter = ReturnType<typeof createLlmRouter>;
