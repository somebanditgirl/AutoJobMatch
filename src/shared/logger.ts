// The redacting logger (P1.5, AGENTS §8).
//
// Every entry is redacted before it reaches any sink: the message is scrubbed
// as free text and `data` goes through redact(). Sinks never see raw values,
// so a sink can't leak what the caller passed by mistake. Logging never
// throws, and a failing sink never breaks the caller.
import { redact, redactString } from './redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  /** Epoch milliseconds. */
  ts: number;
  level: LogLevel;
  /** Where it happened, e.g. "storage", "router", "llm". */
  scope: string;
  message: string;
  data?: unknown;
}

export type LogSink = (entry: LogEntry) => void | Promise<void>;

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
  /** A logger with a nested scope ("llm" → "llm.router"). */
  child(scope: string): Logger;
}

export interface LoggerOptions {
  sinks?: LogSink[];
  now?: () => number;
}

/**
 * Builds a redacted entry. Exported for tests and for sinks that re-check.
 * `message` is typed unknown because legacy JS callers may pass anything.
 */
export function makeEntry(level: LogLevel, scope: string, message: unknown, data: unknown, ts: number): LogEntry {
  const entry: LogEntry = { ts, level, scope: redactString(scope, 80), message: redactString(String(message), 500) };
  if (data !== undefined) entry.data = redact(data);
  return entry;
}

/** Writes entries to the console as "[AutoJobMatch:scope] message". */
export const consoleSink: LogSink = (e) => {
  const line = `[AutoJobMatch:${e.scope}] ${e.message}`;
  const args = e.data === undefined ? [line] : [line, e.data];
  if (e.level === 'error') console.error(...args);
  else if (e.level === 'warn') console.warn(...args);
  else if (e.level === 'info') console.info(...args);
  else console.debug(...args);
};

export function createLogger(scope: string, options: LoggerOptions = {}): Logger {
  const sinks = options.sinks ?? [consoleSink];
  const now = options.now ?? Date.now;
  const emit = (level: LogLevel, message: string, data?: unknown) => {
    let entry: LogEntry;
    try {
      entry = makeEntry(level, scope, message, data, now());
    } catch {
      return;
    }
    for (const sink of sinks) {
      try {
        const r = sink(entry);
        if (r && typeof r.then === 'function') r.catch(() => undefined);
      } catch {
        // A broken sink must never break the caller.
      }
    }
  };
  return {
    debug: (m, d) => {
      emit('debug', m, d);
    },
    info: (m, d) => {
      emit('info', m, d);
    },
    warn: (m, d) => {
      emit('warn', m, d);
    },
    error: (m, d) => {
      emit('error', m, d);
    },
    child: (sub) => createLogger(`${scope}.${sub}`, { sinks, now }),
  };
}
