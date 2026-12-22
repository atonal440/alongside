import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { comingOccurrences, reminderMarks } from '../../domain/timeline';
import { useNavigate } from '../../hooks/useNavigate';
import { agendaDays, formatDay, formatMinute, hourRange, minuteOfDay, planDay, todayKey, type BoardItem, type TimelineEvent } from '../../domain/board';
import { TaskCheck } from './TaskCheck';
import { TaskRow } from './TaskRow';
import type { LayoutProps, TaskActions } from './types';

const HOUR_PX = 48;

/**
 * A day by the hour, with the tasks that have no time in a list beside it (below it on a phone). It also
 * shows when reminders ring and the tasks routines are about to make.
 */
export function TimelineLayout({ items, filter, nowIso, cursorId, actions }: LayoutProps) {
  const { state: { timelineDay, tasks, links, reminders, duties, planningZone }, dispatch } = useAppState();
  const { goTo } = useNavigate();
  const today = todayKey(nowIso);
  const marks = useMemo(() => reminderMarks(reminders, tasks, links, planningZone, filter, nowIso), [reminders, tasks, links, planningZone, filter, nowIso]);
  const occurrences = useMemo(() => comingOccurrences(duties, filter, nowIso), [duties, filter, nowIso]);
  const days = useMemo(() => agendaDays(items, nowIso, occurrences), [items, nowIso, occurrences]);
  // The app can stay open past midnight; fall back to today when the picked day has left the strip.
  const day = days.find(d => d.day === timelineDay)?.day ?? today;
  const plan = useMemo(() => planDay(items, day, nowIso, { reminders: marks, occurrences }), [items, day, nowIso, marks, occurrences]);
  const range = hourRange(plan.timeline);
  const isToday = day === today;
  const scrollRef = useRef<HTMLDivElement>(null);

  // Open on the part of the day that matters: now, or the first task, or the morning.
  useEffect(() => {
    const anchor = isToday ? minuteOfDay(nowIso) : (plan.timeline[0]?.startMin ?? range.from * 60);
    scrollRef.current?.scrollTo?.({ top: Math.max(0, ((anchor - range.from * 60) / 60) * HOUR_PX - 96) });
    // Only when the day changes: a minute tick must not yank the view back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  function openRoutine(id: string) {
    dispatch({ type: 'SET_ROUTINE', id });
    goTo('routines');
  }

  const hours = Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i);
  const nowMin = minuteOfDay(nowIso);

  return (
    <div className="agenda">
      <div className="day-strip" role="group" aria-label="Day">
        {days.map(({ day: key, count }) => (
          <button
            key={key}
            aria-pressed={key === day}
            className={`day-tab${key === day ? ' active' : ''}${key === today ? ' today' : ''}`}
            onClick={() => dispatch({ type: 'SET_TIMELINE_DAY', day: key === today ? null : key })}
          >
            <span className="day-name">{key === today ? 'Today' : formatDay(key, 'weekday')}</span>
            <span className="day-date">{Number(key.slice(8))}</span>
            <span className="day-count" aria-label={`${count} tasks`}>{count > 0 ? count : ''}</span>
          </button>
        ))}
      </div>
      <div className="agenda-body">
        <aside className="anytime" aria-label="Without a time">
          <h2 className="group-label">{isToday ? 'Anytime today' : 'Anytime'}<span>{plan.anytime.length + plan.coming.length}</span></h2>
          {plan.anytime.length + plan.coming.length === 0 && <p className="column-empty">Nothing without a time.</p>}
          {plan.anytime.map(item => (
            <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} />
          ))}
          {plan.coming.map(({ key, dutyId, title, repeats }) => (
            <button key={key} className="coming-row" onClick={() => openRoutine(dutyId)} aria-label={`Coming from a routine: ${title}`}>
              <span className="coming-title">{title}</span>
              <span className="chip chip-routine">{repeats}</span>
            </button>
          ))}
          {plan.undated.length > 0 && (
            <>
              <h2 className="group-label">No date<span>{plan.undated.length}</span></h2>
              {plan.undated.map(item => (
                <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} />
              ))}
            </>
          )}
        </aside>
        <div className="timeline" ref={scrollRef}>
          <div className="timeline-grid" style={{ height: (range.to - range.from) * HOUR_PX }}>
            {hours.map(hour => (
              <div key={hour} className="hour-line" style={{ top: (hour - range.from) * HOUR_PX }}>
                <span>{formatMinute(hour * 60)}</span>
              </div>
            ))}
            {isToday && nowMin >= range.from * 60 && nowMin <= range.to * 60 && (
              <div className="now-line" style={{ top: ((nowMin - range.from * 60) / 60) * HOUR_PX }} aria-hidden="true" />
            )}
            {plan.timeline.map(event => {
              const style = placeEvent(event, range.from);
              switch (event.kind) {
                case 'task': {
                  const { task } = event.item;
                  return <Event key={task.id} item={event.item} startMin={event.startMin} style={style} nowIso={nowIso} cursor={cursorId === task.id} actions={actions} />;
                }
                case 'reminder': {
                  const { mark } = event;
                  return (
                    <button key={mark.id} className={`event reminder${mark.at <= nowIso ? ' past' : ''}`} style={style} onClick={() => actions.open(mark.taskId)}
                      aria-label={`Reminder at ${formatMinute(event.startMin)}: ${mark.title}`}>
                      <Bell />
                      <span className="event-title">{mark.title}</span>
                      <span className="event-time">{formatMinute(event.startMin)}</span>
                    </button>
                  );
                }
                case 'occurrence': {
                  const { key, dutyId, title } = event.occurrence;
                  return (
                    <button key={key} className="event coming" style={style} onClick={() => openRoutine(dutyId)}
                      aria-label={`Coming from a routine at ${formatMinute(event.startMin)}: ${title}`}>
                      <span className="event-title">{title}</span>
                      <span className="event-time">{formatMinute(event.startMin)}</span>
                    </button>
                  );
                }
              }
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Where an event sits on the hour grid. */
function placeEvent({ startMin, endMin, lane, lanes }: TimelineEvent, from: number): CSSProperties {
  return {
    top: ((startMin - from * 60) / 60) * HOUR_PX,
    height: Math.max(24, ((endMin - startMin) / 60) * HOUR_PX - 2),
    left: `${(lane / lanes) * 100}%`,
    width: `calc(${100 / lanes}% - 3px)`,
  };
}

function Bell() {
  return (
    <svg className="event-bell" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2a6 6 0 0 0-6 6v5l-2 3v1h16v-1l-2-3V8a6 6 0 0 0-6-6Zm-2.5 17a2.5 2.5 0 0 0 5 0Z" />
    </svg>
  );
}

function Event({ item, startMin, style, nowIso, cursor, actions }: {
  item: BoardItem;
  startMin: number;
  style: CSSProperties;
  nowIso: string;
  cursor: boolean;
  actions: TaskActions;
}) {
  const { task } = item;
  const late = task.due_date !== null && task.due_date < nowIso;
  const kind = late ? ' late' : task.duty_id ? ' routine' : '';
  return (
    <div
      className={`event${kind}${cursor ? ' cursor' : ''}`}
      data-task-id={task.id}
      style={style}
      onClick={() => actions.open(task.id)}
    >
      <TaskCheck item={item} onToggle={actions.toggle} />
      <button className="event-title">{task.title}</button>
      <span className="event-time">{formatMinute(startMin)}</span>
    </div>
  );
}
