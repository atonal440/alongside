import { useCallback, useEffect, useRef, useState } from 'react';
import type { RetainedOp } from '../../api/retainedOps';
import { idbDeleteRetainedOp, idbGetRetainedOps, describeUnreadable, idbGetUnreadableOps, type UnreadableOp } from '../../idb/retainedOps';
import { byWhenMade, canRetryRetainedOp, describeRetainedOp, discardRetainedOp, isWaitingBehindRefusal, retryRetainedOp } from '../../sync/retained';
import { useAppState } from '../../hooks/useAppState';
import { requestSync } from '../../context/actions';

/** How long the list ignores clicks once its rows have moved: the next change moves up under the pointer, and it could be a delete. */
const SETTLE_MS = 600;

/** Changes the server refused, kept so the user can retry or discard them. Hidden when empty. */
export function RetainedOps() {
  const { state } = useAppState();
  const [items, setItems] = useState<RetainedOp[]>([]);
  const [unreadable, setUnreadable] = useState<UnreadableOp[]>([]);
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef('');
  const settle = useCallback(() => {
    setSettling(true);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => setSettling(false), SETTLE_MS);
  }, []);
  const refresh = useCallback(async () => {
    const [ops, broken] = await Promise.all([idbGetRetainedOps().catch(() => []), idbGetUnreadableOps().catch(() => [])]);
    ops.sort(byWhenMade);
    const rows = [...ops, ...broken].map(row => row.id).join();
    if (shown.current !== '' && rows !== shown.current) settle();
    shown.current = rows;
    setItems(ops);
    setUnreadable(broken);
  }, [settle]);
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  // Re-read after each sync cycle: that is when the flush can retain new ops.
  useEffect(() => { void refresh(); }, [refresh, state.syncStatus]);
  if (items.length === 0 && unreadable.length === 0) return null;

  const act = async (run: () => Promise<unknown>, after?: () => void) => {
    clearTimeout(settleTimer.current);
    setSettling(true);
    const done = await run().then(() => true, () => false);
    await refresh();
    settle();
    if (done) after?.();
  };

  return (
    <div className="retained-ops">
      <div className="retained-ops-label">Needs attention ({items.length + unreadable.length})</div>
      {items.map(item => (
        <div className="retained-op" key={item.id}>
          <div className="retained-op-title">{describeRetainedOp(item)}</div>
          <div className="retained-op-reason">
            {item.reason.message}{isWaitingBehindRefusal(item, items) && ' Retry or discard that one first.'}
          </div>
          <div className="retained-op-actions">
            {canRetryRetainedOp(item, state.tasks, items) && (
              <button disabled={settling} onClick={() => act(() => retryRetainedOp(item.id!, state.apiBase), requestSync)}>Retry</button>
            )}
            <button disabled={settling} onClick={() => act(() => discardRetainedOp(item.id!))}>Discard</button>
          </div>
        </div>
      ))}
      {unreadable.map(item => (
        <div className="retained-op" key={`unreadable-${item.id}`}>
          <div className="retained-op-title">{describeUnreadable(item)}</div>
          <div className="retained-op-reason">{item.reason.message}</div>
          <div className="retained-op-actions">
            <button disabled={settling} onClick={() => act(() => idbDeleteRetainedOp(item.id!))}>Discard</button>
          </div>
        </div>
      ))}
    </div>
  );
}
