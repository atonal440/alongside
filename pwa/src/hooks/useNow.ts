import { useEffect, useState } from 'react';

/**
 * The current time as an ISO string, refreshed every `intervalMs` (a minute by default). Views that
 * bucket tasks by time (focus windows, defers, opening dates, "due today") memoize on it, so they move
 * on as time passes even when sync has nothing new to dispatch.
 */
export function useNow(intervalMs = 60_000): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().toISOString()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
