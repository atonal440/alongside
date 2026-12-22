import { useEffect, useMemo, useRef } from 'react';
import { useAppState } from '../../hooks/useAppState';
import { agendaDays, formatDay, formatMinute, hourRange, minuteOfDay, planDay, todayKey, type TimelineEvent } from '../../domain/board';
import { TaskCheck } from './TaskCheck';
import { TaskRow } from './TaskRow';
import type { LayoutProps, TaskActions } from './types';

const HOUR_PX = 48;

/** A day by the hour, with the tasks that have no time in a list beside it (below it on a phone). */
export function TimelineLayout({ items, nowIso, cursorId, actions }: LayoutProps) {
  const { state: { timelineDay }, dispatch } = useAppState();
  const today = todayKey(nowIso);
  const days = useMemo(() => agendaDays(items, nowIso), [items, nowIso]);
  // The app can stay open past midnight; fall back to today when the picked day has left the strip.
  const day = days.find(d => d.day === timelineDay)?.day ?? today;
  const plan = useMemo(() => planDay(items, day, nowIso), [items, day, nowIso]);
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
          <h2 className="group-label">{isToday ? 'Anytime today' : 'Anytime'}<span>{plan.anytime.length}</span></h2>
          {plan.anytime.length === 0 && <p className="column-empty">Nothing without a time.</p>}
          {plan.anytime.map(item => (
            <TaskRow key={item.task.id} item={item} nowIso={nowIso} actions={actions} cursor={cursorId === item.task.id} />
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
            {plan.timeline.map(event => (
              <Event key={event.item.task.id} event={event} from={range.from} nowIso={nowIso} cursor={cursorId === event.item.task.id} actions={actions} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Event({ event, from, nowIso, cursor, actions }: {
  event: TimelineEvent;
  from: number;
  nowIso: string;
  cursor: boolean;
  actions: TaskActions;
}) {
  const { task } = event.item;
  const height = Math.max(24, ((event.endMin - event.startMin) / 60) * HOUR_PX - 2);
  const late = task.due_date !== null && task.due_date < nowIso;
  const kind = late ? ' late' : task.duty_id ? ' routine' : '';
  return (
    <div
      className={`event${kind}${cursor ? ' cursor' : ''}`}
      data-task-id={task.id}
      style={{
        top: ((event.startMin - from * 60) / 60) * HOUR_PX,
        height,
        left: `${(event.lane / event.lanes) * 100}%`,
        width: `calc(${100 / event.lanes}% - 3px)`,
      }}
      onClick={() => actions.open(task.id)}
    >
      <TaskCheck item={event.item} onToggle={actions.toggle} />
      <button className="event-title">{task.title}</button>
      <span className="event-time">{formatMinute(event.startMin)}</span>
    </div>
  );
}
