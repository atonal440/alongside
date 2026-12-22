import type { CommandId, DutyId, FilterId, MintedProjectId, MintedTaskId, ReminderId, TagId } from '@shared/parse';

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export function genId(): MintedTaskId;
export function genId(prefix: 't'): MintedTaskId;
export function genId(prefix: 'p'): MintedProjectId;
export function genId(prefix: 'd'): DutyId;
export function genId(prefix: 'r'): ReminderId;
export function genId(prefix: 'g'): TagId;
export function genId(prefix: 'f'): FilterId;
export function genId(prefix: 'c'): CommandId;
export function genId(prefix = 't'): string {
  let id = `${prefix}_`;
  for (let i = 0; i < 5; i++) id += CHARS[Math.floor(Math.random() * CHARS.length)];
  return id;
}
