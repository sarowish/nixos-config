import { createEffect, createState, type Accessor } from "ags"
import { withLeaving } from "./lingering-order"

/**
 * The items of a list, and those that were removed from it until their rows have closed. Calling
 * `remove` takes such an item out.
 */
export function createLingering<Item>(items: Accessor<Item[]>, onScreen: () => boolean) {
  const [shown, setShown] = createState(items.peek())
  createEffect(() => {
    const current = items()
    setShown(onScreen() ? withLeaving(shown.peek(), current) : current)
  })
  return {
    shown,
    remove(item: Item) {
      if (!items.peek().includes(item)) setShown(shown.peek().filter((other) => other !== item))
    },
  }
}
