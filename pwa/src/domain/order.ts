interface Placed<Id extends string> { id: Id; position: number | null }

/**
 * The position writes that put `id` at `index` among its siblings, which are given in display order without it.
 * Usually that is one write. Siblings never positioned sort last, so those ahead of `id` need a position too,
 * and when no number is left between two neighbours everything is renumbered.
 */
export function placeAt<Id extends string>(siblings: readonly Placed<Id>[], id: Id, index: number): { id: Id; position: number }[] {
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
  if ((last === null || position > last) && (next === null || position < next)) return [...writes, { id, position }];
  const all: Placed<Id>[] = [...ahead, { id, position: null }, ...siblings.slice(at)];
  return all.flatMap((sibling, i) => (sibling.position === i + 1 ? [] : [{ id: sibling.id, position: i + 1 }]));
}
