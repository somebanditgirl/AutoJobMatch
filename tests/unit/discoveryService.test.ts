import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { discoveryService, DISCOVERY_PERIOD_MINUTES, MIN_RUN_GAP_MS, STALE_RUN_MS } from '../../src/background/discovery/discoveryService';
import { Database, openDatabase, promisify } from '../../src/storage/db';
import { DATA_DB_SPEC, JOB_SOURCES_STORE, JOBS_STORE, KV_STORE } from '../../src/storage/dataDb';
import { jobStore } from '../../src/storage/jobStore';

const leverJob = (id: string, title = `Engineer ${id}`) => ({ id, text: title, hostedUrl: `https://jobs.lever.co/acme/${id}`, categories: { location: 'Remote' } });

function reply(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function setup(opts: { granted?: boolean } = {}) {
  let t = 1_000_000;
  const db = new Database(DATA_DB_SPEC, new IDBFactory());
  const store = jobStore(db);
  const routes = new Map<string, () => Response | Promise<Response>>();
  const fetch = vi.fn((...args: [url: string, init: RequestInit]) => {
    const r = routes.get(args[0]);
    return r ? Promise.resolve(r()) : Promise.resolve(new Response('', { status: 404 }));
  });
  const hasPermission = vi.fn(() => Promise.resolve(opts.granted ?? true));
  const sleep = vi.fn(() => Promise.resolve());
  const log = { info: vi.fn(), warn: vi.fn() };
  const svc = discoveryService({ db, store, fetch, hasPermission, now: () => t, sleep, log });
  return { db, store, svc, fetch, routes, hasPermission, sleep, log, clock: { get: () => t, add: (ms: number) => { t += ms; } } };
}

const LEVER_URL = 'https://api.lever.co/v0/postings/acme?mode=json';

describe('data database v6', () => {
  it('upgrading from v5 adds the discovery stores and keeps data', async () => {
    const idb = new IDBFactory();
    const v5 = await openDatabase(idb, { ...DATA_DB_SPEC, version: 5 });
    await promisify(v5.transaction(KV_STORE, 'readwrite').objectStore(KV_STORE).put({ schemaVersion: 1, value: 3 }, 'x'));
    v5.close();
    const v6 = await openDatabase(idb, DATA_DB_SPEC);
    expect(v6.version).toBe(6);
    expect([...v6.objectStoreNames]).toEqual(expect.arrayContaining([JOB_SOURCES_STORE, JOBS_STORE]));
    expect([...v6.transaction(JOBS_STORE).objectStore(JOBS_STORE).indexNames].sort()).toEqual(['byFirstSeen', 'bySource']);
    expect(await promisify(v6.transaction(KV_STORE).objectStore(KV_STORE).get('x'))).toEqual({ schemaVersion: 1, value: 3 });
    v6.close();
  });
});

describe('discovery: boards', () => {
  it('adds a board from a careers URL and checks it at once, without cookies or redirects', async () => {
    const { svc, routes, fetch } = setup();
    routes.set(LEVER_URL, () => reply([leverJob('1'), leverJob('2')]));
    const r = await svc.addSource({ url: 'https://jobs.lever.co/acme', label: 'Acme' });
    expect(r.source).toMatchObject({ id: 'lever:acme', ats: 'lever', board: 'acme', label: 'Acme', enabled: true });
    expect(r.lastRun).toMatchObject({ ok: true, found: 2, added: 2, closed: 0 });
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
    const view = await svc.view();
    expect(view.jobs.map((j) => [j.title, j.company])).toEqual(expect.arrayContaining([['Engineer 1', 'Acme'], ['Engineer 2', 'Acme']]));
    expect(view.sources[0]?.lastRun?.ok).toBe(true);
  });

  it('refuses URLs that are not a supported board', async () => {
    const { svc, fetch } = setup();
    await expect(svc.addSource({ url: 'https://www.linkedin.com/company/acme', label: '' })).rejects.toThrow(/Greenhouse, Lever or Ashby/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not fetch without the host permission', async () => {
    const { svc, fetch, hasPermission } = setup({ granted: false });
    const r = await svc.addSource({ url: 'jobs.ashbyhq.com/acme', label: 'Acme' });
    expect(hasPermission).toHaveBeenCalledWith('https://api.ashbyhq.com/*');
    expect(r.lastRun).toMatchObject({ ok: false });
    expect(r.lastRun.error).toMatch(/permission to read api\.ashbyhq\.com/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports a missing board, a bad reply and a network failure plainly', async () => {
    const { svc, routes } = setup();
    expect((await svc.addSource({ url: 'jobs.lever.co/nobody', label: '' })).lastRun.error).toMatch(/Board not found/);
    routes.set('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true', () => reply({ unexpected: true }));
    expect((await svc.addSource({ url: 'boards.greenhouse.io/acme', label: '' })).lastRun.error).toMatch(/expected format/);
    routes.set(LEVER_URL, () => Promise.reject(new TypeError('Failed to fetch')));
    expect((await svc.addSource({ url: 'jobs.lever.co/acme', label: '' })).lastRun.error).toMatch(/Could not reach/);
  });

  it('closes postings that disappear, and removing a board removes its jobs', async () => {
    const { svc, routes, store } = setup();
    routes.set(LEVER_URL, () => reply([leverJob('1'), leverJob('2')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: 'Acme' });
    routes.set(LEVER_URL, () => reply([leverJob('2')]));
    const run = await svc.runAll({ force: true });
    expect(run).toMatchObject({ status: 'done', boards: 1, added: 0, closed: 1 });
    expect((await store.jobs.get('lever:acme:1'))?.closedAt).not.toBeNull();
    expect(await svc.removeSource('lever:acme')).toBe(2);
    expect(await store.jobs.count()).toBe(0);
  });

  it('backs off after a 429, honoring Retry-After, then skips the board while blocked', async () => {
    const { svc, routes, fetch, clock } = setup();
    routes.set(LEVER_URL, () => reply({}, 429, { 'retry-after': '3600' }));
    const first = await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    expect(first.lastRun.error).toMatch(/busy \(HTTP 429\)/);
    clock.add(MIN_RUN_GAP_MS);
    const again = await svc.runAll({ force: true });
    expect(again.failed).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    clock.add(3_600_000);
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    expect((await svc.runAll({ force: true })).added).toBe(1);
  });

  it('spaces requests to one host by sleeping briefly', async () => {
    const { svc, routes, sleep } = setup();
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    routes.set('https://api.lever.co/v0/postings/other?mode=json', () => reply([leverJob('9')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    await svc.addSource({ url: 'jobs.lever.co/other', label: '' });
    expect(sleep).toHaveBeenCalledWith(5_000);
  });

  it('skips turned-off boards', async () => {
    const { svc, routes, fetch } = setup();
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    await svc.setEnabled('lever:acme', false);
    expect((await svc.runAll({ force: true })).boards).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('discovery: runs (P3.1)', () => {
  it('skips an unforced run soon after the last, and a second run while one is in progress', async () => {
    const { svc, routes, clock } = setup();
    let release: () => void = () => undefined;
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    await svc.runAll({ force: true });
    expect((await svc.runAll()).status).toBe('skipped');

    routes.set(LEVER_URL, () => new Promise<Response>((r) => { release = () => { r(reply([])); }; }));
    clock.add(MIN_RUN_GAP_MS);
    const first = svc.runAll();
    await vi.waitFor(async () => { expect((await svc.view()).running).toBe(true); });
    expect((await svc.runAll({ force: true })).status).toBe('busy');
    release();
    expect((await first).status).toBe('done');
    expect((await svc.view()).running).toBe(false);
  });

  it('replaces a run left `running` by a killed worker once it is stale', async () => {
    const { svc, db, routes, clock, fetch } = setup();
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    await db.transaction(KV_STORE, 'readwrite', (tx) =>
      promisify(tx.objectStore(KV_STORE).put({ schemaVersion: 1, value: { running: true, startedAt: clock.get(), finishedAt: null, pace: {} } }, 'discoveryState')),
    );
    expect((await svc.runAll({ force: true })).status).toBe('busy');
    clock.add(STALE_RUN_MS + 1);
    expect((await svc.runAll({ force: true })).status).toBe('done');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('catches up once at startup when the schedule was missed', async () => {
    const { svc, routes, clock, fetch } = setup();
    expect(await svc.catchUp()).toBeNull(); // no boards
    routes.set(LEVER_URL, () => reply([leverJob('1')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: '' });
    expect((await svc.catchUp())?.status).toBe('done'); // never ran a full run
    expect(await svc.catchUp()).toBeNull(); // just ran
    clock.add(DISCOVERY_PERIOD_MINUTES * 60_000);
    expect((await svc.catchUp())?.status).toBe('done');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('discovery: manual capture', () => {
  it('stores a saved job with sanitized text, and refreshes it on a second save', async () => {
    const { svc, store } = setup();
    const job = await svc.capture({ title: ' Staff  Engineer ', company: 'Acme', location: 'Remote', url: 'https://www.linkedin.com/jobs/view/123/?trk=x&utm_source=y', description: '<p>Do things</p><script>x()</script>' });
    expect(job).toMatchObject({ origin: 'manual', sourceId: null, title: 'Staff Engineer', url: 'https://www.linkedin.com/jobs/view/123/?trk=x', workplace: 'remote', description: 'Do things' });
    const again = await svc.capture({ title: 'Staff Engineer', company: 'Acme', url: 'https://www.linkedin.com/jobs/view/123/?trk=x' });
    expect(again?.id).toBe(job?.id);
    expect(await store.jobs.count()).toBe(1);
  });

  it('ignores non-http pages and untitled jobs, and links a duplicate of a board job', async () => {
    const { svc, routes } = setup();
    expect(await svc.capture({ title: 'X', url: 'chrome://settings' })).toBeNull();
    expect(await svc.capture({ title: '', url: 'https://x.com/j' })).toBeNull();
    routes.set(LEVER_URL, () => reply([leverJob('1', 'Backend Engineer')]));
    await svc.addSource({ url: 'jobs.lever.co/acme', label: 'Acme' });
    const dup = await svc.capture({ title: 'Backend Engineer', company: 'Acme', location: 'Remote', url: 'https://acme.com/careers/backend' });
    expect(dup?.duplicateOf).toBe('lever:acme:1');
    expect((await svc.view()).jobs.map((j) => j.id)).toEqual(['lever:acme:1']);
  });
});
