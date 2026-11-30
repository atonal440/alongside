/**
 * Synchronous SQLite abstraction shared between Cloudflare Durable Object
 * storage (`DoSqlDriver`) and local Node tests (`NodeSqlDriver`).
 *
 * Workers-safe: must never import `node:*` modules.
 */
export interface SqlDriver {
  exec<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[];
  first<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row | null;
  run(query: string, ...params: unknown[]): { rowsWritten: number };
  transactionSync<T>(fn: () => T): T;
}

/** SQLite bind() rejects JS booleans outright; convert them to 1 / 0. */
export function bindParams(params: unknown[]): unknown[] {
  return params.map(value => (typeof value === 'boolean' ? (value ? 1 : 0) : value));
}

export class DoSqlDriver implements SqlDriver {
  constructor(private readonly storage: DurableObjectStorage) {}

  exec<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[] {
    return this.storage.sql.exec(query, ...bindParams(params)).toArray() as Row[];
  }

  first<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row | null {
    return this.exec<Row>(query, ...params)[0] ?? null;
  }

  run(query: string, ...params: unknown[]): { rowsWritten: number } {
    const cursor = this.storage.sql.exec(query, ...bindParams(params));
    cursor.toArray();
    return { rowsWritten: cursor.rowsWritten };
  }

  transactionSync<T>(fn: () => T): T {
    // DurableObjectStorage.transactionSync natively nests via implicit savepoints in workerd.
    return this.storage.transactionSync(fn);
  }
}
