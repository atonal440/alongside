/**
 * Client protocol negotiation. A browser client announces itself on every request with
 * `X-Alongside-Client: <name>/<protocol>`. The server refuses *writes* from a browser that
 * announces nothing or an older protocol, because such a client predates the canonical
 * command/sync contract and could overwrite fields it does not understand.
 */
export const CLIENT_HEADER = 'X-Alongside-Client';
/** The protocol this build of the PWA speaks. */
/**
 * 3 = parses command-kind action-log names (see docs/plans/mcp-surface.md).
 * 4 = parses the task.dates.set action name and the available_from/deadline task columns.
 * 5 = parses the task.parent.set action name and the parent_id/position task columns.
 * 6 = parses the duty.* action names (duty commands record them in the feed).
 * 7 = parses the task.due.set action name.
 * 8 = parses reminder sync entities and the reminder.* action names.
 * 9 = parses tag and filter sync entities, project parents, task and duty priority, estimate and tags, and
 *     the action names project.parent.set, task.priority.set, task.estimate.set, task.tags.set, tag.* and filter.*.
 * 10 = parses project rows without notes and kickoff_note.
 * 11 = parses duty rows with steps, lead_days, overlap, after_done and remind.
 */
export const CLIENT_PROTOCOL = 11;
/**
 * Oldest browser-client protocol still allowed to write. The reply to a write carries whole rows, so raise it
 * when a row gains a field older builds refuse, or loses one they need: they would treat an applied change as a broken reply and drop
 * it, while a refusal keeps it queued until the page is reloaded. 11 = duty rows with steps and the fields beside them.
 */
export const MIN_WRITE_PROTOCOL = 11;
/**
 * Oldest browser-client protocol allowed to read the sync feed (snapshot and delta). Protocol 3
 * parses command-kind action-log names, and protocol 4 the task.dates.set name, protocol 5 the task.parent.set name, protocol 6 the duty.* names, protocol 7 the task.due.set name, protocol 8 reminder rows and the reminder.* names, protocol 9 tag and filter rows and duty rows with priority, estimate and tags, protocol 10 project rows without notes, protocol 11 duty rows with steps and the fields beside them; older builds would reject a feed page that contains one
 * and fail every pull, so they are told to reload before the worker writes such a row.
 */
export const MIN_SYNC_READ_PROTOCOL = 11;
export const UPGRADE_REQUIRED_STATUS = 426;

export interface ClientAnnouncement { name: string; protocol: number }

export function parseClientAnnouncement(value: string | null): ClientAnnouncement | null {
  const match = /^([a-z][a-z0-9-]{0,31})\/([0-9]{1,6})$/.exec(value ?? '');
  return match ? { name: match[1]!, protocol: Number(match[2]) } : null;
}

export const formatClientAnnouncement = (name: string, protocol: number): string => `${name}/${protocol}`;
