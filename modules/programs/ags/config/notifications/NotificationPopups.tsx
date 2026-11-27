import app from "ags/gtk4/app"
import { createComputed, createEffect, createMemo, createState, For, onCleanup } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Graphene from "gi://Graphene?version=1.0"
import GLib from "gi://GLib?version=2.0"
import { timeout, type Timer } from "ags/time"
import type { Notifications } from "../services/notifications"
import NotificationCard from "./NotificationCard"
import { planPopupChanges } from "./popup-order"

export type PopupBounds = {
  monitor: Gdk.Monitor
  x: number
  y: number
  width: number
  height: number
}

// Flatten the last painted frame: a WidgetPaintable alone retains the live
// backdrop-filter nodes and would keep requesting compositor blur during fade.
function flatSnapshot(widget: Gtk.Widget, image: Gdk.Paintable) {
  const renderer = widget.get_native()?.get_renderer()
  // Paintable dimensions include the CSS padding and border around the content.
  const width = image.get_intrinsic_width()
  const height = image.get_intrinsic_height()
  if (!renderer || width <= 0 || height <= 0) return null
  const snapshot = new Gtk.Snapshot()
  const scale = widget.get_scale_factor()
  snapshot.scale(scale, scale)
  image.snapshot(snapshot, width, height)
  const node = snapshot.to_node()
  if (!node) return null
  const texture = renderer.render_texture(node, null)
  // Preserve logical dimensions while retaining sharp text on scaled outputs.
  const frame = new Gtk.Snapshot()
  frame.append_texture(texture, new Graphene.Rect().init(0, 0, width, height))
  return frame.to_paintable(new Graphene.Size().init(width, height))
}

