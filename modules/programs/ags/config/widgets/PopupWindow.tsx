import app from "ags/gtk4/app"
import { createEffect, onCleanup, type Accessor } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Cairo from "cairo"
import Graphene from "gi://Graphene?version=1.0"
import { popupPlacement, type Rectangle } from "./popup-placement"
import { registerOverlay } from "./overlays"

const maxFrameStep = 24_000

// Places the card in output coordinates for the given animation progress.
export type Place = (
  width: number,
  height: number,
  progress: number,
) => { monitor: Gdk.Monitor; x: number; y: number } | undefined

// Bounds of a bar widget in its output's coordinates.
export function barBounds(widget: Gtk.Widget): Rectangle | undefined {
  const bar = widget.get_root() as Astal.Window | null
  if (!bar?.gdkmonitor) return
  const [valid, bounds] = widget.compute_bounds(bar)
  if (!valid) return
  return {
    x: bar.margin_left + bounds.get_x(),
    y: bar.gdkmonitor.get_geometry().height - bar.margin_bottom - bar.get_height() + bounds.get_y(),
    width: bounds.get_width(),
    height: bounds.get_height(),
  }
}

// Places the card above a bar widget, rising into place as it opens.
export function above(
  anchor: Gtk.Widget,
  {
    align = "center",
    offset = () => 0,
    bounds = () => barBounds(anchor),
  }: {
    align?: "start" | "center"
    offset?: () => number
    bounds?: () => Rectangle | undefined
  } = {},
): Place {
  return (width, height, progress) => {
    const monitor = (anchor.get_root() as Astal.Window | null)?.gdkmonitor
    const anchorBounds = bounds()
    if (!monitor || !anchorBounds) return
    const { x, y } = popupPlacement(
      { ...anchorBounds, y: anchorBounds.y - offset() },
      width,
      height,
      monitor.get_geometry().width,
      align,
    )
    return { monitor, x, y: y + 6 * (1 - progress) }
  }
}

