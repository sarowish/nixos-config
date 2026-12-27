import { createEffect, createMemo, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import type { createWorldClocks } from "../services/world-clocks"
import PopupWindow, { above, barBounds } from "../widgets/PopupWindow"
import { ClockPicker } from "./ClockPicker"
import { ClockTiles, LocalClock } from "./ClockTiles"
import { tileGap } from "./TileLayout"

type WorldClocks = ReturnType<typeof createWorldClocks>

// The space that the popup keeps from the bar and from the top of the screen.
const screenGap = 8

export default function WorldClocksPopover({
  anchor,
  now,
  clocks,
  open,
  onClose,
}: {
  anchor: Gtk.Widget
  now: Accessor<GLib.DateTime>
  clocks: WorldClocks
  open: Accessor<boolean>
  onClose: () => void
}) {
  const minute = createMemo(() => {
    const time = now()
    return `${time.format("%F %H:%M %z")} ${time.get_timezone().get_identifier()}`
  })
  const current = createMemo(() => {
    minute()
    return now.peek()
  })
  const stack = new Gtk.Stack({ hhomogeneous: true })
  function show(page: "clocks" | "picker") {
    // The picker is as tall as the clocks, or taller if they leave too little room for results.
    stack.vhomogeneous = page === "picker"
    stack.visible_child_name = page
  }
  const picker = ClockPicker({ now: current, clocks, onDone: () => show("clocks") })
  const tiles = ClockTiles({
    now: current,
    clocks,
    onAdd: () => {
      show("picker")
      picker.start()
    },
  })
  stack.add_named(
    (
      <box orientation={Gtk.Orientation.VERTICAL} spacing={tileGap}>
        <LocalClock now={current} clocks={clocks} />
        {tiles}
      </box>
    ) as Gtk.Widget,
    "clocks",
  )
  stack.add_named(picker.page, "picker")

  const card = (
    <box
      class="world-clocks-card SoftCard"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      sensitive={open}
    >
      {stack}
      <label
        class="error"
        label={clocks.error}
        visible={clocks.error((message) => !!message)}
        wrap
        xalign={0}
      />
    </box>
  ) as Gtk.Box
  // The tiles scroll when there are more than fit between the bar and the top of the screen.
  function limitHeight() {
    const bar = barBounds(anchor)
    if (!bar) return
    const height = (widget: Gtk.Widget) => widget.measure(Gtk.Orientation.VERTICAL, -1)[1]
    tiles.max_content_height = -1
    const others = height(card) - height(tiles)
    tiles.max_content_height = Math.max(120, Math.floor(bar.y) - 2 * screenGap - others)
  }
  createEffect(() => {
    if (!open()) return
    show("clocks")
    limitHeight()
  })
  const popup = PopupWindow({
    place: above(anchor),
    child: card,
    open,
    motion: "grow",
    onClose,
    name: "world-clocks",
    className: "WorldClocksPopover",
  })
  // GTK focuses the first button of a new window, which removes a clock.
  const shown = popup.window.connect_after("show", () => popup.window.set_focus(null))
  onCleanup(() => popup.window.disconnect(shown))
  return popup
}
