// Keep live IDs in their existing slots. A new ID can reuse a departing slot;
// only arrivals beyond those slots prepend to the stack.
export function planPopupChanges(current: readonly number[], desired: readonly number[]) {
  const incoming = desired.filter((id) => !current.includes(id))
  const vacated = current.filter((id) => !desired.includes(id))
  const reuse = incoming.splice(incoming.length - Math.min(vacated.length, incoming.length))
  const replacements = reuse.map((next, index) => ({ previous: vacated[index], next }))
  const swaps = new Map(replacements.map(({ previous, next }) => [previous, next]))
  const retained = current.map((id) => swaps.get(id) ?? id)
  return {
    replacements,
    closing: retained.filter((id) => !desired.includes(id)),
    presented: [...incoming, ...retained],
  }
}
