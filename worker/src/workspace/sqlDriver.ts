/** Values that SQLite accepts directly as bound parameters or returns in result rows. */
export type SqlValue = string | number | Uint8Array | null;
export type SqlRow = Record<string, SqlValue>;

/**
 * Synchronous SQLite abstraction shared between Cloudflare Durable Object
 * storage (`DoSqlDriver`) and local Node tests (`NodeSqlDriver`).
 *
 * Raw `exec`/`first` intentionally return unvalidated `SqlRow` records with no
 * generic row parameter so callers cannot bypass runtime schema decoding.
 * Use `db.ts` (`queryRows`, `queryFirst`, `queryOne`) or `tables.ts` codecs.
 *
 * Workers-safe: must never import `node:*` modules.
 */
export interface SqlDriver {
  exec(query: string, ...params: readonly SqlValue[]): SqlRow[];
  first(query: string, ...params: readonly SqlValue[]): SqlRow | null;
  run(query: string, ...params: readonly SqlValue[]): { rowsWritten: number };
  transactionSync<T>(fn: () => T): T;
}

/**
 * Durable Object SQLite rejects a statement with more than 100 bound parameters ("too many SQL
 * variables"), so `IN (...)` lists over caller-sized id sets are queried in chunks of this size.
 */
export const IN_LIST_CHUNK = 80;

/** Runs `query(chunk)` over `ids` in slices of at most IN_LIST_CHUNK and concatenates the rows. */
export function chunkedIn<Row, Id extends string = string>(
  ids: readonly Id[],
  query: (chunk: readonly Id[], placeholders: string) => Row[],
): Row[] {
  const rows: Row[] = [];
  for (let at = 0; at < ids.length; at += IN_LIST_CHUNK) {
    const chunk = ids.slice(at, at + IN_LIST_CHUNK);
    rows.push(...query(chunk, chunk.map(() => '?').join(',')));
  }
  return rows;
}

export class DoSqlDriver implements SqlDriver {
  constructor(private readonly storage: DurableObjectStorage) {}

  exec(query: string, ...params: readonly SqlValue[]): SqlRow[] {
    return this.storage.sql.exec(query, ...params).toArray() as SqlRow[];
  }

  first(query: string, ...params: readonly SqlValue[]): SqlRow | null {
    return this.exec(query, ...params)[0] ?? null;
  }

  run(query: string, ...params: readonly SqlValue[]): { rowsWritten: number } {
    const cursor = this.storage.sql.exec(query, ...params);
    cursor.toArray();
    return { rowsWritten: cursor.rowsWritten };
  }

  transactionSync<T>(fn: () => T): T {
    // DurableObjectStorage.transactionSync natively nests via implicit savepoints in workerd.
    return this.storage.transactionSync(fn);
  }
}
