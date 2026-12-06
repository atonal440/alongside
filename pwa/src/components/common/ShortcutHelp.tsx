import { useEffect, useRef } from 'react';

const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: 'Go to',
    rows: [
      { keys: ['g', 't'], label: 'Today' },
      { keys: ['g', 'a'], label: 'All tasks' },
      { keys: ['g', 'r'], label: 'Review' },
      { keys: ['g', 'o'], label: 'Routines' },
    ],
  },
  {
    title: 'Tasks',
    rows: [
      { keys: ['j'], label: 'Next task' },
      { keys: ['k'], label: 'Previous task' },
      { keys: ['o'], label: 'Open task full-width' },
      { keys: ['x'], label: 'Mark done' },
      { keys: ['f'], label: 'Focus or unfocus' },
      { keys: ['d'], label: 'Defer (Today, All tasks)' },
      { keys: ['e'], label: 'Edit' },
    ],
  },
  {
    title: 'Anywhere',
    rows: [
      { keys: ['Ctrl', 'K'], label: 'Search and commands' },
      { keys: ['/'], label: 'Search (or filter, in All tasks)' },
      { keys: ['c'], label: 'Add a task' },
      { keys: ['?'], label: 'This help' },
      { keys: ['Esc'], label: 'Close or go back' },
    ],
  },
];

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' || event.key === '?') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="shortcut-scrim" onClick={onClose}>
      <div className="shortcut-sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={e => e.stopPropagation()}>
        <h2>Keyboard shortcuts</h2>
        <div className="shortcut-groups">
          {GROUPS.map(group => (
            <div className="shortcut-group" key={group.title}>
              <h3>{group.title}</h3>
              {group.rows.map(row => (
                <div className="shortcut-row" key={row.label}>
                  <span>{row.label}</span>
                  <span className="shortcut-keys">
                    {row.keys.map(k => <span className="kbd" key={k}>{k}</span>)}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <button ref={closeRef} className="btn-skip shortcut-close" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
