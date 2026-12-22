import { useState, type DragEvent } from 'react';
import { dayOf, formatDay, shiftDay, todayKey, WEEK_DAYS, type BoardItem, type Bucket, type DayKey } from '../../domain/board';
import { DRAG_TYPE, TaskRow } from './TaskRow';
import type { LayoutProps } from './types';

/** Part of a column. Every section takes drops: `day` is the date a card gets there, null for none. */
interface Section {
  label: string;
  day: DayKey | null;
  late?: boolean;
  items: BoardItem[];
}

interface Column {
  title: string;
  sections: Section[];
}

function buildColumns(items: BoardItem[], nowIso: string): Column[] {
  const today = todayKey(nowIso);
  const inBucket = (bucket: Bucket) => items.filter(item => item.bucket === bucket);
  const filled = (section: Section) => section.items.length > 0;
  const week = inBucket('week');
  return [
    {
      title: 'Today',
      sections: [
        ...[{ label: 'Overdue', day: today, late: true, items: inBucket('overdue') }].filter(filled),
        { label: 'Due today', day: today, items: inBucket('today') },
      ],
    },
    {
      title: 'This week',
      // Every day shows, even an empty one, so a card can be dropped on it.
      sections: Array.from({ length: WEEK_DAYS }, (_, i) => {
        const day = shiftDay(today, i + 1);
        return { label: i === 0 ? 'Tomorrow' : formatDay(day, 'weekdayDate'), day, items: week.filter(item => dayOf(item.task) === day) };
      }),
    },
    { title: 'Later', sections: [{ label: 'After this week', day: shiftDay(today, WEEK_DAYS + 1), items: inBucket('later') }] },
    {
      title: 'No date',
      sections: [
        { label: 'Open', day: null, items: inBucket('undated') },
        ...[
          { label: 'Deferred', day: null, items: inBucket('deferred') },
          { label: 'Someday', day: null, items: inBucket('someday') },
        ].filter(filled),
      ],
    },
  ];
}

/** Four columns by time. Cards drag between them to change their date; on a phone the columns swipe sideways. */
export function ColumnsLayout({ items, nowIso, cursorId, actions }: LayoutProps) {
  const [over, setOver] = useState<string | null>(null);

  function onDragOver(event: DragEvent, key: string) {
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    setOver(key);
  }

  function onDrop(event: DragEvent, column: Column, section: Section) {
    event.preventDefault();
    setOver(null);
    const id = event.dataTransfer.getData(DRAG_TYPE);
    const holds = (s: Section) => s.items.some(item => item.task.id === id);
    // Putting a card back where it was changes nothing, so a slipped drag can't lose a date.
    if (holds(section) || (section.day === null && column.sections.some(holds))) return;
    const task = items.find(item => item.task.id === id)?.task;
    if (task) actions.moveToDay(task, section.day);
  }

  return (
    <div className="columns">
      {buildColumns(items, nowIso).map(column => (
        <section key={column.title} className="column" aria-label={column.title}>
          <h2 className="column-title">
            {column.title}
            <span>{column.sections.reduce((sum, section) => sum + section.items.length, 0)}</span>
          </h2>
          <div className="column-scroll">
            {column.sections.map(section => {
              const key = `${column.title}/${section.label}`;
              return (
                <div
                  key={key}
                  className={`column-section${over === key ? ' over' : ''}`}
                  role="group"
                  aria-label={section.label}
                  onDragOver={event => onDragOver(event, key)}
                  onDragLeave={() => setOver(null)}
                  onDrop={event => onDrop(event, column, section)}
                >
                  {column.sections.length > 1 && <h3 className={`section-label${section.late ? ' late' : ''}`}>{section.label}</h3>}
                  {section.items.map(item => (
                    <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} variant="card" draggable />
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
