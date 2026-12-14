// Canonical row types shared across Worker, PWA, and sync wire contracts.
// Runtime SQLite DDL lives in worker/src/workspace/migrations/index.ts.

export interface Project {
  id: string;
  title: string;
  notes: string | null;
  kickoff_note: string | null;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
}

export interface Duty {
  id: string;
  title: string;
  notes: string | null;
  kickoff_note: string | null;
  task_type: 'action' | 'plan';
  project_id: string | null;
  rrule: string;
  dtstart: string;
  timezone: string | null;
  status: 'active' | 'paused' | 'ended';
  catch_up: 'next' | 'all';
  last_spawned_at: string | null;
  next_occurrence_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Task {
  id: string;
  title: string;
  notes: string | null;
  status: 'pending' | 'done';
  due_date: string | null;
  due_all_day: boolean | null;
  recurrence: string | null;
  created_at: string;
  updated_at: string;
  defer_until: string | null;
  defer_kind: 'none' | 'until' | 'someday';
  task_type: 'action' | 'plan';
  project_id: string | null;
  kickoff_note: string | null;
  session_log: string | null;
  focused_until: string | null;
  duty_id: string | null;
  occurrence_at: string | null;
  available_from: string | null;
  deadline: string | null;
  parent_id: string | null;
  position: number | null;
}

export interface TaskLink {
  from_task_id: string;
  to_task_id: string;
  link_type: 'blocks' | 'related';
}

export interface ActionLog {
  id: number;
  tool_name: string;
  task_id: string | null;
  duty_id: string | null;
  title: string;
  detail: string | null;
  created_at: string;
}

export interface Reminder {
  id: string;
  title: string | null;
  notes: string | null;
  task_id: string | null;
  trigger_json: string;
  status: 'active' | 'paused' | 'acknowledged' | 'cancelled';
  past_due: 'send_now' | 'inbox_only' | 'skip';
  expires_after_minutes: number;
  snoozed_until: string | null;
  snoozed_fire_at: string | null;
  created_at: string;
  updated_at: string;
}
