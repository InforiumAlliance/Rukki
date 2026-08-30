export class IdempotencyConflictError extends Error {
  constructor(public readonly key: string) {
    super(`Idempotency key ${key} replayed with a different request payload`);
    this.name = "IdempotencyConflictError";
  }
}

export interface IdempotentRecord<R> {
  key: string;
  requestHash: string;
  result: R | null;
  createdAt: number;
  expiresAt: number;
}

export interface IdempotencyStore {
  get<R>(key: string): Promise<IdempotentRecord<R> | null>;
  put<R>(record: IdempotentRecord<R>): Promise<void>;
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private map = new Map<string, IdempotentRecord<unknown>>();

  async get<R>(key: string): Promise<IdempotentRecord<R> | null> {
    const rec = this.map.get(key) as IdempotentRecord<R> | undefined;
    if (!rec) return null;
    if (rec.expiresAt < Date.now()) {
      this.map.delete(key);
      return null;
    }
    return rec;
  }

  async put<R>(record: IdempotentRecord<R>): Promise<void> {
    this.map.set(record.key, record as IdempotentRecord<unknown>);
  }
}

export type ReplayOutcome<R> =
  | { kind: "fresh"; complete: (result: R) => Promise<void> }
  | { kind: "replayed"; result: R };

async function completeFirstWins<R>(
  store: IdempotencyStore,
  key: string,
  requestHash: string,
  ttlMs: number,
  result: R,
): Promise<void> {
  const rec = await store.get<R>(key);
  if (rec && rec.result !== null) return;
  await store.put<R>({ key, requestHash, result, createdAt: rec?.createdAt ?? Date.now(), expiresAt: Date.now() + ttlMs });
}

export async function beginIdempotentOperation<R>(
  store: IdempotencyStore,
  key: string,
  requestHash: string,
  ttlMs = 24 * 3600_000,
): Promise<ReplayOutcome<R>> {
  const existing = await store.get<R>(key);
  if (existing) {
    if (existing.requestHash !== requestHash) throw new IdempotencyConflictError(key);
    if (existing.result !== null) return { kind: "replayed", result: existing.result };
    return {
      kind: "fresh",
      complete: (result) => completeFirstWins(store, key, requestHash, ttlMs, result),
    };
  }
  await store.put<R>({ key, requestHash, result: null, createdAt: Date.now(), expiresAt: Date.now() + ttlMs });
  return {
    kind: "fresh",
    complete: (result) => completeFirstWins(store, key, requestHash, ttlMs, result),
  };
}
