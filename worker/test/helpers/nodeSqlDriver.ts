import { DatabaseSync } from 'node:sqlite';
import { bindParams, type SqlDriver } from '../../src/workspace/sqlDriver';

/**
 * Node `node:sqlite` implementation of `SqlDriver` for fast unit tests.
 * Never import this module from Worker runtime entrypoints (`index.ts`, `WorkspaceDO.ts`).
 */
export class NodeSqlDriver implements SqlDriver {
  private txDepth = 0;

  constructor(readonly db: DatabaseSync = new DatabaseSync(':memory:')) {
    this.db.exec('PRAGMA foreign_keys = ON');
  }

  exec<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row[] {
    const rows = this.db.prepare(query).all(...(bindParams(params) as never[])) as Record<string, unknown>[];
    // node:sqlite returns null-prototype objects; shallow-clone so standard deep equality matches.
    return rows.map(row => ({ ...row }) as Row);
  }

  first<Row extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...params: unknown[]
  ): Row | null {
    const row = this.db.prepare(query).get(...(bindParams(params) as never[])) as Record<string, unknown> | undefined;
    return row ? ({ ...row } as Row) : null;
  }

  run(query: string, ...params: unknown[]): { rowsWritten: number } {
    const result = this.db.prepare(query).run(...(bindParams(params) as never[]));
    return { rowsWritten: Number(result.changes) };
  }

  transactionSync<T>(fn: () => T): T {
    if (this.txDepth === 0) {
      this.txDepth = 1;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      } finally {
        this.txDepth = 0;
      }
    }
    const savepoint = `sp_${this.txDepth++}`;
    this.db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = fn();
      this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    } finally {
      this.txDepth--;
    }
  }
}
