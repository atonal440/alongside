import { useCallback, useState } from 'react';
import { nonEmptyStringSchema, parseSchema, type FilterId } from '@shared/parse';
import { readStoredQuery, type TaskQuery } from '@shared/taskQuery';
import { FILTER_TITLE_MAX } from '@shared/wire/rows';
import { createFilterAction, deleteFilterAction, updateFilterAction } from '../../context/actions';
import { sortedFilters } from '../../domain/filters';
import { useAppState } from '../../hooks/useAppState';
import { useNavigate } from '../../hooks/useNavigate';
import { Dialog } from '../common/Dialog';
import type { SavedFilter } from '../../types';

/** Name a filter to save it, or rename, move or delete a saved one. */
export function FilterDialog({ target, onClose }: { target: { save: TaskQuery } | { edit: SavedFilter }; onClose: () => void }) {
  const { state, dispatch } = useAppState();
  const { goTo, openFilter } = useNavigate();
  const config = { apiBase: state.apiBase, authToken: state.authToken };
  const filter = 'edit' in target ? target.edit : null;
  const others = filter ? sortedFilters(state.filters).filter(other => other.id !== filter.id) : [];
  /** What the dialog opened on. Changes are measured from here, not from the live filter, which a sync can move meanwhile. */
  const [opened] = useState(() => {
    const all = sortedFilters(state.filters);
    return { title: filter?.title ?? '', beforeId: filter ? all[all.findIndex(other => other.id === filter.id) + 1]?.id ?? null : null };
  });
  const [title, setTitle] = useState<string>(opened.title);
  const [before, setBefore] = useState<FilterId | null>(opened.beforeId);
  // A change is sent with the query, so one that can't be read can only be deleted.
  const [readable] = useState(() => !filter || readStoredQuery(filter.query_json).ok);
  const [deleting, setDeleting] = useState(!readable);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);

  const parsed = parseSchema(nonEmptyStringSchema(FILTER_TITLE_MAX), title.trim());
  const beforeId = others.some(other => other.id === before) ? before : null;
  const renamed = parsed.ok && parsed.value !== opened.title.trim();
  const moved = others.length > 0 && before !== opened.beforeId;
  const canSave = !busy && parsed.ok && (filter === null || renamed || moved);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch {
      dispatch({ type: 'SET_TOAST', message: "Couldn't save on this device. Try again." });
      setBusy(false);
      return;
    }
    onClose();
  }

  function save() {
    if (!canSave) return;
    if ('save' in target) void run(async () => openFilter(await createFilterAction(parsed.value, target.save, config, dispatch)));
    else {
      const changes = { ...(renamed ? { title: parsed.value } : {}), ...(moved ? { beforeId } : {}) };
      void run(async () => { await updateFilterAction(target.edit.id, changes, config, dispatch); });
    }
  }

  if (filter && deleting) {
    return (
      <Dialog label={`Delete ${filter.title}`} onClose={close}>
        <div className="defer-menu-title">Delete "{filter.title}"?</div>
        <ul className="dialog-lines"><li>The tasks it finds stay.</li><li>This can't be undone.</li></ul>
        <div className="edit-actions">
          <button className="btn-cancel" disabled={busy} onClick={() => (readable ? setDeleting(false) : close())}>{readable ? 'Back' : 'Cancel'}</button>
          <button className="btn-delete" disabled={busy} onClick={() => void run(async () => { await deleteFilterAction(filter.id, config, dispatch); goTo('tasks'); })}>Delete</button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog label={filter ? `Edit ${filter.title}` : 'Save filter'} onClose={close}>
      <div className="defer-menu-title">{filter ? 'Edit filter' : 'Save filter'}</div>
      <form className="dialog-form" onSubmit={event => { event.preventDefault(); save(); }}>
        <label>
          Name
          <input type="text" value={title} maxLength={FILTER_TITLE_MAX} autoFocus onChange={event => setTitle(event.target.value)} />
        </label>
        {others.length > 0 && (
          <label>
            Order
            <select value={beforeId ?? ''} onChange={event => setBefore(others.find(other => other.id === event.target.value)?.id ?? null)}>
              {others.map(other => <option key={other.id} value={other.id}>Before {other.title}</option>)}
              <option value="">Last</option>
            </select>
          </label>
        )}
        {filter && <div className="dialog-more"><button type="button" className="btn-delete" onClick={() => setDeleting(true)}>Delete...</button></div>}
        <div className="edit-actions">
          <button type="button" className="btn-cancel" onClick={close}>Cancel</button>
          <button type="submit" className="btn-save" disabled={!canSave}>Save</button>
        </div>
      </form>
    </Dialog>
  );
}
