import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { LOG_RECORD, clearLog, exportLog, logStoreSink, readLog } from '../../src/background/logging/logStore';
import { createLogger, makeEntry, type LogEntry } from '../../src/shared/logger';
import { redact, redactString } from '../../src/shared/redact';
import { Database, StorageError, openDatabase, promisify } from '../../src/storage/db';
import { DATA_DB_SPEC, LOG_STORE } from '../../src/storage/dataDb';

// Fake key shapes, assembled at runtime so secret scanners don't flag the test.
const fake = (...parts: string[]) => parts.join('');
const SECRETS = {
  anthropic: fake('sk-ant-', 'api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'),
  openai: fake('sk-proj-', 'Zyxwvutsrqponmlkjihgfedcba987654'),
  groq: fake('gsk_', 'ABCDEFGH12345678abcdefgh'),
  gemini: fake('AIza', 'SyA1234567890abcdefghijklmnopqrstu'),
  cerebras: fake('csk-', 'abcdefgh12345678'),
  live: fake('sk-live-', 'abcdefgh12345'),
};

describe('redactString', () => {
  it('scrubs emails, phones, API keys, bearer tokens and long opaque tokens', () => {
    const s = redactString(
      `user ada@example.test called (555) 010-2030 or +44 20 7946 0958 with ${Object.values(SECRETS).join(' ')} and Authorization: Bearer eyJhbGciOi.abc.def plus ${'Q'.repeat(40)}`,
      2_000,
    );
    expect(s).not.toMatch(/ada@example|010-2030|7946|sk-ant|sk-proj|gsk_|AIza|csk-|eyJhbGciOi|QQQQ/);
    expect(s).toContain('[email]');
    expect(s).toContain('[phone]');
    expect(s).toContain('Bearer [secret]');
  });

  it('keeps a URL’s origin and path, drops its query and fragment', () => {
    expect(redactString('see https://jobs.example.test/apply/123?email=ada@x.test&token=abc#frag now')).toBe(
      'see https://jobs.example.test/apply/123?[redacted] now',
    );
    expect(redactString('https://jobs.example.test/apply/123')).toBe('https://jobs.example.test/apply/123');
  });

  it('leaves ordinary text, ids and timestamps alone', () => {
    expect(redactString('handler failed for ANALYZE_JOB after 3 tries (id 1765000000000, status 529)')).toBe(
      'handler failed for ANALYZE_JOB after 3 tries (id 1765000000000, status 529)',
    );
  });

  it('truncates long text', () => {
    const s = redactString('word '.repeat(200));
    expect(s.length).toBeLessThan(350);
    expect(s).toMatch(/…\[\+\d+ chars\]$/);
  });
});

