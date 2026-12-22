import { useEffect, useRef, type ReactNode } from 'react';

interface Props {
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** A box over the page that owns the keyboard until it closes. Escape or a press outside closes it. */
export function Dialog({ label, onClose, children }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const pressedScrim = useRef(false);

  useEffect(() => {
    // Leave focus where a field took it on opening.
    if (!boxRef.current?.contains(document.activeElement)) boxRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="modal-scrim"
      onPointerDown={event => { pressedScrim.current = event.target === event.currentTarget; }}
      // A drag that selects text and ends out here also clicks the scrim, so the press has to start here too.
      onClick={() => { if (pressedScrim.current) onClose(); }}
    >
      <div className="defer-menu form-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={boxRef} onClick={event => event.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
