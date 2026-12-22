/**
 * The typed marks in quick-add text: `#project`, `@tag`, `!high` and `~30m`. They are explicit, so unlike dates nothing
 * is guessed. `readMarks` runs before the date parser, which then reads what is left. `quickadd-mark-cases.json` next to
 * this file is its spec and is also run by the Android app's port (`QuickAddMarks.kt`): change both together.
 *
 * - `#` names an existing project. An unknown name stays in the text, because a typo should not create a project.
 * - `@` names a tag. An unknown name is returned in `newTags` for the caller to create.
 * - `!low`, `!normal`, `!high` and `!urgent` set the priority; so do `!!` (high) and `!!!` (urgent) standing alone.
 * - `~45m`, `~2h`, `~1h30m` and `~1.5h` set the estimate.
 *
 * A mark starts the text or follows a space, so `C#`, `me@example.com` and `now!!` are left alone. A mark ends before a
 * space or closing punctuation, so `@sam.example`, `@mom's` and `~30m/day` are left alone too. A name with spaces can be
 * typed as it is, with `-` or `_` for the spaces, or run together. Only the first project, priority and estimate count.
 */
import type { Priority } from '../parse/enums';
import { ESTIMATE_MINUTES_MAX, TAG_TITLE_MAX, TASK_TAGS_MAX } from '../wire/rows';

export interface MarkNames<P extends string = string, T extends string = string> {
  /** Projects that may be chosen; leave out hidden ones. */
  projects: readonly { id: P; title: string }[];
  tags: readonly { id: T; title: string }[];
}

export interface QuickAddMarks<P extends string = string, T extends string = string> {
  projectId: P | null;
  /** Existing tags, in the order typed. */
  tagIds: T[];
  /** Titles of tags that do not exist yet, as typed. */
  newTags: string[];
  priority: Priority | null;
  estimateMinutes: number | null;
  /** The text without the marks that were understood. */
  rest: string;
}

/** The word goes on, directly or after punctuation: `home` does not end inside `homework`, `home-office` or `home's`. */
const wordGoesOn = /^[^\s\p{L}\p{N}]*[\p{L}\p{M}\p{N}]/u;
const newTagName = /^\p{L}[\p{L}\p{M}\p{N}]*(?:[-_][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/u;
const priorityMark = /^!(?:(low|normal|high|urgent)|(!{1,2})(?=\s|$))/iu;
const estimateMark = /^~(?:(\d{1,4}(?:\.\d{1,2})?)\s?h(?:ours?|rs?)?(?:\s?(\d{1,2})\s?m(?:in(?:ute)?s?)?)?|(\d{1,5})\s?m(?:in(?:ute)?s?)?)(?![^\s\p{L}\p{N}]*[\p{L}\p{M}\p{N}])/iu;

/** The longest known title typed at `at`, in any of its spellings; of equally long ones, the title typed as it is written. */
function knownName<Id extends string>(text: string, at: number, names: readonly { id: Id; title: string }[]): { id: Id; length: number } | null {
  let best: { id: Id; length: number; asWritten: boolean } | null = null;
  for (const { id, title } of names) {
    const words = title.normalize('NFC').trim().split(/\s+/);
    for (const separator of [' ', '-', '_', '']) {
      const spelling = words.join(separator);
      const length = spelling.length;
      const asWritten = separator === ' ';
      if (length === 0 || (best !== null && (length < best.length || (length === best.length && (best.asWritten || !asWritten))))) continue;
      if (text.slice(at, at + length).toLowerCase() === spelling.toLowerCase() && !wordGoesOn.test(text.slice(at + length))) best = { id, length, asWritten };
    }
  }
  return best;
}

export function readMarks<P extends string, T extends string>(typed: string, names: MarkNames<P, T>): QuickAddMarks<P, T> {
  const text = typed.normalize('NFC');
  const out: QuickAddMarks<P, T> = { projectId: null, tagIds: [], newTags: [], priority: null, estimateMinutes: null, rest: typed };
  let rest = '';
  let at = 0;
  /** Length of the mark understood at `at`, or 0. */
  const take = (): number => {
    const tail = text.slice(at);
    switch (tail[0]) {
      case '#': {
        const project = out.projectId === null ? knownName(text, at + 1, names.projects) : null;
        if (project === null) return 0;
        out.projectId = project.id;
        return project.length + 1;
      }
      case '@': {
        const room = out.tagIds.length + out.newTags.length < TASK_TAGS_MAX;
        const tag = knownName(text, at + 1, names.tags);
        if (tag !== null) {
          if (!out.tagIds.includes(tag.id)) {
            if (!room) return 0;
            out.tagIds.push(tag.id);
          }
          return tag.length + 1;
        }
        const name = newTagName.exec(tail.slice(1))?.[0];
        if (name === undefined || name.length > TAG_TITLE_MAX || wordGoesOn.test(tail.slice(1 + name.length))) return 0;
        if (!out.newTags.some(title => title.toLowerCase() === name.toLowerCase())) {
          if (!room) return 0;
          out.newTags.push(name);
        }
        return name.length + 1;
      }
      case '!': {
        const mark = out.priority === null ? priorityMark.exec(tail) : null;
        if (mark === null || wordGoesOn.test(tail.slice(mark[0].length))) return 0;
        out.priority = mark[1] !== undefined ? (mark[1].toLowerCase() as Priority) : mark[2] === '!' ? 'high' : 'urgent';
        return mark[0].length;
      }
      case '~': {
        const mark = out.estimateMinutes === null ? estimateMark.exec(tail) : null;
        if (mark === null) return 0;
        const minutes = mark[3] !== undefined ? Number(mark[3]) : Math.floor(Number(mark[1]) * 60 + 0.5) + Number(mark[2] ?? 0);
        if (minutes < 1 || minutes > ESTIMATE_MINUTES_MAX) return 0;
        out.estimateMinutes = minutes;
        return mark[0].length;
      }
      default:
        return 0;
    }
  };
  while (at < text.length) {
    const length = at === 0 || /\s/.test(text[at - 1]!) ? take() : 0;
    if (length === 0) rest += text[at++];
    else at += length;
  }
  if (rest !== text) {
    out.rest = rest.replace(/\s+([,.;:!?])(?=\s|$)/g, '$1').replace(/\s+/g, ' ').replace(/^[\s,;:]+|[\s,;:]+$/g, '');
  }
  return out;
}