describe('redact (structured)', () => {
  it('replaces secret-keyed and personal-keyed values, whatever their type', () => {
    const out = redact({
      apiKey: 'x', keys: { openai: 'y' }, authorization: 'z', password: 1, sessionToken: { a: 1 },
      email: 'ada@example.test', phone: '5550102030', name: 'Ada', answer: 'U.S. Citizen', salary: 200000,
      profile: { name: 'Ada', skills: ['Go'] }, qaList: [{ question: 'q', answer: 'a' }], rawResumeBase64: 'UEsD',
      gender: 'F', veteran: 'No', jobDescription: 'long text', notes: 'call Sam',
      provider: 'anthropic', status: 429, attempt: 2, ok: false, empty: '',
    }) as Record<string, unknown>;
    for (const k of ['apiKey', 'keys', 'authorization', 'password', 'sessionToken']) expect(out[k], k).toBe('[redacted:secret]');
    for (const k of ['email', 'phone', 'name', 'answer', 'salary', 'profile', 'qaList', 'rawResumeBase64', 'gender', 'veteran', 'jobDescription', 'notes']) {
      expect(out[k], k).toBe('[redacted]');
    }
    expect(out).toMatchObject({ provider: 'anthropic', status: 429, attempt: 2, ok: false, empty: '' });
  });

  it('keeps LLM token counts, which only look like secret keys', () => {
    const out = redact({ inputTokens: 10, output_tokens: 5, max_tokens: 4096, thoughtsTokenCount: 3, token: 'x', sessionToken: 'y', tokens: 'z' });
    expect(out).toEqual({ inputTokens: 10, output_tokens: 5, max_tokens: 4096, thoughtsTokenCount: 3, token: '[redacted:secret]', sessionToken: '[redacted:secret]', tokens: '[redacted:secret]' });
  });

  it('scrubs strings at any depth, including inside arrays', () => {
    const out = JSON.stringify(redact({ a: { b: [{ c: `contact ada@example.test key ${SECRETS.openai}` }] } }));
    expect(out).not.toContain('ada@example.test');
    expect(out).not.toContain('sk-proj');
  });

  it('redacts errors: message, stack, cause and StorageError context', () => {
    const cause = new Error(`401 for key ${SECRETS.anthropic}`);
    const err = new StorageError('Stored qaList record failed validation', { db: 'autojobmatch-data', store: 'qaList', op: 'read' }, { cause });
    const out = redact(err) as Record<string, unknown>;
    expect(out.errorName).toBe('StorageError');
    expect(out.message).toBe('Stored qaList record failed validation');
    expect(out.context).toEqual({ db: 'autojobmatch-data', store: 'qaList', op: 'read' });
    expect(JSON.stringify(out.cause)).toContain('401 for key [secret]');
    expect(typeof out.stack).toBe('string');
  });

  it('is stable under a second pass (the export re-redacts stored entries)', () => {
    const once = redact({ error: new TypeError('bad'), provider: 'groq' });
    expect(redact(once)).toEqual(once);
    expect((once as { error: { errorName: string } }).error.errorName).toBe('TypeError');
  });

  it('bounds depth, array length, key count, and survives cycles', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(redact(cyclic)).toEqual({ a: 1, self: '[circular]' });
    expect(redact({ l1: { l2: { l3: { l4: { l5: 1 } } } } })).toEqual({ l1: { l2: { l3: { l4: '[object]' } } } });
    expect((redact(Array.from({ length: 30 }, (_, i) => i)) as unknown[]).at(-1)).toBe('[+10 more]');
    expect(Object.keys(redact(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${String(i)}`, i]))) as object)).toHaveLength(51);
  });

  it('never throws', () => {
    const hostile = { get boom() { throw new Error('nope'); } };
    expect(() => redact(hostile)).not.toThrow();
  });
});

describe('createLogger', () => {
  it('redacts before any sink sees the entry', () => {
    const seen: LogEntry[] = [];
    const log = createLogger('llm', { sinks: [(e) => { seen.push(e); }], now: () => 42 });
    log.error(`call failed for ada@example.test with ${SECRETS.groq}`, { apiKey: SECRETS.groq, provider: 'groq', status: 401 });
    expect(seen).toEqual([
      { ts: 42, level: 'error', scope: 'llm', message: 'call failed for [email] with [secret]', data: { apiKey: '[redacted:secret]', provider: 'groq', status: 401 } },
    ]);
  });

  it('nests scopes with child()', () => {
    const seen: LogEntry[] = [];
    createLogger('bg', { sinks: [(e) => { seen.push(e); }] }).child('router').info('x');
    expect(seen[0]?.scope).toBe('bg.router');
  });

  it('a throwing or rejecting sink never breaks the caller or other sinks', async () => {
    const good = vi.fn();
    const log = createLogger('bg', {
      sinks: [() => { throw new Error('sync'); }, () => Promise.reject(new Error('async')), good],
    });
    expect(() => { log.warn('still fine'); }).not.toThrow();
    await Promise.resolve();
    expect(good).toHaveBeenCalledOnce();
  });
});

describe('log store (ring buffer)', () => {
  const entry = (i: number, level: LogEntry['level'] = 'info') => makeEntry(level, 'test', `event ${String(i)}`, { i }, i);

  it('persists info/warn/error, skips debug, oldest first', async () => {
    const db = new Database(DATA_DB_SPEC, new IDBFactory());
    const sink = logStoreSink(db);
    await sink(entry(1, 'debug'));
    await sink(entry(2, 'info'));
    await sink(entry(3, 'error'));
    expect((await readLog(db)).map((e) => e.message)).toEqual(['event 2', 'event 3']);
  });

  it('keeps only the newest `max` entries', async () => {
    const db = new Database(DATA_DB_SPEC, new IDBFactory());
    const sink = logStoreSink(db, 5);
    for (let i = 0; i < 8; i++) await sink(entry(i));
    expect((await readLog(db)).map((e) => e.ts)).toEqual([3, 4, 5, 6, 7]);
  });

  it('export re-redacts entries written by an older, looser version', async () => {
    const db = new Database(DATA_DB_SPEC, new IDBFactory());
    await db.transaction(LOG_STORE, 'readwrite', (tx) =>
      promisify(tx.objectStore(LOG_STORE).add({ schemaVersion: LOG_RECORD.version, value: { ts: 1, level: 'warn', scope: 'old', message: 'leaked ada@example.test', data: { apiKey: SECRETS.live } } })),
    );
    const out = await exportLog(db, '1.2.3', new Date('2026-12-13T00:00:00Z'));
    expect(out).toMatchObject({ format: 'autojobmatch-debug-log', formatVersion: 1, extensionVersion: '1.2.3', exportedAt: '2026-12-13T00:00:00.000Z' });
    expect(JSON.stringify(out)).not.toMatch(/ada@example|sk-live/);
  });

  it('clears', async () => {
    const db = new Database(DATA_DB_SPEC, new IDBFactory());
    await logStoreSink(db)(entry(1));
    await clearLog(db);
    expect(await readLog(db)).toEqual([]);
  });

  it('data database v2 → v3 adds the log store and keeps the others', async () => {
    const idb = new IDBFactory();
    (await openDatabase(idb, { ...DATA_DB_SPEC, version: 2 })).close();
    const db = await openDatabase(idb, { ...DATA_DB_SPEC, version: 3 });
    expect([...db.objectStoreNames].sort()).toEqual(['analysisCache', 'kv', 'log', 'notes']);
    db.close();
  });
});
