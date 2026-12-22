import * as v from 'valibot';
import { parseSchema } from '@shared/parse';

/** How the task view is arranged. Kept per device in localStorage; nothing syncs. */
export const TASK_LAYOUTS = ['outline', 'columns', 'timeline'] as const;
export type TaskLayout = (typeof TASK_LAYOUTS)[number];

export const LAYOUT_STORAGE_KEY = 'alongside_layout';
export const DEFAULT_LAYOUT: TaskLayout = 'outline';

export const LAYOUT_LABELS: Record<TaskLayout, { title: string; hint: string }> = {
  outline: { title: 'Outline', hint: 'One line per task, details beside it' },
  columns: { title: 'Columns', hint: 'Side by side, by date or project' },
  timeline: { title: 'Timeline', hint: 'A day by the hour' },
};

export function parseLayout(raw: string | null): TaskLayout {
  return TASK_LAYOUTS.find(layout => layout === raw) ?? DEFAULT_LAYOUT;
}

export function loadLayout(): TaskLayout {
  try {
    return parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function saveLayout(layout: TaskLayout): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Private mode or a full disk: the layout still applies for this visit.
  }
}

export function nextLayout(layout: TaskLayout): TaskLayout {
  return TASK_LAYOUTS[(TASK_LAYOUTS.indexOf(layout) + 1) % TASK_LAYOUTS.length] ?? DEFAULT_LAYOUT;
}

/** What the outline and the columns are grouped by. The timeline is always by time. */
export type TaskGrouping = 'date' | 'project';
export const GROUPING_STORAGE_KEY = 'alongside_grouping';

export function loadGrouping(): TaskGrouping {
  try {
    return localStorage.getItem(GROUPING_STORAGE_KEY) === 'project' ? 'project' : 'date';
  } catch {
    return 'date';
  }
}

export function saveGrouping(grouping: TaskGrouping): void {
  try {
    localStorage.setItem(GROUPING_STORAGE_KEY, grouping);
  } catch {
    // As for the layout.
  }
}

/** Projects folded shut in the menu, as a JSON list of ids. */
export const FOLDED_STORAGE_KEY = 'alongside_folded_projects';

export function loadFolded(): ReadonlySet<string> {
  try {
    const parsed = parseSchema(v.array(v.string()), JSON.parse(localStorage.getItem(FOLDED_STORAGE_KEY) ?? '[]'));
    return new Set(parsed.ok ? parsed.value : []);
  } catch {
    return new Set();
  }
}

export function saveFolded(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(FOLDED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // As for the layout.
  }
}

/** Which tasks the outline lists. */
export type OutlineScope = 'open' | 'today' | 'deferred' | 'done';
