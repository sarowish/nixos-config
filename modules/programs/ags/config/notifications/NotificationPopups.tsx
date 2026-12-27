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
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import GLib from "gi://GLib?version=2.0"
import { timeout, type Timer } from "ags/time"
import type { Notifications } from "../services/notifications"
import NotificationCard from "./NotificationCard"
import { planPopupChanges } from "./popup-order"
import { easeOut, mix } from "../side-panel/easing"
import { Motion } from "../side-panel/Motion"

const transitionDuration = 180
const popupSpacing = 10
const edgeMargin = 12
const asideMs = 220

function animationsEnabled() {
  return Gtk.Settings.get_default()?.gtk_enable_animations !== false
}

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

// Slides new arrivals in from the right edge (spanning the click-through right
// gutter so cards emerge from the monitor or side panel edge unclipped) at full
// opacity so GTK keeps updating the Wayland compositor blur region every frame,
// while smoothly expanding height when pushing existing cards downward.
const PopupEntrance = GObject.registerClass(
  class PopupEntrance extends Gtk.Widget {
    private childWidget: Gtk.Widget | null = null
    private elapsed = 1
    private progress = 1
    private animateHeight = false
    private gap = 0
    private active = true
    private elapsedUs = 0
    private lastFrame = 0
    private tick: number | undefined
    private onProgress?: () => void

    setup(child: Gtk.Widget, animate: boolean, animateHeight: boolean, onProgress: () => void) {
      this.childWidget = child
      this.onProgress = onProgress
      const run = animate && animationsEnabled()
      this.animateHeight = run && animateHeight
      this.elapsed = run ? 0 : 1
      this.progress = run ? 0 : 1
      this.overflow = this.progress < 1 ? Gtk.Overflow.HIDDEN : Gtk.Overflow.VISIBLE
      child.set_parent(this)
    }

    setGap(gap: number) {
      if (this.gap === gap) return
      this.gap = gap
      this.queue_resize()
    }

    setActive(active: boolean) {
      this.active = active
      if (!active) this.stop()
      else if (this.progress < 1 && this.get_mapped()) this.start()
    }

    private heightProgress() {
      if (!this.animateHeight || this.elapsed >= 1) return 1
      return 1 - (1 - this.elapsed) ** 4
    }

    private start() {
      if (this.tick !== undefined || this.progress >= 1 || !this.active) return
      if (!animationsEnabled()) {
        this.elapsed = 1
        this.progress = 1
        this.overflow = Gtk.Overflow.VISIBLE
        this.queue_resize()
        this.onProgress?.()
        return
      }
      this.lastFrame = this.get_frame_clock()?.get_frame_time() ?? 0
      this.tick = this.add_tick_callback((_widget, clock) => {
        const now = clock.get_frame_time()
        if (this.lastFrame) this.elapsedUs += Math.max(0, now - this.lastFrame)
        this.lastFrame = now
        this.elapsed = Math.min(1, this.elapsedUs / (transitionDuration * 1000))
        this.progress = this.elapsed >= 1 ? 1 : 1 - (1 - this.elapsed) ** 3
        if (this.elapsed >= 1) {
          this.overflow = Gtk.Overflow.VISIBLE
          this.tick = undefined
        }
        if (this.animateHeight) {
          this.queue_resize()
          this.onProgress?.()
        } else {
          this.queue_allocate()
        }
        return this.elapsed < 1
      })
    }

    private stop() {
      if (this.tick === undefined) return
      this.remove_tick_callback(this.tick)
      this.tick = undefined
      this.lastFrame = 0
    }

    teardown() {
      this.stop()
      this.childWidget?.unparent()
      this.childWidget = null
    }

    vfunc_map() {
      super.vfunc_map()
      if (this.progress < 1 && this.active) this.start()
    }

    vfunc_unmap() {
      this.stop()
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return this.childWidget?.get_request_mode() ?? Gtk.SizeRequestMode.CONSTANT_SIZE
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
      if (!this.childWidget?.should_layout()) return [0, 0, -1, -1]
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const [min, nat] = this.childWidget.measure(Gtk.Orientation.HORIZONTAL, -1)
        return [min + edgeMargin, nat + edgeMargin, -1, -1]
      }
      const childForSize = forSize > 0 ? Math.max(1, forSize - edgeMargin) : -1
      const [childMin, childNat] = this.childWidget.measure(Gtk.Orientation.VERTICAL, childForSize)
      const fullMin = childMin + this.gap
      const fullNat = childNat + this.gap
      const scale = this.heightProgress()
      if (scale >= 1) return [fullMin, fullNat, -1, -1]
      return [Math.round(fullMin * scale), Math.round(fullNat * scale), -1, -1]
    }

    vfunc_size_allocate(width: number, height: number, baseline: number) {
      if (!this.childWidget?.should_layout()) return
      const cardWidth = Math.max(1, width - edgeMargin)
      const [childMin, childNat] = this.childWidget.measure(Gtk.Orientation.VERTICAL, cardWidth)
      const childHeight =
        this.heightProgress() >= 1
          ? Math.max(childMin, height - this.gap)
          : Math.max(childMin, childNat)
      const offsetX = this.progress < 1 ? Math.round((1 - this.progress) * width) : 0
      const transform =
        offsetX !== 0 ? new Gsk.Transform().translate(new Graphene.Point().init(offsetX, 0)) : null
      this.childWidget.allocate(cardWidth, childHeight, baseline, transform)
    }

    vfunc_focus(direction: Gtk.DirectionType) {
      return this.childWidget?.child_focus(direction) ?? false
    }
  },
)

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
  animateHeight,
  trailingGap,
  onResize,
}: {
  id: number
  notifications: Notifications
  departing?: Gdk.Paintable
  animateHeight: boolean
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
    transition_duration: transitionDuration,
  })
  let inner: Gtk.Widget = revealer
  if (departing) {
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
      transition_duration: transitionDuration,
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
    inner = overlay
  }
  const entrance = new PopupEntrance()
  entrance.setup(inner, !departing, animateHeight, onResize)
  createEffect(() => {
    entrance.setGap(trailingGap() ? popupSpacing : 0)
  })
  createEffect(() => {
    const show = visible()
    entrance.can_target = show
    entrance.setActive(show)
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
  onCleanup(() => {
    entrance.teardown()
    paintable.widget = null
  })
  return { widget: entrance, content: inner }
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
  let pushExisting = false
  const [panel, setPanel] = createState<PanelGeometry | null>(null)
  const [outputs, setOutputs] = createState(app.get_monitors())
  const [bounds, setBounds] = createState<PopupBounds | null>(null)
  const monitor = createComputed(
    () => outputs().find((output) => output.connector === "DP-1") ?? outputs()[0],
  )
  const list = (
    <box class="notification-popup-list" orientation={Gtk.Orientation.VERTICAL} spacing={0}>
      <For each={presented}>
        {(id) => {
          const departing = departures.get(id)
          const slot = PopupCard({
            id,
            notifications,
            departing,
            animateHeight: pushExisting && !departing,
            trailingGap: createMemo(() => {
              const ids = presented()
              return ids.length > 0 && ids[ids.length - 1] !== id
            }),
            onResize: updateLayout,
          })
          departures.delete(id)
          const image = new Gtk.WidgetPaintable({ widget: slot.content })
          frames.set(id, () => flatSnapshot(slot.content, image.get_current_image()))
          onCleanup(() => {
            image.widget = null
            frames.delete(id)
          })
          return slot.widget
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
    margin_top: edgeMargin,
    margin_right: 0,
    child: scroll,
  })
  app.add_window(window)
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
    const [, height] = list.measure(Gtk.Orientation.VERTICAL, scroll.width_request)
    const goal = edgeMargin + height + popupSpacing > top ? 1 : 0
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
    const width = Math.max(0, window.get_width() - edgeMargin)
    const height = window.get_height()
    const region = new Cairo.Region()
    if (width > 0 && height > 0) region.unionRectangle({ x: 0, y: 0, width, height })
    surface.set_input_region(region)
  }
  function updateBounds() {
    const output = window.gdkmonitor
    const cardWidth = Math.max(0, window.get_width() - edgeMargin)
    setBounds(
      window.visible && output
        ? {
            monitor: output,
            x: output.get_geometry().width - window.margin_right - window.get_width(),
            y: window.margin_top,
            width: cardWidth,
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
        timeout(transitionDuration, () => {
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
      window.margin_right = Math.round(inset)
      scroll.width_request = cardWidth + edgeMargin
      const maximum = Math.max(1, screen.height - edgeMargin * 2)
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
