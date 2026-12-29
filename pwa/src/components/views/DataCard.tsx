import { useCallback, useEffect, useRef, useState } from 'react';
import { parseWorkspaceExport, type WorkspaceExport } from '@shared/wire/workspaceExport';
import type { RestorePoints } from '@shared/wire/restorePoints';
import type { SyncCursor } from '@shared/wire/syncCursor';
import { api } from '../../api/endpoints';
import type { ApiResult } from '../../api/result';
import { requestSync } from '../../context/actions';
import { choiceAt, choicePoint, exportFileName, localInputValue, pointLabel, pointTime, restoreLines, rollbackLines, type Choice } from '../../domain/restorePoints';
import { useAppState } from '../../hooks/useAppState';
import { Dialog } from '../common/Dialog';

type Pending =
  | { kind: 'rollback'; choice: Choice }
  | { kind: 'file'; document: WorkspaceExport; cursor: SyncCursor; lines: string[] };

function problem(result: Exclude<ApiResult<unknown>, { kind: 'ok' }>): string {
  switch (result.kind) {
    case 'http': return [result.body.error, result.body.contractError?.recoveryHint].filter(Boolean).join(' ');
    case 'contract': return 'The server answered in a way this version cannot read. Reload the app and look again.';
    case 'network': return 'No answer from the server. Check your connection and look again.';
    case 'unconfigured': return 'Connect to your server first.';
  }
}

function saveFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers read the address only after the click has been handled.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Download everything, load a download, or take the whole workspace back to an earlier moment. */
export function DataCard() {
  const { state } = useAppState();
  const { apiBase, authToken } = state;
  const [points, setPoints] = useState<RestorePoints | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed: boolean } | null>(null);
  const [time, setTime] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => { if (!busy) setPending(null); }, [busy]);

  const loadPoints = useCallback(async () => {
    const result = await api.restorePoints({ apiBase, authToken });
    if (result.kind === 'ok') setPoints(result.value);
    return result;
  }, [apiBase, authToken]);

  useEffect(() => {
    let left = false;
    setPoints(null);
    if (apiBase && authToken) {
      void api.restorePoints({ apiBase, authToken }).then(result => {
        if (left) return;
        if (result.kind === 'ok') setPoints(result.value);
        else setStatus({ text: `Couldn't load the restore points. ${problem(result)}`, failed: true });
      });
    }
    return () => { left = true; };
  }, [apiBase, authToken]);

  if (!apiBase || !authToken) return null;
  const config = { apiBase, authToken };
  const fail = (text: string) => setStatus({ text, failed: true });

  /** One thing at a time, with the outcome under the buttons. */
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setStatus(null);
    try {
      await work();
    } catch (cause) {
      console.error('[data] failed', cause);
      fail('Something went wrong. Nothing else was changed from here.');
    } finally {
      setBusy(false);
    }
  }

  const download = () => run(async () => {
    const result = await api.exportWorkspace(config);
    if (result.kind !== 'ok') return fail(`Couldn't download. ${problem(result)}`);
    const name = exportFileName(new Date());
    saveFile(name, JSON.stringify(result.value, null, 2));
    setStatus({ text: `Saved ${name}.`, failed: false });
  });

  const openFile = (file: File) => run(async () => {
    let raw: unknown = null;
    try { raw = JSON.parse(await file.text()); } catch { /* Reported below as a file that cannot be read. */ }
    const document = parseWorkspaceExport(raw);
    if (!document.ok) return fail(`${file.name} is not an Alongside download that this version can read.`);
    const snapshot = await api.workspaceSnapshot(config);
    if (snapshot.kind !== 'ok') return fail(`Couldn't check the file. ${problem(snapshot)}`);
    const { cursor } = snapshot.value;
    const check = await api.restoreWorkspace('preflight', document.value, cursor, config);
    if (check.kind !== 'ok') return fail(`Couldn't use the file. ${problem(check)}`);
    setPending({
      kind: 'file', document: document.value, cursor,
      lines: [`The file is from ${pointTime(document.value.exported_at)}.`, ...restoreLines(check.value.replaces, check.value.restores)],
    });
  });

  const confirm = (what: Pending) => run(async () => {
    const result = what.kind === 'file'
      ? await api.restoreWorkspace('apply', what.document, what.cursor, config)
      : await api.rollBack(what.choice.target, config);
    setPending(null);
    // Even a lost answer can mean it happened, so look again either way.
    requestSync();
    const listed = (await loadPoints()).kind === 'ok';
    // An old list would lack the newest point, and its place would be taken by one from an earlier rollback.
    if (!listed) setPoints(null);
    const undo = listed ? 'To undo it, use the newest “Before going back” point.' : 'The restore points could not be loaded. Open Settings again to see them.';
    if (result.kind === 'ok') {
      setTime('');
      setStatus({ text: what.kind === 'file' ? 'Restored from the file.' : `Went back to ${pointTime(what.choice.at)}. ${undo}`, failed: false });
    } else {
      fail(`${what.kind === 'file' ? "Couldn't confirm the restore." : "Couldn't confirm going back."} ${problem(result)}`);
    }
  });

  const typed = points ? choiceAt(time, points, new Date()) : null;

  return (
    <div className="settings-card" aria-labelledby="data-title">
      <h2 id="data-title">Your data</h2>
      <p className="settings-help">A download holds your tasks, projects, routines, reminders, tags, filters and history in one file.</p>
      <div className="settings-actions">
        <button className="btn-act" disabled={busy} onClick={() => void download()}>Download everything</button>
        <button className="btn-cancel" disabled={busy} onClick={() => fileRef.current?.click()}>Restore from a file</button>
        <input
          ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="Downloaded file"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = ''; // So the same file can be chosen again.
            if (file) void openFile(file);
          }}
        />
      </div>
      <p className={status?.failed ? 'settings-error' : 'settings-status'} role="status">{busy ? 'Working…' : status?.text}</p>

      <h3>Go back in time</h3>
      {points && !points.available && <p className="settings-help">This server keeps no history to go back to.</p>}
      {points?.available && (
        <>
          <p className="settings-help">The last 30 days are kept for you. The moment before each database change is marked here, so there is no need to download first.</p>
          {points.points.length > 0 && (
            <ul className="restore-points">
              {points.points.map(point => (
                <li key={point.bookmark}>
                  <span><strong>{pointLabel(point)}</strong><em>{pointTime(point.at)}</em></span>
                  <button className="btn-cancel" disabled={busy} aria-label={`Go back to ${pointTime(point.at)}, ${pointLabel(point).toLowerCase()}`} onClick={() => setPending({ kind: 'rollback', choice: choicePoint(point) })}>Go back</button>
                </li>
              ))}
            </ul>
          )}
          <label className="settings-help" htmlFor="restore-time">Or choose any time since {points.earliest ? pointTime(points.earliest) : 'then'}. It can land a few minutes earlier.</label>
          <div className="settings-actions">
            <input
              id="restore-time" className="tag-input" type="datetime-local" value={time} disabled={busy}
              min={points.earliest ? localInputValue(new Date(points.earliest)) : undefined} max={localInputValue(new Date())}
              onChange={event => setTime(event.target.value)}
            />
            <button className="btn-cancel" disabled={busy || typed === null} onClick={() => { if (typed) setPending({ kind: 'rollback', choice: typed }); }}>Go back to this time</button>
          </div>
        </>
      )}

      {pending && (
        <Dialog label={pending.kind === 'file' ? 'Restore from a file' : 'Go back in time'} onClose={close}>
          <div className="defer-menu-title">{pending.kind === 'file' ? 'Replace everything with this file?' : `Go back to ${pointTime(pending.choice.at)}?`}</div>
          <ul className="dialog-lines">{(pending.kind === 'file' ? pending.lines : rollbackLines(pending.choice)).map(line => <li key={line}>{line}</li>)}</ul>
          <div className="edit-actions">
            <button className="btn-cancel" disabled={busy} onClick={close}>Cancel</button>
            <button className="btn-delete" disabled={busy} onClick={() => void confirm(pending)}>{busy ? 'Working…' : pending.kind === 'file' ? 'Replace everything' : 'Go back'}</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
