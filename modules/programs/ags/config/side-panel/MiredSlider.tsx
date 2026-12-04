import { createEffect, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import PangoCairo from "gi://PangoCairo?version=1.0"
import type Cairo from "cairo"
import {
  createSliderPointer,
  maximumTemperature,
  minimumTemperature,
  neutralTemperature,
  positionTemperature,
  stepTemperature,
  temperaturePosition,
} from "../services/mired-temperature"

type Color = [number, number, number, number]

const neutralPosition = temperaturePosition(neutralTemperature)
const keyboardSteps = new Map<Gtk.ScrollType, number>([
  [Gtk.ScrollType.STEP_FORWARD, 100],
  [Gtk.ScrollType.STEP_RIGHT, 100],
  [Gtk.ScrollType.STEP_UP, 100],
  [Gtk.ScrollType.STEP_BACKWARD, -100],
  [Gtk.ScrollType.STEP_LEFT, -100],
  [Gtk.ScrollType.STEP_DOWN, -100],
  [Gtk.ScrollType.PAGE_FORWARD, 500],
  [Gtk.ScrollType.PAGE_RIGHT, 500],
  [Gtk.ScrollType.PAGE_UP, 500],
  [Gtk.ScrollType.PAGE_BACKWARD, -500],
  [Gtk.ScrollType.PAGE_LEFT, -500],
  [Gtk.ScrollType.PAGE_DOWN, -500],
])

function color(widget: Gtk.Widget): Color {
  const value = widget.get_color()
  return [value.red, value.green, value.blue, value.alpha]
}

function mix(a: Color, b: Color, amount: number): Color {
  return a.map((value, index) => value + (b[index] - value) * amount) as Color
}

function capsule(cr: Cairo.Context, x: number, y: number, width: number, height: number) {
  const radius = Math.min(width, height) / 2
  cr.newPath()
  cr.arc(x + width - radius, y + radius, radius, -Math.PI / 2, 0)
  cr.arc(x + width - radius, y + height - radius, radius, 0, Math.PI / 2)
  cr.arc(x + radius, y + height - radius, radius, Math.PI / 2, Math.PI)
  cr.arc(x + radius, y + radius, radius, Math.PI, Math.PI * 1.5)
  cr.closePath()
}

function drawAxisLabel(
  cr: Cairo.Context,
  widget: Gtk.Widget,
  text: string,
  x: number,
  height: number,
  align: number,
) {
  const layout = widget.create_pango_layout(text)
  const [textWidth, textHeight] = layout.get_pixel_size()
  cr.moveTo(Math.round(x - textWidth * align), Math.round((height - textHeight) / 2))
  PangoCairo.show_layout(cr, layout)
}

export default function MiredSlider({
  temperature,
  active,
  available,
  onJump,
  onScrub,
  onStep,
  onDragEnd,
}: {
  temperature: Accessor<number | null>
  active: Accessor<boolean>
  available: Accessor<boolean>
  onJump: (kelvin: number, pointerHeld: boolean) => void
  onScrub: (kelvin: number) => void
  onStep: (kelvin: number) => void
  onDragEnd: () => void
}) {
  const scale = new Gtk.Scale({
    css_classes: ["mired-slider"],
    orientation: Gtk.Orientation.HORIZONTAL,
    draw_value: false,
    has_origin: false,
    hexpand: true,
    round_digits: -1,
    tooltip_text: "Colour temperature · 1000–25000 K",
    adjustment: new Gtk.Adjustment({
      lower: 0,
      upper: 1,
      step_increment: 0.005,
      page_increment: 0.025,
    }),
  })
  // GTK supplies magnetic dragging and coarse keyboard stops at neutral white (6500 K).
  // Its native marker is hidden; the painted notch and axis label below mark it instead.
  scale.add_mark(neutralPosition, Gtk.PositionType.BOTTOM, null)
  scale.update_property([Gtk.AccessibleProperty.LABEL], ["Colour temperature"])

  const drawing = new Gtk.DrawingArea({
    css_classes: ["mired-paint"],
    can_target: false,
    accessible_role: Gtk.AccessibleRole.PRESENTATION,
  })
  const axis = new Gtk.DrawingArea({
    css_classes: ["mired-axis"],
    content_height: 15,
    hexpand: true,
    can_target: false,
    accessible_role: Gtk.AccessibleRole.PRESENTATION,
  })
  const redraw = () => {
    drawing.queue_draw()
    axis.queue_draw()
  }

  let hover = 0
  let from = 0
  let target = 0
  let started = 0
  let tick: number | undefined
  const pointer = createSliderPointer()

  const trackHeight = 22
  const positionCenterX = (startX: number, span: number, position: number) =>
    span <= trackHeight
      ? startX + span / 2
      : startX + trackHeight / 2 + position * (span - trackHeight)

  drawing.set_draw_func((widget, cr, _width, height) => {
    const bounds = scale.get_range_rect()
    if (bounds.width <= 0) return
    const y = (height - trackHeight) / 2
    const foreground = color(scale)
    const track: Color = [foreground[0], foreground[1], foreground[2], foreground[3] * 0.08]
    const dimmed: Color = [foreground[0], foreground[1], foreground[2], foreground[3] * 0.3]

    capsule(cr, bounds.x, y, bounds.width, trackHeight)
    cr.setSourceRGBA(...track)
    cr.fill()

    const position = Math.max(0, Math.min(1, scale.get_value()))
    const thumbWidth = Math.min(bounds.width, trackHeight + hover * 4)
    const thumbCenter = positionCenterX(bounds.x, bounds.width, position)
    const thumbX = Math.max(
      bounds.x,
      Math.min(bounds.x + bounds.width - thumbWidth, thumbCenter - thumbWidth / 2),
    )

    const notchCenter = positionCenterX(bounds.x, bounds.width, neutralPosition)
    const notchVisibility = Math.max(
      0,
      Math.min(1, (Math.abs(thumbCenter - notchCenter) - thumbWidth / 2) / 6),
    )
    if (notchVisibility > 0) {
      const notch: Color = [
        foreground[0],
        foreground[1],
        foreground[2],
        foreground[3] * 0.26 * notchVisibility,
      ]
      capsule(cr, notchCenter - 1, y + 5, 2, trackHeight - 10)
      cr.setSourceRGBA(...notch)
      cr.fill()
    }

    const baseFill = active.peek() ? color(widget) : dimmed
    const fill = hover > 0 && active.peek() ? mix(baseFill, foreground, hover * 0.14) : baseFill

    capsule(cr, thumbX, y, thumbWidth, trackHeight)
    cr.setSourceRGBA(...fill)
    cr.fill()
  })

  axis.set_draw_func((widget, cr, width, height) => {
    const bounds = scale.get_range_rect()
    const startX = bounds.width > 0 ? bounds.x : 0
    const span = bounds.width > 0 ? bounds.width : width
    if (span <= 0) return
    cr.setSourceRGBA(...color(widget))
    drawAxisLabel(cr, widget, "Warm", startX, height, 0)
    drawAxisLabel(cr, widget, "6500 K", positionCenterX(startX, span, neutralPosition), height, 0.5)
    drawAxisLabel(cr, widget, "Cool", startX + span, height, 1)
  })

  function stopAnimation() {
    if (tick !== undefined) scale.remove_tick_callback(tick)
    tick = undefined
  }

  function updateHover() {
    const flags = scale.get_state_flags()
    const next =
      scale.is_sensitive() &&
      flags & (Gtk.StateFlags.PRELIGHT | Gtk.StateFlags.FOCUS_VISIBLE | Gtk.StateFlags.ACTIVE)
        ? 1
        : 0
    if (next === target) return
    from = hover
    target = next
    started = GLib.get_monotonic_time()
    if (!scale.get_mapped() || !Gtk.Settings.get_default()?.gtk_enable_animations) {
      stopAnimation()
      hover = target
      redraw()
      return
    }
    if (tick !== undefined) return
    tick = scale.add_tick_callback((_widget, clock) => {
      const elapsed = Math.max(0, Math.min(1, (clock.get_frame_time() - started) / 130_000))
      hover = from + (target - from) * (1 - (1 - elapsed) ** 3)
      redraw()
      if (elapsed < 1) return true
      tick = undefined
      return false
    })
  }

  const endPointer = () => {
    if (pointer.release()) onDragEnd()
  }
  // Observe raw pointer events without claiming the sequence so Gtk.Range's
  // internal drag gesture cannot cancel our click-vs-drag tracking.
  const pointerController = new Gtk.EventControllerLegacy({
    name: "mired-pointer",
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  const pointerEvent = pointerController.connect("event", (_controller, event) => {
    const type = event.get_event_type()
    if (
      type === Gdk.EventType.BUTTON_PRESS &&
      event instanceof Gdk.ButtonEvent &&
      event.get_button() === Gdk.BUTTON_PRIMARY
    ) {
      const [ok, x, y] = event.get_position()
      pointer.press(ok ? x : 0, ok ? y : 0)
    } else if (type === Gdk.EventType.TOUCH_BEGIN) {
      const [ok, x, y] = event.get_position()
      pointer.press(ok ? x : 0, ok ? y : 0)
    } else if (type === Gdk.EventType.MOTION_NOTIFY || type === Gdk.EventType.TOUCH_UPDATE) {
      const [ok, x, y] = event.get_position()
      if (ok) pointer.move(x, y)
    } else if (
      (type === Gdk.EventType.BUTTON_RELEASE &&
        event instanceof Gdk.ButtonEvent &&
        event.get_button() === Gdk.BUTTON_PRIMARY) ||
      type === Gdk.EventType.TOUCH_END ||
      type === Gdk.EventType.TOUCH_CANCEL
    ) {
      endPointer()
    }
    return false
  })
  scale.add_controller(pointerController)

  const stateChanged = scale.connect("state-flags-changed", updateHover)
  const unmapped = scale.connect("unmap", () => {
    stopAnimation()
    hover = target = 0
    endPointer()
    redraw()
  })
  const changed = scale.connect("change-value", (_scale, kind, value) => {
    if (!available.peek()) return true
    const current = temperature.peek() ?? neutralTemperature
    if (kind === Gtk.ScrollType.JUMP) {
      const kelvin = positionTemperature(value)
      const mode = pointer.jump(kelvin)
      if (mode === "noop") return true
      if (mode === "scrub") onScrub(kelvin)
      else onJump(kelvin, mode === "click")
      return true
    }
    if (kind === Gtk.ScrollType.START) {
      onStep(minimumTemperature)
      return true
    }
    if (kind === Gtk.ScrollType.END) {
      onStep(maximumTemperature)
      return true
    }
    const delta = keyboardSteps.get(kind)
    if (delta !== undefined) {
      const crossedNeutral =
        Math.abs(value - neutralPosition) < 1e-6 &&
        ((delta > 0 && current < neutralTemperature) || (delta < 0 && current > neutralTemperature))
      onStep(crossedNeutral ? neutralTemperature : stepTemperature(current, delta))
      return true
    }
    onStep(positionTemperature(value))
    return true
  })

  createEffect(() => {
    const kelvin = temperature()
    const isAvailable = available()
    scale.sensitive = isAvailable
    scale.set_value(kelvin === null ? neutralPosition : temperaturePosition(kelvin))
    scale.update_property(
      [Gtk.AccessibleProperty.VALUE_TEXT],
      [isAvailable && kelvin !== null ? `${kelvin} kelvins` : "Unavailable"],
    )
    active()
    redraw()
  })

  onCleanup(() => {
    stopAnimation()
    pointerController.disconnect(pointerEvent)
    scale.remove_controller(pointerController)
    scale.disconnect(stateChanged)
    scale.disconnect(unmapped)
    scale.disconnect(changed)
    drawing.set_draw_func(null)
    axis.set_draw_func(null)
  })

  const overlay = new Gtk.Overlay({ hexpand: true, child: scale })
  overlay.add_overlay(drawing)

  return (
    <box class="mired-slider-box" orientation={Gtk.Orientation.VERTICAL} spacing={4}>
      {overlay}
      {axis}
    </box>
  ) as Gtk.Box
}
