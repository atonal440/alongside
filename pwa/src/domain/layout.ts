/** How the task view is arranged. Kept per device in localStorage; nothing syncs. */
export const TASK_LAYOUTS = ['outline', 'columns', 'timeline'] as const;
export type TaskLayout = (typeof TASK_LAYOUTS)[number];

export const LAYOUT_STORAGE_KEY = 'alongside_layout';
export const DEFAULT_LAYOUT: TaskLayout = 'outline';

export const LAYOUT_LABELS: Record<TaskLayout, { title: string; hint: string }> = {
  outline: { title: 'Outline', hint: 'One line per task, details beside it' },
  columns: { title: 'Columns', hint: 'Today, this week, later, no date' },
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

/** Which tasks the outline lists. */
export type OutlineScope = 'open' | 'today' | 'deferred' | 'done';
