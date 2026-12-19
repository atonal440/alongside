// Type-level fixtures verifying hardened SqlDriver.
// Each @ts-expect-error line must produce exactly one TS error.
import type { Task } from '@shared/types';
import type { SqlDriver } from '../../src/workspace/sqlDriver';

declare const driver: SqlDriver;

// @ts-expect-error SqlDriver.exec does not accept a generic row type parameter
driver.exec<Task>('SELECT * FROM tasks');

// @ts-expect-error boolean is not assignable to SqlValue
driver.run('UPDATE tasks SET due_all_day = ?', true);
