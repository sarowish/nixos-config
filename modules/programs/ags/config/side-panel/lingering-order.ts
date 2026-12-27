/** Adds the items that `next` no longer has, each one after the item it followed before. */
export function withLeaving<Item>(previous: Item[], next: Item[]) {
  const result = [...next]
  previous.forEach((item, index) => {
    if (next.includes(item)) return
    const follows = index === 0 ? -1 : result.indexOf(previous[index - 1])
    result.splice(follows + 1, 0, item)
  })
  return result
}
