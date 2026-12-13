// The service-worker-only accessor for credentials (AGENTS Hard Rule 7, §5.3).
//
// Secrets are read only in the service worker. Every method checks that it
// is running there and throws otherwise, so an extension page or content
// script that imports this by mistake fails loudly instead of reading keys.
// Extension pages get hints ("…abcd") through GET_SETTINGS, never the keys.
import { z } from 'zod';
import type { Database } from '../../storage/db';
import { defineRecord } from '../../storage/record';
import { collection } from '../../storage/repos/collection';
import { CREDENTIALS_STORE, secretsDb } from './secretsDb';

export class SecretsAccessError extends Error {
  constructor() {
    super('Secrets can only be read in the service worker');
    this.name = 'SecretsAccessError';
  }
}

const credentialSchema = z.object({
  provider: z.string().min(1).max(100),
  secret: z.string().min(1).max(10_000),
  updatedAt: z.string(),
});
type Credential = z.infer<typeof credentialSchema>;

export const CREDENTIAL_RECORD = defineRecord({ name: 'credential', version: 1, schema: credentialSchema });

export interface Credentials {
  get(provider: string): Promise<string | undefined>;
  /** Stores a credential; an empty or whitespace-only secret deletes it. */
  set(provider: string, secret: string): Promise<void>;
  /** Stores a credential only if none exists for that provider. */
  setIfAbsent(provider: string, secret: string): Promise<void>;
  delete(provider: string): Promise<void>;
  clear(): Promise<void>;
  /** Provider id → a hint safe to show in the settings page ("…abcd"). */
  hints(): Promise<Record<string, string>>;
}

/** True only in a service worker global scope. */
export function inServiceWorker(): boolean {
  const scope = (globalThis as { ServiceWorkerGlobalScope?: abstract new () => unknown }).ServiceWorkerGlobalScope;
  return typeof scope === 'function' && globalThis instanceof scope;
}

/** "…abcd" for keys long enough that four characters reveal little; "saved" otherwise. */
export function keyHint(secret: string): string {
  return secret.length >= 16 ? `…${secret.slice(-4)}` : 'saved';
}

export function credentialsStore(db: Database = secretsDb(), isServiceWorker: () => boolean = inServiceWorker): Credentials {
  const repo = collection<Credential>(db, { store: CREDENTIALS_STORE, record: CREDENTIAL_RECORD, keyOf: (c) => c.provider });
  const guard = () => {
    if (!isServiceWorker()) throw new SecretsAccessError();
  };
  const put = (provider: string, secret: string) => repo.put({ provider, secret, updatedAt: new Date().toISOString() });

  return {
    get: async (provider) => {
      guard();
      return (await repo.get(provider))?.secret;
    },
    set: async (provider, secret) => {
      guard();
      const trimmed = secret.trim();
      if (trimmed) await put(provider, trimmed);
      else await repo.delete(provider);
    },
    setIfAbsent: async (provider, secret) => {
      guard();
      const trimmed = secret.trim();
      if (trimmed && (await repo.get(provider)) === undefined) await put(provider, trimmed);
    },
    delete: async (provider) => {
      guard();
      await repo.delete(provider);
    },
    clear: async () => {
      guard();
      await repo.clear();
    },
    hints: async () => {
      guard();
      return Object.fromEntries((await repo.getAll()).map((c) => [c.provider, keyHint(c.secret)]));
    },
  };
}
