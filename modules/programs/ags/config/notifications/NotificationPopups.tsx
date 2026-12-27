import app from "ags/gtk4/app"
import {
  createComputed,
  createEffect,
  createMemo,
  createState,
  For,
  onCleanup,
  type Accessor,
} from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Cairo from "cairo"
import GLib from "gi://GLib?version=2.0"
import { timeout, type Timer } from "ags/time"
import type { Notifications } from "../services/notifications"
import NotificationCard from "./NotificationCard"
import { leavingMs } from "./popup-motion"
import { planPopupChanges } from "./popup-order"
import { PopupSlot, type Departure } from "./PopupSlot"
import { shadowRoom } from "../widgets/PopupFrame"
import { easeOut, mix } from "../side-panel/easing"
import { Motion } from "../side-panel/Motion"

const popupSpacing = 10
const edgeMargin = 12
const asideMs = 220

export type PopupBounds = {
  monitor: Gdk.Monitor
  x: number
  y: number
  width: number
  height: number
}

/** The space that the side panel takes on a monitor. */
export type PanelGeometry = {
  monitor: Gdk.Monitor
  /** How far it reaches from the right edge, which grows and shrinks as it opens and closes. */
  width: number
  /** Its upper end, or where that is going to be if it is moving up. */
  top: number
}

function PopupCard({
  id,
  notifications,
  previous,
  pushing,
  trailingGap,
  onResize,
}: {
  id: number
  notifications: Notifications
  /** The popup that this one takes the place of. */
  previous: Departure | null
  pushing: boolean
  trailingGap: Accessor<boolean>
  onResize: () => void
}) {
  const initial = notifications.snapshot.peek().popups.find((entry) => entry.id === id)!
  const entry = createComputed(() => {
    const snapshot = notifications.snapshot()
    return (
      snapshot.popups.find((entry) => entry.id === id) ??
      snapshot.history.find((entry) => entry.id === id) ??
      initial
    )
  })
  const visible = createMemo(() => notifications.snapshot().popups.some((entry) => entry.id === id))
  const slot = new PopupSlot()
  slot.setup(NotificationCard({ entry, notifications, popup: true }), {
    previous,
    pushing,
    onResize,
  })
  createEffect(() => slot.set_gap(trailingGap() ? popupSpacing : 0))
  createEffect(() => (visible() ? slot.revive() : slot.leave()))
  onCleanup(() => slot.teardown())
  return slot
}

