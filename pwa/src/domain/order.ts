export interface PositionWrite<Id extends string> {
  id: Id;
  position: number;
  /** The sibling written just before. Without that write this one would land in the wrong place. */
  after?: Id;
}

const chained = <Id extends string>(writes: { id: Id; position: number }[]): PositionWrite<Id>[] =>
  writes.map((write, i) => (i === 0 ? write : { ...write, after: writes[i - 1]!.id }));

interface Placed<Id extends string> { id: Id; position: number | null }

/**
 * The position writes that put `id` at `index` among its siblings, which are given in display order without it.
 * Usually that is one write. Siblings never positioned sort last, so those ahead of `id` need a position too,
 * and when no number is left before the next one, those behind `id` move up. The writes are in an order that can stop
 * anywhere and leave the rest where they were.
 */
export function placeAt<Id extends string>(siblings: readonly Placed<Id>[], id: Id, index: number): PositionWrite<Id>[] {
  const at = Math.min(Math.max(0, index), siblings.length);
  const ahead = siblings.slice(0, at);
  const next = siblings[at]?.position ?? null;
  const writes: { id: Id; position: number }[] = [];
  let last: number | null = null;
  for (const sibling of ahead) {
    if (sibling.position !== null) { last = sibling.position; continue; }
    last = last === null ? 1 : last + 1;
    writes.push({ id: sibling.id, position: last });
  }
  const position = next === null ? (last ?? 0) + 1 : last === null ? next - 1 : (last + next) / 2;
  if ((last === null || position > last) && (next === null || position < next)) return chained([...writes, { id, position }]);
  // Two neighbours with the same number, or too close for one between: none ahead was unpositioned.
  let top = (last ?? 0) + 1;
  const shifted: { id: Id; position: number }[] = [{ id, position: top }];
  for (const sibling of siblings.slice(at)) {
    if (sibling.position === null || sibling.position > top) break;
    shifted.push({ id: sibling.id, position: ++top });
  }
  if (top + 1 > top && top > (last ?? 0)) return chained(shifted.reverse());
  // Numbers so large that adding one changes nothing: start again from 1.
  const all: Placed<Id>[] = [...ahead, { id, position: null }, ...siblings.slice(at)];
  return chained(all.flatMap((sibling, i) => (sibling.position === i + 1 ? [] : [{ id: sibling.id, position: i + 1 }])));
}
