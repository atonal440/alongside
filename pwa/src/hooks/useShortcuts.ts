import { useEffect, useRef } from 'react';

/** A keyboard shortcut. `keys` is one key ("j") or a two-key sequence ("g t"). */
export interface Shortcut {
  keys: string;
  run: () => void;
}

const SEQUENCE_TIMEOUT_MS = 900;

/** First key of a sequence some hook is waiting on. Other hooks must not treat the second key as a bare shortcut ("g o" is not "o"). */
let sequenceInProgress = false;

/** True when the event target is somewhere the user is typing, so bare keys must not fire. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Registers bare-key shortcuts ("j", "?", "g t"). Ignored while typing, while a modifier is held
 * (so browser and OS shortcuts keep working), and while a dialog other than ours owns the keys.
 */
export function useShortcuts(shortcuts: readonly Shortcut[], enabled = true): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;

  useEffect(() => {
    if (!enabled) return undefined;
    let pending: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function clear() {
      if (pending) sequenceInProgress = false;
      pending = null;
      if (timer) clearTimeout(timer);
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      // A modal (the help sheet) owns the keyboard: nothing underneath it may act.
      if (document.querySelector('[aria-modal="true"]')) return;
      const key = event.key.length === 1 ? event.key : '';
      if (!key) return;

      const list = latest.current;
      if (pending) {
        const combo = `${pending} ${key}`;
        clear();
        const match = list.find(s => s.keys === combo);
        if (match) {
          event.preventDefault();
          match.run();
          return;
        }
      }
      if (list.some(s => s.keys.startsWith(`${key} `))) {
        pending = key;
        sequenceInProgress = true;
        timer = setTimeout(clear, SEQUENCE_TIMEOUT_MS);
        event.preventDefault();
        return;
      }
      if (sequenceInProgress) return;
      const match = list.find(s => s.keys === key);
      if (match) {
        event.preventDefault();
        match.run();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clear();
    };
  }, [enabled]);
}