function PopupCard({
  id,
  notifications,
  departing,
}: {
  id: number
  notifications: Notifications
  departing?: Gdk.Paintable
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
  const [ready, setReady] = createState(!departing)
  const card = NotificationCard({ entry, notifications, popup: true })
  // Keep the painted image even if the model invalidates the live widget's
  // render node before the closing effect runs (for example on dismissal).
  const paintable = new Gtk.WidgetPaintable({ widget: card })
  const closing = new Gtk.Picture({ can_target: false })
  const content = new Gtk.Stack({ hhomogeneous: false, vhomogeneous: false })
  content.add_named(card, "live")
  content.add_named(closing, "closing")
  const revealer = new Gtk.Revealer({
    child: content,
    transition_type: Gtk.RevealerTransitionType.CROSSFADE,
    transition_duration: 180,
  })
  createEffect(() => {
    const show = visible()
    revealer.can_target = show
    if (show) {
      content.visible_child_name = "live"
      closing.paintable = null
    } else {
      closing.paintable = flatSnapshot(card, paintable.get_current_image())
      // Gtk.Picture's shrinkable minimum is zero; retain the card's slot until
      // the fade ends instead of letting the scroller collapse it immediately.
      closing.height_request = closing.paintable?.get_intrinsic_height() ?? 0
      content.visible_child_name = "closing"
    }
    revealer.reveal_child = show && ready()
  })
  if (!departing) return revealer
  // The old ID is already closed. Only its flattened last frame survives,
  // sharing the incoming card's slot rather than occupying another list row.
  const previous = new Gtk.Picture({
    paintable: departing,
    height_request: departing.get_intrinsic_height(),
    can_target: false,
  })
  const fade = new Gtk.Revealer({
    child: previous,
    reveal_child: true,
    transition_type: Gtk.RevealerTransitionType.CROSSFADE,
    transition_duration: 180,
    valign: Gtk.Align.START,
    can_target: false,
  })
  const overlay = new Gtk.Overlay({ child: revealer })
  overlay.add_overlay(fade)
  // A taller outgoing frame must fit until the crossfade completes.
  overlay.set_measure_overlay(fade, true)
  let mapped: number | undefined = overlay.connect_after("map", () => {
    overlay.disconnect(mapped!)
    mapped = undefined
    setReady(true)
    fade.reveal_child = false
  })
  const finished = fade.connect("notify::child-revealed", () => {
    if (!fade.child_revealed && !fade.reveal_child) {
      previous.paintable = null
      fade.visible = false
    }
  })
  onCleanup(() => {
    if (mapped !== undefined) overlay.disconnect(mapped)
    fade.disconnect(finished)
  })
  return overlay
}

export function createNotificationPopups(notifications: Notifications) {
  // Gnim's For reparents every child when its input changes. Hover updates
  // content, so only invalidate the list when its IDs or order actually change.
  const [presented, setPresented] = createState<number[]>([], {
    equals: (previous, next) =>
      previous.length === next.length && previous.every((id, index) => id === next[index]),
  })
  const removals = new Map<number, Timer>()
  const frames = new Map<number, () => Gdk.Paintable | null>()
  const departures = new Map<number, Gdk.Paintable>()
  const [panel, setPanel] = createState<{ monitor: Gdk.Monitor | null; width: number }>({
    monitor: null,
    width: 0,
  })
  const [outputs, setOutputs] = createState(app.get_monitors())
  const [bounds, setBounds] = createState<PopupBounds | null>(null)
  const monitor = createComputed(
    () => outputs().find((output) => output.connector === "DP-1") ?? outputs()[0],
  )
  const list = (
    <box class="notification-popup-list" orientation={Gtk.Orientation.VERTICAL} spacing={10}>
      <For each={presented}>
        {(id) => {
          const card = PopupCard({ id, notifications, departing: departures.get(id) })
          departures.delete(id)
          const image = new Gtk.WidgetPaintable({ widget: card })
          frames.set(id, () => flatSnapshot(card, image.get_current_image()))
          onCleanup(() => frames.delete(id))
          return card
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
    margin_top: 12,
    margin_right: 12,
    child: scroll,
  })
  app.add_window(window)
  function updateBounds() {
    const output = window.gdkmonitor
    setBounds(
      window.visible && output
        ? {
            monitor: output,
            x: output.get_geometry().width - window.margin_right - window.get_width(),
            y: window.margin_top,
            width: window.get_width(),
            height: window.get_height(),
          }
        : null,
    )
  }
  function updateLayout() {
    // A scroller can satisfy its minimum at the old viewport height even when
    // replacement text grows. Make the content's current height the minimum,
    // capped to the screen so larger stacks still scroll.
    if (scroll.width_request > 0 && scroll.max_content_height >= 0) {
      const [, height] = list.measure(Gtk.Orientation.VERTICAL, scroll.width_request)
      const minimum = Math.min(height, scroll.max_content_height)
      if (scroll.min_content_height !== minimum) scroll.min_content_height = minimum
      const [width, currentHeight] = window.get_default_size()
      if (width !== scroll.width_request || currentHeight !== minimum)
        window.set_default_size(scroll.width_request, minimum)
    }
    updateBounds()
  }
  let disconnectLayout: (() => void) | undefined
  const realized = window.connect_after("realize", () => {
    disconnectLayout?.()
    const surface = window.get_surface()!
    const layout = surface.connect_after("layout", updateLayout)
    disconnectLayout = () => surface.disconnect(layout)
  })
  let pending: number[] = []
  let tick: number | undefined
  let idle: number | undefined
  function reconcile() {
    const ids = pending
    const plan = planPopupChanges(presented.peek(), ids)
    for (const { previous, next } of plan.replacements) {
      const image = frames.get(previous)?.()
      if (image) departures.set(next, image)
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
        timeout(180, () => {
          removals.delete(id)
          // A same-ID revival can arrive just before this timer, while its
          // layout reconciliation is still waiting for the next frame.
          if (pending.includes(id)) return
          setPresented(presented.peek().filter((current) => current !== id))
        }),
      )
    }
    // Reuse closing slots even if their fade began in an earlier frame.
    // Independent IDs stay independent; additional arrivals prepend normally.
    setPresented(plan.presented)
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
  createEffect(() => {
    const output = monitor()
    const geometry = panel()
    const visible = presented().length > 0 && Boolean(output)
    if (output) {
      const screen = output.get_geometry()
      const inset = geometry.monitor === output ? geometry.width : 0
      const right = 12 + inset
      if (window.gdkmonitor !== output) window.gdkmonitor = output
      window.margin_right = Math.round(right)
      scroll.width_request = Math.max(1, Math.min(320, screen.width - right - 12))
      const maximum = Math.max(1, screen.height - 24)
      if (scroll.min_content_height > maximum) scroll.min_content_height = maximum
      scroll.max_content_height = maximum
    }
    window.visible = visible
    updateLayout()
  })
  const monitors = Gdk.Display.get_default()!.get_monitors()
  const changed = monitors.connect("items-changed", () => setOutputs(app.get_monitors()))
  onCleanup(() => {
    monitors.disconnect(changed)
    window.disconnect(realized)
    disconnectLayout?.()
    if (tick !== undefined) window.remove_tick_callback(tick)
    if (idle !== undefined) GLib.source_remove(idle)
    for (const timer of removals.values()) timer.cancel()
    window.destroy()
  })
  return {
    bounds,
    setPanelGeometry(monitor: Gdk.Monitor | null, width: number) {
      setPanel({ monitor, width })
    },
  }
}
