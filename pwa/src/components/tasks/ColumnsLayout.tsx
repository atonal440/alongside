import { useState, type DragEvent } from 'react';
import { archivedBy } from '@shared/readiness';
import { useAppState } from '../../hooks/useAppState';
import { formatDay, projectColumns, shiftDay, todayKey, WEEK_DAYS, type BoardFilter, type BoardItem, type Bucket, type DayKey } from '../../domain/board';
import { DRAG_TYPE, TaskRow } from './TaskRow';
import type { LayoutProps, TaskActions } from './types';
import type { Task } from '../../types';

/** Part of a column. A section with `place`, which makes a dropped task belong there, takes drops. */
interface Section {
  key: string;
  label: string;
  place?: (task: Task) => void;
  late?: boolean;
  items: BoardItem[];
}

interface Column {
  key: string;
  title: string;
  sections: Section[];
}

function dateColumns(items: BoardItem[], nowIso: string, actions: TaskActions): Column[] {
  const today = todayKey(nowIso);
  const inBucket = (bucket: Bucket) => items.filter(item => item.bucket === bucket);
  const filled = (section: Section) => section.items.length > 0;
  const onDay = (day: DayKey | null) => (task: Task) => actions.moveToDay(task, day);
  const week = inBucket('week');
  return [
    {
      key: 'today',
      title: 'Today',
      sections: [
        ...[{ key: 'overdue', label: 'Overdue', place: onDay(today), late: true, items: inBucket('overdue') }].filter(filled),
        { key: 'due', label: 'Due today', place: onDay(today), items: inBucket('today') },
      ],
    },
    {
      key: 'week',
      title: 'This week',
      // Every day shows, even an empty one, so a card can be dropped on it.
      sections: Array.from({ length: WEEK_DAYS }, (_, i) => {
        const day = shiftDay(today, i + 1);
        return { key: day, label: i === 0 ? 'Tomorrow' : formatDay(day, 'weekdayDate'), place: onDay(day), items: week.filter(item => item.day === day) };
      }),
    },
    { key: 'later', title: 'Later', sections: [{ key: 'later', label: 'After this week', place: onDay(shiftDay(today, WEEK_DAYS + 1)), items: inBucket('later') }] },
    {
      key: 'undated',
      title: 'No date',
      sections: [
        { key: 'open', label: 'Open', place: onDay(null), items: inBucket('undated') },
        ...[
          { key: 'deferred', label: 'Deferred', place: (task: Task) => actions.defer(task.id), items: inBucket('deferred') },
          { key: 'someday', label: 'Someday', place: (task: Task) => actions.putInSomeday(task.id), items: inBucket('someday') },
        ].filter(filled),
      ],
    },
  ];
}

function columnsByProject(items: BoardItem[], tasks: readonly Task[], filter: BoardFilter, actions: TaskActions): Column[] {
  const archived = archivedBy(filter.projects);
  return projectColumns(items, tasks, filter).map(column => ({
    key: column.projectId ?? '',
    title: column.title,
    sections: column.sections.map((section, i) => ({
      key: section.projectId ?? '',
      label: i === 0 ? 'No subproject' : section.title,
      ...(archived.has(section.projectId ?? '') ? {} : { place: (task: Task) => actions.moveToProject(task, section.projectId) }),
      items: section.items,
    })),
  }));
}

/**
 * Columns by time or by project. Cards drag between them to change when they are due, or which project they are in;
 * when the columns don't fit, as on a phone, they swipe sideways.
 */
export function ColumnsLayout({ items, done, filter, whole, grouping, nowIso, cursorId, actions }: LayoutProps) {
  const { state: { tasks } } = useAppState();
  const byProject = grouping === 'project';
  // Tasks can't be moved between archived projects.
  const archived = byProject ? archivedBy(filter.projects) : null;
  const [over, setOver] = useState<string | null>(null);

  function onDragOver(event: DragEvent, key: string, section: Section) {
    if (!section.place || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    setOver(key);
  }

  function onDrop(event: DragEvent, section: Section) {
    event.preventDefault();
    setOver(null);
    const id = event.dataTransfer.getData(DRAG_TYPE);
    // Putting a card back where it was changes nothing.
    if (section.items.some(item => item.task.id === id)) return;
    const task = items.find(item => item.task.id === id)?.task;
    if (task) section.place?.(task);
  }

  const columns = byProject ? columnsByProject(items, tasks, filter, actions) : dateColumns(items, nowIso, actions);
  // Finishing a task takes its check, not a drag.
  const finished: Column[] = whole && done.length > 0 ? [{ key: 'done', title: 'Done', sections: [{ key: 'done', label: 'Done', items: done }] }] : [];
  return (
    <div className={`columns${byProject ? ' by-project' : ''}`}>
      {[...columns, ...finished].map(column => (
        <section key={column.key} className="column" aria-label={column.title}>
          <h2 className="column-title">
            {column.title}
            <span>{column.sections.reduce((sum, section) => sum + section.items.length, 0)}</span>
          </h2>
          <div className="column-scroll">
            {column.sections.map(section => {
              const key = `${column.key}/${section.key}`;
              return (
                <div
                  key={key}
                  className={`column-section${over === key ? ' over' : ''}`}
                  role="group"
                  aria-label={section.label}
                  onDragOver={event => onDragOver(event, key, section)}
                  onDragLeave={() => setOver(null)}
                  onDrop={event => onDrop(event, section)}
                >
                  {column.sections.length > 1 && <h3 className={`section-label${section.late ? ' late' : ''}`}>{section.label}</h3>}
                  {section.items.map(item => (
                    <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} variant="card" showDeferral={byProject}
                      // A step stays in its parent's project.
                      draggable={item.task.status !== 'pending' ? false : byProject ? !archived?.has(item.task.project_id ?? '') && !item.task.parent_id : true} />
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
