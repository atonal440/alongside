import type { Task, TaskLink } from '@shared/types';
import { createReadinessIndex, isReadyIndexed, readinessScoreIndexed } from '@shared/readiness';

export function suggestQueue(tasks: Task[], links: TaskLink[] = [], nowIso = new Date().toISOString()): Task[] {
  const index = createReadinessIndex(tasks, links);
  const ready = tasks.filter(t => isReadyIndexed(t, index, nowIso));
  const scores = new Map<string, number>();
  for (const t of ready) scores.set(t.id, readinessScoreIndexed(t, nowIso, index));
  return ready.sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);
}
