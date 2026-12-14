/**
 * Synchronous SQLite abstraction shared between Cloudflare Durable Object
 * storage (`DoSqlDriver`) and local Node tests (`NodeSqlDriver`).
 *
 * Workers-safe: must never import `node:*` modules.
 */
export interface SqlDriver {
  exec<Row extends object = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[];
  first<Row extends object = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row | null;
  run(query: string, ...params: unknown[]): { rowsWritten: number };
  transactionSync<T>(fn: () => T): T;
}

/**
 * Durable Object SQLite rejects a statement with more than 100 bound parameters ("too many SQL
 * variables"), so `IN (...)` lists over caller-sized id sets are queried in chunks of this size.
 */
export const IN_LIST_CHUNK = 80;

/** Runs `query(chunk)` over `ids` in slices of at most IN_LIST_CHUNK and concatenates the rows. */
export function chunkedIn<Row>(ids: readonly string[], query: (chunk: readonly string[], placeholders: string) => Row[]): Row[] {
  const rows: Row[] = [];
  for (let at = 0; at < ids.length; at += IN_LIST_CHUNK) {
    const chunk = ids.slice(at, at + IN_LIST_CHUNK);
    rows.push(...query(chunk, chunk.map(() => '?').join(',')));
  }
  return rows;
}

/** SQLite bind() rejects JS booleans outright; convert them to 1 / 0. */
export function bindParams(params: unknown[]): unknown[] {
  return params.map(value => (typeof value === 'boolean' ? (value ? 1 : 0) : value));
}

export class DoSqlDriver implements SqlDriver {
  constructor(private readonly storage: DurableObjectStorage) {}

  exec<Row extends object = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[] {
    return this.storage.sql.exec(query, ...bindParams(params)).toArray() as Row[];
  }

  first<Row extends object = Record<string, unknown>>(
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
