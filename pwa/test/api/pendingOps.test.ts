import { describe, test, expect } from 'vitest';
import { parsePendingOp, parseStoredPendingOp } from '../../src/api/pendingOps';

const BASE = { created_at: '2026-06-18T12:00:00.000Z', attempts: 0 };
const CMD = { ...BASE, op: 'command', commandId: 'c_abc001', intent: { kind: 'task.reopen', id: 't_abc001' }, base: 1 };

describe('parsePendingOp & parseStoredPendingOp', () => {
  test('accepts a valid command op with or without id/sent', () => {
    expect(parsePendingOp(CMD).ok).toBe(true);
    expect(parsePendingOp({ ...CMD, id: 7, sent: { contractVersion: 2 } }).ok).toBe(true);
    expect(parseStoredPendingOp({ ...CMD, id: 7 }).ok).toBe(true);
  });

  test('parseStoredPendingOp requires a numeric id', () => {
    expect(parseStoredPendingOp(CMD).ok).toBe(false);
    expect(parseStoredPendingOp({ ...CMD, id: '7' }).ok).toBe(false);
  });

  test('rejects retired legacy REST ops and malformed command intents', () => {
    expect(parsePendingOp({ ...BASE, op: 'task.create', localId: 't_1', body: { title: 'Hi' } }).ok).toBe(false);
    expect(parsePendingOp({ ...BASE, op: 'task.update', taskId: 't_1', body: { title: 'Hi' } }).ok).toBe(false);
    expect(parsePendingOp({ ...BASE, op: 'command', commandId: 'c_1', intent: { kind: 'bogus' }, base: 1 }).ok).toBe(false);
    expect(parsePendingOp(null).ok).toBe(false);
  });
});