export default function PopupWindow({
  place,
  edge = "left",
  child,
  open,
  onClose,
  name,
  className,
  passive = false,
  overlayGroup,
  onVisibilityChanged,
  onOpenSettled,
  duration = 180,
  closeDuration = duration,
  fade = true,
  size,
  canDismiss = () => true,
}: {
  place: Place
  // The output edge the window stays attached to while its size changes.
  edge?: "left" | "right"
  child: Gtk.Widget
  open: Accessor<boolean>
  onClose?: () => void
  name: string
  className: string
  passive?: boolean
  overlayGroup?: symbol
  onVisibilityChanged?: (visible: boolean) => void
  onOpenSettled?: () => void
  duration?: number
  closeDuration?: number
  fade?: boolean
  // Fixed dimensions for modals whose natural label width should not size the window.
  // Also stops frame ticks once the open animation finishes.
  size?: () => { width: number; height: number }
  // Guards Escape and backdrop clicks while a nested popover is active.
  canDismiss?: () => boolean
}) {
  const dismissOthers = passive ? undefined : registerOverlay(() => onClose?.(), overlayGroup)
  let tick: { widget: Gtk.Widget; id: number } | undefined
  let progress = 0
  let from = 0
  let target = 0
  let elapsedUs = 0
  let lastFrame = 0
  let openSettled = false
  let activeMonitor: Gdk.Monitor | undefined
  let cardX = 0
  let cardY = 0
  let cardWidth = 0
  let cardHeight = 0
  let cancelHandoff: (() => void) | undefined
  const closingCard = new Gtk.Picture({ visible: false, can_target: false })
  const backdropContent = new Gtk.Fixed()
  backdropContent.put(closingCard, 0, 0)
  // Sliding snapshots may extend beyond the output without enlarging the window.
  const backdropLayout = new Gtk.Overlay()
  backdropLayout.add_overlay(backdropContent)
  backdropLayout.set_clip_overlay(backdropContent, true)
  // Keep the outside-click catcher separate so blur only covers the card.
  const backdrop = (
    <window
      namespace="ags-popup-backdrop"
      class={passive ? "PopupBackdrop passive" : "PopupBackdrop"}
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.NONE}
      anchor={
        Astal.WindowAnchor.TOP |
        Astal.WindowAnchor.BOTTOM |
        Astal.WindowAnchor.LEFT |
        Astal.WindowAnchor.RIGHT
      }
    >
      {!passive && (
        <Gtk.GestureClick
          button={0}
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onPressed={(gesture) => {
            if (!target || !canDismiss()) return
            gesture.set_state(Gtk.EventSequenceState.CLAIMED)
            onClose?.()
          }}
        />
      )}
      {backdropLayout}
    </window>
  ) as Astal.Window
  const window = (
    <window
      namespace={`ags-${name}`}
      class={className}
      layer={Astal.Layer.OVERLAY}
      exclusivity={Astal.Exclusivity.IGNORE}
      keymode={Astal.Keymode.NONE}
      anchor={
        Astal.WindowAnchor.TOP |
        (edge === "right" ? Astal.WindowAnchor.RIGHT : Astal.WindowAnchor.LEFT)
      }
      opacity={0}
    >
      {!passive && (
        <Gtk.EventControllerKey
          onKeyPressed={(_controller, key) => {
            if (!target || key !== Gdk.KEY_Escape || !canDismiss()) return false
            onClose?.()
            return true
          }}
        />
      )}
      {child}
    </window>
  ) as Astal.Window
  app.add_window(backdrop)
  app.add_window(window)
  // Observe the window continuously so its last painted frame survives widget
  // invalidations right before closing (such as sensitivity or label changes).
  const windowPaintable = new Gtk.WidgetPaintable({ widget: window })
  if (!passive) {
    const closeRequest = window.connect("close-request", () => {
      if (target) onClose?.()
      return true
    })
    onCleanup(() => window.disconnect(closeRequest))
  }

  function updateInput() {
    const interactive = !passive && target === 1
    const keymode = interactive ? Astal.Keymode.EXCLUSIVE : Astal.Keymode.NONE
    if (window.keymode !== keymode) window.keymode = keymode
    for (const popup of [window, backdrop])
      popup.get_surface()?.set_input_region(interactive ? null : new Cairo.Region())
  }
  for (const popup of [window, backdrop]) {
    let disconnectLayout: (() => void) | undefined
    const realized = popup.connect_after("realize", () => {
      disconnectLayout?.()
      const surface = popup.get_surface()
      if (!surface) return
      const layoutSignal = surface.connect_after("layout", updateInput)
      disconnectLayout = () => surface.disconnect(layoutSignal)
      updateInput()
    })
    const mapped = popup.connect_after("map", updateInput)
    onCleanup(() => {
      popup.disconnect(realized)
      popup.disconnect(mapped)
      disconnectLayout?.()
    })
  }

  function animationsEnabled() {
    return Gtk.Settings.get_default()?.gtk_enable_animations !== false
  }

  function clearTick() {
    if (tick === undefined) return
    tick.widget.remove_tick_callback(tick.id)
    tick = undefined
  }

  function clearHandoff() {
    cancelHandoff?.()
    cancelHandoff = undefined
  }

  function captureWindow() {
    const renderer = window.get_renderer()
    const width = window.get_width()
    const height = window.get_height()
    if (!renderer || width <= 0 || height <= 0) return null
    const scale = window.get_scale_factor()
    const snapshot = new Gtk.Snapshot()
    snapshot.scale(scale, scale)
    windowPaintable.get_current_image().snapshot(snapshot, width, height)
    const node = snapshot.to_node()
    if (!node) return null
    const texture = renderer.render_texture(
      node,
      new Graphene.Rect().init(0, 0, width * scale, height * scale),
    )
    const frame = new Gtk.Snapshot()
    frame.append_texture(texture, new Graphene.Rect().init(0, 0, width, height))
    return frame.to_paintable(new Graphene.Size().init(width, height))
  }

  function measurePlacement(value: number) {
    const fixed = size?.()
    const width = fixed ? fixed.width : child.measure(Gtk.Orientation.HORIZONTAL, -1)[1]
    const height = fixed ? fixed.height : child.measure(Gtk.Orientation.VERTICAL, width)[1]
    const placement = place(width, height, value)
    if (!placement) return
    return { width, height, fixed: Boolean(fixed), ...placement }
  }

  function applyPlacement(placement: NonNullable<ReturnType<typeof measurePlacement>>) {
    const { monitor, width, height, fixed } = placement
    window.gdkmonitor = monitor
    backdrop.gdkmonitor = monitor
    window.name = `${name}-${monitor.connector}`
    backdrop.name = `${name}-backdrop-${monitor.connector}`
    const screen = monitor.get_geometry()
    if (fixed) {
      backdrop.set_default_size(screen.width, screen.height)
      window.set_default_size(width, height)
    } else {
      window.set_size_request(width, height)
    }
    cardWidth = width
    cardHeight = height
    cardX = placement.x
    cardY = placement.y
    // Keep one column onscreen so Wayland continues sending frame callbacks.
    // A negative margin preserves the card's width while it slides offscreen.
    if (edge === "right")
      window.margin_right = Math.max(1 - width, Math.round(screen.width - cardX - width))
    else window.margin_left = Math.max(1 - width, Math.round(cardX))
    window.margin_top = Math.round(cardY)
  }

  function layout() {
    const placement = measurePlacement(progress)
    if (!placement) return false
    applyPlacement(placement)
    return true
  }

  // Blur follows the surface, so slides can animate the real window. Fades
  // need the snapshot handoff because GTK opacity cannot fade compositor blur.
  const handoff = fade
  let shown = false

  function finishClose() {
    clearHandoff()
    clearTick()
    progress = 0
    target = 0
    openSettled = false
    updateInput()
    closingCard.set_visible(false)
    closingCard.paintable = null
    window.opacity = 0
    window.set_visible(false)
    backdrop.set_visible(false)
    if (shown) {
      shown = false
      onVisibilityChanged?.(false)
    }
  }

  function showImmediate() {
    clearHandoff()
    clearTick()
    progress = 1
    const placement = measurePlacement(1)
    if (!placement) return false
    if (activeMonitor && activeMonitor !== placement.monitor) {
      window.set_visible(false)
      backdrop.set_visible(false)
    }
    activeMonitor = placement.monitor
    applyPlacement(placement)
    target = 1
    openSettled = true
    closingCard.set_visible(false)
    closingCard.paintable = null
    window.opacity = 1
    updateInput()
    if (!shown) {
      shown = true
      onVisibilityChanged?.(true)
    }
    if (handoff || !passive) backdrop.set_visible(true)
    window.set_visible(true)
    if (!size) {
      const id = window.add_tick_callback(() => {
        if (!target) return false
        layout()
        return true
      })
      tick = { widget: window, id }
    }
    return true
  }

  createEffect(() => {
    const next = open() ? 1 : 0
    if (next === target) return
    if (next) {
      dismissOthers?.()
      if (!animationsEnabled()) {
        if (!showImmediate()) onClose?.()
        else onOpenSettled?.()
        return
      }
      let placement = measurePlacement(progress)
      if (!placement) {
        onClose?.()
        return
      }
      if (activeMonitor && activeMonitor !== placement.monitor) {
        clearHandoff()
        clearTick()
        progress = 0
        closingCard.set_visible(false)
        closingCard.paintable = null
        window.set_visible(false)
        backdrop.set_visible(false)
        placement = measurePlacement(0)
        if (!placement) {
          onClose?.()
          return
        }
      }
      activeMonitor = placement.monitor
      clearHandoff()
      clearTick()
      target = 1
      openSettled = false
      closingCard.set_visible(false)
      closingCard.paintable = null
      applyPlacement(placement)
      from = progress
      elapsedUs = 0
      lastFrame = 0
      window.opacity = fade ? progress : 1
      updateInput()
      if (!shown) {
        shown = true
        onVisibilityChanged?.(true)
      }
      if (handoff || !passive) backdrop.set_visible(true)
      window.set_visible(true)
    } else {
      const width = window.get_width()
      const height = window.get_height()
      const paintable =
        handoff &&
        animationsEnabled() &&
        progress > 0 &&
        window.get_mapped() &&
        width > 0 &&
        height > 0
          ? captureWindow()
          : null
      clearHandoff()
      clearTick()
      from = progress
      target = 0
      elapsedUs = 0
      lastFrame = 0
      openSettled = false
      updateInput()
      if (!animationsEnabled() || (handoff && !paintable)) {
        finishClose()
        return
      }
      if (handoff && paintable) {
        // Paint the closing snapshot before unmapping the blurred window so the
        // handoff has no empty frame.
        closingCard.paintable = paintable
        closingCard.set_size_request(width, height)
        closingCard.opacity = 1
        backdropContent.move(closingCard, Math.round(cardX), Math.round(cardY))
        closingCard.set_visible(true)
        backdrop.set_visible(true)
        const clock = backdrop.get_frame_clock()
        if (clock) {
          const afterPaint = clock.connect_after("after-paint", () => {
            clearHandoff()
            window.set_visible(false)
          })
          cancelHandoff = () => clock.disconnect(afterPaint)
        } else {
          window.set_visible(false)
        }
      }
    }
    const ticker = next || !handoff ? window : backdrop
    const id = ticker.add_tick_callback((_widget, clock) => {
      const now = clock.get_frame_time()
      if (lastFrame) elapsedUs += Math.min(Math.max(0, now - lastFrame), maxFrameStep)
      lastFrame = now
      const total = (target ? duration : closeDuration) * 1000
      const elapsed = total > 0 ? Math.min(1, elapsedUs / total) : 1
      const eased = !target && fade ? 1 - (1 - elapsed) ** 2 : 1 - (1 - elapsed) ** 3
      progress = from + (target - from) * eased
      if (target || !handoff) {
        window.opacity = fade ? progress : 1
        layout()
      } else {
        closingCard.opacity = from > 0 ? progress / from : 0
        const placement = place(cardWidth, cardHeight, progress)
        if (placement) backdropContent.move(closingCard, placement.x, placement.y)
      }
      if (elapsed < 1) return true
      if (target) {
        if (!openSettled) {
          openSettled = true
          onOpenSettled?.()
        }
        if (!size) return true
        tick = undefined
        return false
      }
      finishClose()
      return false
    })
    tick = { widget: ticker, id }
  })
  onCleanup(() => {
    clearHandoff()
    clearTick()
    windowPaintable.widget = null
    if (shown) onVisibilityChanged?.(false)
    window.destroy()
    backdrop.destroy()
  })
  return { window, backdrop, progress: () => progress, hideImmediate: finishClose, showImmediate }
}
