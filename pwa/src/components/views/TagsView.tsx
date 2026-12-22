import { useMemo, useState, type FormEvent } from 'react';
import { parseSchema } from '@shared/parse';
import { compareTags, tagIdsOf } from '@shared/tags';
import { TagTitleSchema } from '@shared/wire/tagCommands';
import { deleteTagAction, saveTagAction } from '../../context/actions';
import { buildBoard } from '../../domain/board';
import { changedQuery, EMPTY_QUERY, namedByLine } from '../../domain/filters';
import { useAppState } from '../../hooks/useAppState';
import { useNow } from '../../hooks/useNow';
import { useNavigate } from '../../hooks/useNavigate';
import type { Tag } from '../../types';

interface Carried {
  /** Unfinished tasks, as the outline splits them. */
  open: number;
  deferred: number;
  /** Finished ones included. */
  tasks: number;
  routines: number;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** Every tag, with what carries it. The place to rename and delete them. */
export function TagsView() {
  const { state: { tags, filters, tasks, links, duties, projects, apiBase, authToken }, dispatch } = useAppState();
  const { goTo } = useNavigate();
  const nowIso = useNow();
  const config = { apiBase, authToken };
  const carried = useMemo(() => {
    const counts = new Map<string, Carried>(tags.map(tag => [tag.id, { open: 0, deferred: 0, tasks: 0, routines: 0 }]));
    const count = (row: { tag_ids: string }, field: keyof Carried) => {
      for (const id of tagIdsOf(row)) {
        const of = counts.get(id);
        if (of) of[field]++;
      }
    };
    for (const task of tasks) count(task, 'tasks');
    for (const duty of duties) count(duty, 'routines');
    const query = changedQuery(EMPTY_QUERY, { tags: { any: tags.map(tag => tag.id) } });
    if (tags.length > 0) {
      for (const { task, bucket } of buildBoard(tasks, links, nowIso, { projectId: null, query, projects, tags })) {
        count(task, bucket === 'deferred' || bucket === 'someday' ? 'deferred' : 'open');
      }
    }
    return counts;
  }, [tags, tasks, links, duties, projects, nowIso]);

  function show(tag: Tag, { open, deferred }: Carried) {
    goTo('tasks');
    dispatch({ type: 'SET_FILTER_DRAFT', query: changedQuery(EMPTY_QUERY, { tags: { any: [tag.id] } }) });
    dispatch({ type: 'SET_OUTLINE_SCOPE', scope: open === 0 && deferred > 0 ? 'deferred' : 'open' });
  }

  return (
    <section className="settings-view">
      <div className="page-header">
        <div className="page-title">Tags</div>
        <p>What tasks are like, across projects. Type @name when you add a task to use one, or to make it.</p>
      </div>
      <div className="settings-card tag-list">
        <TagForm label="New tag" title="" action="Add" onSave={title => saveTagAction(null, title, config, dispatch)} />
        {tags.length === 0 && <div className="page-empty">No tags yet.</div>}
        {[...tags].sort(compareTags).map(tag => (
          <TagRow key={tag.id} tag={tag} carried={carried.get(tag.id)!} named={namedByLine(tag.id, filters)} onShow={() => show(tag, carried.get(tag.id)!)}
            onRename={title => saveTagAction(tag.id, title, config, dispatch)}
            onDelete={() => void deleteTagAction(tag.id, config, dispatch)} />
        ))}
      </div>
    </section>
  );
}

function TagRow({ tag, carried, named, onShow, onRename, onDelete }: {
  tag: Tag;
  carried: Carried;
  /** What to say about the saved filters that name it. */
  named: readonly string[];
  onShow: () => void;
  onRename: (title: Tag['title']) => Promise<boolean>;
  onDelete: () => void;
}) {
  const [mode, setMode] = useState<'show' | 'rename' | 'delete'>('show');
  const back = () => setMode('show');
  if (mode === 'rename') {
    return (
      <TagForm label={`New name for ${tag.title}`} title={tag.title} action="Save" onCancel={back}
        onSave={async title => {
          const saved = title === tag.title || await onRename(title);
          if (saved) back();
          return saved;
        }} />
    );
  }
  if (mode === 'delete') {
    const uses = [...(carried.tasks > 0 ? [counted(carried.tasks, 'task')] : []), ...(carried.routines > 0 ? [counted(carried.routines, 'routine')] : [])];
    return (
      <div className="tag-row">
        <span className="tag-name">Delete @{tag.title}? {uses.length > 0 ? `It comes off ${uses.join(' and ')}, which stay.` : 'Nothing carries it.'} {named.join(' ')}</span>
        <button className="btn-delete" onClick={onDelete}>Delete it</button>
        <button className="btn-cancel" onClick={back}>Keep</button>
      </div>
    );
  }
  return (
    <div className="tag-row">
      <button className="tag-name" onClick={onShow} aria-label={`Show tasks tagged ${tag.title}`}>
        @{tag.title}
        <span className="menu-count">{counted(carried.open, 'open task')}{carried.deferred > 0 && `, ${carried.deferred} deferred`}{carried.routines > 0 && `, ${counted(carried.routines, 'routine')}`}</span>
      </button>
      <button className="btn-cancel" onClick={() => setMode('rename')} aria-label={`Rename ${tag.title}`}>Rename</button>
      <button className="btn-cancel" onClick={() => setMode('delete')} aria-label={`Delete ${tag.title}`}>Delete</button>
    </div>
  );
}

function TagForm({ label, title, action, onSave, onCancel }: {
  label: string;
  title: string;
  action: string;
  onSave: (title: Tag['title']) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [typed, setTyped] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = parseSchema(TagTitleSchema, typed.trim().replace(/^@/, '').trim());
    setError(parsed.ok ? null : parsed.error[0]?.message ?? 'That can’t be a tag name.');
    if (!parsed.ok) return;
    setBusy(true);
    try {
      if (await onSave(parsed.value)) setTyped(title);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="tag-row" onSubmit={event => void submit(event)}>
      <input className="tag-input" type="text" aria-label={label} placeholder={label} value={typed} autoFocus={onCancel !== undefined} onChange={event => setTyped(event.target.value)} />
      <button className="btn-act" disabled={busy || typed.trim() === ''}>{action}</button>
      {onCancel && <button type="button" className="btn-cancel" onClick={onCancel}>Cancel</button>}
      {error && <span className="field-error" role="alert">{error}</span>}
    </form>
  );
}
