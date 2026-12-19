import { useCallback, useEffect, useState } from 'react';
import type { RetainedOp } from '../../api/retainedOps';
import { idbDeleteRetainedOp, idbGetRetainedOps, describeUnreadable, idbGetUnreadableOps, type UnreadableOp } from '../../idb/retainedOps';
import { canRetryRetainedOp, describeRetainedOp, discardRetainedOp, retryRetainedOp } from '../../sync/retained';
import { useAppState } from '../../hooks/useAppState';
import { requestSync } from '../../context/actions';

/** Changes the server refused, kept so the user can retry or discard them. Hidden when empty. */
export function RetainedOps() {
  const { state } = useAppState();
  const [items, setItems] = useState<RetainedOp[]>([]);
  const [unreadable, setUnreadable] = useState<UnreadableOp[]>([]);
  const refresh = useCallback(() => {
    idbGetRetainedOps().then(setItems, () => setItems([]));
    idbGetUnreadableOps().then(setUnreadable, () => setUnreadable([]));
  }, []);
  // Re-read after each sync cycle: that is when the flush can retain new ops.
  useEffect(refresh, [refresh, state.syncStatus]);
  if (items.length === 0 && unreadable.length === 0) return null;

  const act = (run: (id: number) => Promise<number>, id: number, after?: () => void) => {
    run(id).then(() => { refresh(); after?.(); }, () => refresh());
  };

  return (
    <div className="sidebar-section retained-ops">
      <div className="sidebar-label">Needs attention ({items.length + unreadable.length})</div>
      {items.map(item => (
        <div className="retained-op" key={item.id}>
          <div className="retained-op-title">{describeRetainedOp(item)}</div>
          <div className="retained-op-reason">{item.reason.message}</div>
          <div className="retained-op-actions">
            {canRetryRetainedOp(item, state.tasks) && (
              <button onClick={() => act(id => retryRetainedOp(id, state.apiBase), item.id!, requestSync)}>Retry</button>
            )}
            <button onClick={() => act(discardRetainedOp, item.id!)}>Discard</button>
          </div>
        </div>
      ))}
      {unreadable.map(item => (
        <div className="retained-op" key={`unreadable-${item.id}`}>
          <div className="retained-op-title">{describeUnreadable(item)}</div>
          <div className="retained-op-reason">{item.reason.message}</div>
          <div className="retained-op-actions">
            <button onClick={() => { idbDeleteRetainedOp(item.id!).then(refresh, refresh); }}>Discard</button>
          </div>
        </div>
      ))}
    </div>
  );
}