export function createNotificationPopups(notifications: Notifications) {
  // Gnim's For reparents every child when its input changes. Hover updates
  // content, so only invalidate the list when its IDs or order actually change.
  const [presented, setPresented] = createState<number[]>([], {
    equals: (previous, next) =>
      previous.length === next.length && previous.every((id, index) => id === next[index]),
  })
  const removals = new Map<number, Timer>()
  const slots = new Map<number, InstanceType<typeof PopupSlot>>()
  const departures = new Map<number, Departure>()
  let pushExisting = false
  const [panel, setPanel] = createState<PanelGeometry | null>(null)
  const [outputs, setOutputs] = createState(app.get_monitors())
  const [bounds, setBounds] = createState<PopupBounds | null>(null)
  const monitor = createComputed(
    () => outputs().find((output) => output.connector === "DP-1") ?? outputs()[0],
  )
  const list = (
    <box
      class="notification-popup-list"
      orientation={Gtk.Orientation.VERTICAL}
      marginTop={shadowRoom.top}
      marginBottom={shadowRoom.bottom}
      marginStart={shadowRoom.x}
      marginEnd={shadowRoom.x}
    >
      <For each={presented}>
        {(id) => {
          const previous = departures.get(id) ?? null
          const slot = PopupCard({
            id,
            notifications,
            previous,
            pushing: pushExisting && !previous,
            trailingGap: createMemo(() => {
              const ids = presented()
              return ids.length > 0 && ids[ids.length - 1] !== id
            }),
            onResize: updateLayout,
          })
          departures.delete(id)
          slots.set(id, slot)
          onCleanup(() => slots.delete(id))
          return slot
        }}
      </For>
    </box>
  ) as Gtk.Box
  const scroll = new Gtk.ScrolledWindow({
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    propagate_natural_height: true,
    child: list,
  })
  const window = new Astal.Window({
    name: "notification-popups",
    namespace: "ags-notifications",
    css_classes: ["NotificationPopups"],
    anchor: Astal.WindowAnchor.TOP | Astal.WindowAnchor.RIGHT,
    layer: Astal.Layer.OVERLAY,
    exclusivity: Astal.Exclusivity.IGNORE,
    keymode: Astal.Keymode.NONE,
    margin_top: edgeMargin - shadowRoom.top,
    margin_right: edgeMargin - shadowRoom.x,
    child: scroll,
  })
  app.add_window(window)
  /** The height that the popups would like to have, without the room for their shadows. */
  function listHeight() {
    const [, height] = list.measure(Gtk.Orientation.VERTICAL, scroll.width_request)
    return height - shadowRoom.top - shadowRoom.bottom
  }
  /** Where the popups are in the window. */
  function area() {
    return {
      x: shadowRoom.x,
      y: shadowRoom.top,
      width: Math.max(0, window.get_width() - 2 * shadowRoom.x),
      height: Math.max(0, window.get_height() - shadowRoom.top - shadowRoom.bottom),
    }
  }
  // The popups only move beside the panel when it is tall enough to reach them. This is how much of
  // the way they have moved, from 0 to 1.
  let aside = 0
  let asideFrom = 0
  let asideGoal = 0
  const asideMotion = new Motion(window, (ms) => {
    aside = mix(asideFrom, asideGoal, easeOut(ms / asideMs))
    place()
  })
  function panelWidth() {
    const geometry = panel.peek()
    return geometry && geometry.monitor === monitor.peek() ? geometry.width : 0
  }
  function makeRoom() {
    const top = panel.peek()?.top ?? Infinity
    const goal = edgeMargin + listHeight() + popupSpacing > top ? 1 : 0
    if (panelWidth() === 0) {
      // The panel is only starting to open: the popups then move along with it.
      asideMotion.stop()
      aside = asideGoal = goal
    } else if (goal !== asideGoal) {
      asideFrom = aside
      asideGoal = goal
      asideMotion.run(0, asideMs)
    }
  }
  function updateInputRegion() {
    const surface = window.get_surface()
    if (!surface) return
    // Clicks in the room for the shadows go to the windows below.
    const popups = area()
    const region = new Cairo.Region()
    if (popups.width > 0 && popups.height > 0) region.unionRectangle(popups)
    surface.set_input_region(region)
  }
  function updateBounds() {
    const output = window.gdkmonitor
    const { x, y, width, height } = area()
    setBounds(
      window.visible && output
        ? {
            monitor: output,
            x: output.get_geometry().width - window.margin_right - window.get_width() + x,
            y: window.margin_top + y,
            width,
            height,
          }
        : null,
    )
  }
  function updateLayout() {
    // A scroller can satisfy its minimum at the old viewport height even when
    // replacement text grows. Make the content's current height the minimum,
    // capped to the screen so larger stacks still scroll.
    if (scroll.width_request > 0 && scroll.max_content_height >= 0) {
      const height = listHeight() + shadowRoom.top + shadowRoom.bottom
      const minimum = window.visible
        ? Math.min(Math.max(1, height), scroll.max_content_height)
        : Math.min(height, scroll.max_content_height)
      if (scroll.min_content_height !== minimum) scroll.min_content_height = minimum
      const [width, currentHeight] = window.get_default_size()
      if (width !== scroll.width_request || currentHeight !== minimum)
        window.set_default_size(scroll.width_request, minimum)
      if (window.visible) makeRoom()
    }
    updateInputRegion()
    updateBounds()
  }
  let disconnectLayout: (() => void) | undefined
  const realized = window.connect_after("realize", () => {
    disconnectLayout?.()
    const surface = window.get_surface()!
    const layout = surface.connect_after("layout", updateLayout)
    disconnectLayout = () => surface.disconnect(layout)
    updateInputRegion()
  })
  const mapped = window.connect_after("map", updateInputRegion)
  let pending: number[] = []
  let tick: number | undefined
  let idle: number | undefined
  function reconcile() {
    const ids = pending
    const current = presented.peek()
    const plan = planPopupChanges(current, ids)
    for (const { previous, next } of plan.replacements) {
      const departure = slots.get(previous)?.depart()
      if (departure) departures.set(next, departure)
      removals.get(previous)?.cancel()
      removals.delete(previous)
    }
    for (const id of ids) {
      removals.get(id)?.cancel()
      removals.delete(id)
    }
    for (const id of plan.closing) {
      if (removals.has(id)) continue
      removals.set(
        id,
        timeout(leavingMs, () => {
          removals.delete(id)
          // A same-ID revival can arrive just before this timer, while its
          // layout reconciliation is still waiting for the next frame.
          if (pending.includes(id)) return
          setPresented(presented.peek().filter((current) => current !== id))
        }),
      )
    }
    // Reuse closing slots even if they began to leave in an earlier frame.
    // Independent IDs stay independent; additional arrivals prepend normally.
    pushExisting = current.length > 0
    try {
      setPresented(plan.presented)
    } finally {
      pushExisting = false
    }
  }
  createEffect(() => {
    const ids = notifications.snapshot().popups.map((entry) => entry.id)
    if (ids.length === pending.length && ids.every((id, index) => id === pending[index])) return
    pending = ids
    if (tick !== undefined || idle !== undefined) return
    if (window.get_mapped()) {
      let firstFrame = true
      tick = window.add_tick_callback(() => {
        // Allow a full frame for the client's Notify reply / Close round trip,
        // even when the arrival happens immediately before a frame tick.
        if (firstFrame) {
          firstFrame = false
          return GLib.SOURCE_CONTINUE
        }
        tick = undefined
        reconcile()
        return GLib.SOURCE_REMOVE
      })
    } else {
      // An empty/hidden popup window has no frame clock to schedule a tick.
      idle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
        idle = undefined
        reconcile()
        return GLib.SOURCE_REMOVE
      })
    }
  })
  function place() {
    const output = monitor.peek()
    const visible = presented.peek().length > 0 && Boolean(output)
    if (output) {
      const screen = output.get_geometry()
      if (visible) makeRoom()
      const inset = panelWidth() * aside
      const cardWidth = Math.max(1, Math.min(320, screen.width - inset - edgeMargin * 2))
      if (window.gdkmonitor !== output) window.gdkmonitor = output
      window.margin_right = Math.round(inset) + edgeMargin - shadowRoom.x
      scroll.width_request = cardWidth + 2 * shadowRoom.x
      const maximum = Math.max(
        1,
        screen.height - edgeMargin * 2 + shadowRoom.top + shadowRoom.bottom,
      )
      if (scroll.min_content_height > maximum) scroll.min_content_height = maximum
      scroll.max_content_height = maximum
    }
    window.visible = visible
    updateLayout()
  }
  createEffect(() => {
    monitor()
    panel()
    presented()
    place()
  })
  const monitors = Gdk.Display.get_default()!.get_monitors()
  const changed = monitors.connect("items-changed", () => setOutputs(app.get_monitors()))
  onCleanup(() => {
    monitors.disconnect(changed)
    asideMotion.stop()
    window.disconnect(realized)
    window.disconnect(mapped)
    disconnectLayout?.()
    if (tick !== undefined) window.remove_tick_callback(tick)
    if (idle !== undefined) GLib.source_remove(idle)
    for (const timer of removals.values()) timer.cancel()
    window.destroy()
  })
  return {
    bounds,
    setPanelGeometry: setPanel,
  }
}
