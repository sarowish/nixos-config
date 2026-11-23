import { createEffect, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import PangoCairo from "gi://PangoCairo?version=1.0"
import Cairo from "cairo"
import {
  moonPhase,
  sunPosition,
  windDirection,
  type WeatherDay,
  type WeatherQuarter,
} from "../services/weather-state"
import { color, weatherColors } from "./weather-colors"

type Ink = ReturnType<typeof color>

function ink(cr: Cairo.Context, value: Ink, alpha = 1) {
  cr.setSourceRGBA(value.red, value.green, value.blue, value.alpha * alpha)
}
function label(
  cr: Cairo.Context,
  widget: Gtk.Widget,
  value: string,
  x: number,
  y: number,
  align = 0,
) {
  const layout = widget.create_pango_layout(value)
  const [width] = layout.get_pixel_size()
  cr.moveTo(x - width * align, y)
  PangoCairo.show_layout(cr, layout)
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

/**
 * A drawing area that redraws and updates its accessible label whenever the accessors it reads
 * change.
 */
function drawing(
  options: { width?: number; height: number; className: string; hexpand?: boolean },
  draw: (widget: Gtk.Widget, cr: Cairo.Context, width: number, height: number) => void,
  describe?: () => string,
) {
  const area = new Gtk.DrawingArea({
    content_width: options.width ?? 0,
    content_height: options.height,
    hexpand: options.hexpand ?? options.width === undefined,
    valign: Gtk.Align.CENTER,
    css_classes: [options.className],
    accessible_role: describe ? Gtk.AccessibleRole.IMG : Gtk.AccessibleRole.PRESENTATION,
  })
  area.set_draw_func((widget, cr, width, height) => {
    if (width > 0 && height > 0) draw(widget, cr, width, height)
  })
  return {
    area,
    track(...sources: Accessor<unknown>[]) {
      createEffect(() => {
        for (const source of sources) source()
        if (describe) area.update_property([Gtk.AccessibleProperty.LABEL], [describe()])
        area.queue_draw()
      })
      onCleanup(() => area.set_draw_func(null))
      return area
    },
  }
}

export function WindCompass({ direction }: { direction: Accessor<number | null> }) {
  return drawing(
    { width: 54, height: 60, className: "wind-compass" },
    (widget, cr, width, height) => {
      const cx = width / 2,
        cy = height / 2 + 4,
        fg = widget.get_color(),
        degrees = direction.peek()
      ink(cr, fg, 0.14)
      cr.setLineWidth(1)
      cr.arc(cx, cy, 20, 0, Math.PI * 2)
      cr.stroke()
      for (let tick = 0; tick < 16; tick++) {
        const angle = (tick * Math.PI) / 8
        const inner = tick % 4 === 0 ? 15.5 : 17.5
        ink(cr, fg, tick % 4 === 0 ? 0.35 : 0.16)
        cr.moveTo(cx + Math.sin(angle) * inner, cy - Math.cos(angle) * inner)
        cr.lineTo(cx + Math.sin(angle) * 20, cy - Math.cos(angle) * 20)
        cr.stroke()
      }
      ink(cr, fg, 0.55)
      label(cr, widget, "N", cx, 0, 0.5)
      if (degrees === null) return
      // The arrow points downwind: wind from the north blows towards the south.
      cr.save()
      cr.translate(cx, cy)
      cr.rotate(((degrees + 180) * Math.PI) / 180)
      ink(cr, color(weatherColors.wind))
      cr.setLineWidth(2.5)
      cr.setLineCap(Cairo.LineCap.ROUND)
      cr.moveTo(0, 12)
      cr.lineTo(0, -6)
      cr.stroke()
      cr.moveTo(0, -14)
      cr.lineTo(-5, -5)
      cr.lineTo(5, -5)
      cr.closePath()
      cr.fill()
      cr.restore()
    },
    () =>
      direction() === null
        ? "Wind direction unavailable"
        : `Wind from ${windDirection(direction())}`,
  ).track(direction)
}

/** An open ring for a 0–1 fraction, such as an index against its scale. */
export function Gauge({
  fraction,
  tint,
  text,
  description,
}: {
  fraction: Accessor<number | null>
  tint: Accessor<string>
  text: Accessor<string>
  description: Accessor<string>
}) {
  const start = Math.PI * 0.75,
    sweep = Math.PI * 1.5
  return drawing(
    { width: 76, height: 76, className: "weather-gauge" },
    (widget, cr, width, height) => {
      const cx = width / 2,
        cy = height / 2 + 3,
        radius = 31,
        fg = widget.get_color(),
        value = fraction.peek()
      cr.setLineWidth(7)
      cr.setLineCap(Cairo.LineCap.ROUND)
      ink(cr, fg, 0.1)
      cr.arc(cx, cy, radius, start, start + sweep)
      cr.stroke()
      if (value !== null) {
        ink(cr, color(tint.peek()))
        cr.arc(cx, cy, radius, start, start + sweep * Math.max(0.02, Math.min(1, value)))
        cr.stroke()
      }
      const layout = widget.create_pango_layout(text.peek())
      const font = widget.get_pango_context().get_font_description()!.copy()!
      font.set_absolute_size(22 * Pango.SCALE)
      font.set_weight(Pango.Weight.SEMIBOLD)
      layout.set_font_description(font)
      const [textWidth, textHeight] = layout.get_pixel_size()
      ink(cr, fg)
      cr.moveTo(cx - textWidth / 2, cy - textHeight / 2)
      PangoCairo.show_layout(cr, layout)
    },
    () => description(),
  ).track(fraction, tint, text, description)
}

/** A thin capsule filled to a 0–1 fraction. */
export function Meter({
  fraction,
  tint,
}: {
  fraction: Accessor<number | null>
  tint: string | Accessor<string>
}) {
  return drawing({ height: 6, className: "weather-meter" }, (widget, cr, width, height) => {
    ink(cr, widget.get_color(), 0.1)
    capsule(cr, 0, 0, width, height)
    cr.fill()
    const value = fraction.peek()
    if (value === null || value <= 0) return
    ink(cr, color(typeof tint === "string" ? tint : tint.peek()))
    capsule(cr, 0, 0, Math.max(height, width * Math.min(1, value)), height)
    cr.fill()
  }).track(fraction, typeof tint === "string" ? fraction : tint)
}

/** Equal bands for each level of a scale, with a marker at the current position. */
export function LevelRail({
  colors,
  position,
}: {
  colors: readonly string[]
  /** Position along the rail, 0–1. */
  position: Accessor<number | null>
}) {
  return drawing({ height: 12, className: "weather-rail" }, (widget, cr, width, height) => {
    const gap = 3,
      bar = 4,
      top = (height - bar) / 2
    const band = (width - gap * (colors.length - 1)) / colors.length
    colors.forEach((value, index) => {
      ink(cr, color(value), 0.85)
      capsule(cr, index * (band + gap), top, band, bar)
      cr.fill()
    })
    const at = position.peek()
    if (at === null) return
    const x = Math.max(height / 2, Math.min(width - height / 2, at * width))
    ink(cr, widget.get_color())
    cr.arc(x, height / 2, height / 2 - 1, 0, Math.PI * 2)
    cr.fill()
    ink(cr, color("#000000"), 0.35)
    cr.setLineWidth(1.5)
    cr.arc(x, height / 2, height / 2 - 1, 0, Math.PI * 2)
    cr.stroke()
  }).track(position)
}

export type MoonPath = { state: "up"; progress: number } | { state: "down" | "unknown" }

/** Sun and moon paths across the sky, with each body's current position while it is up. */
export function SkyPath({
  day,
  moon,
  now,
}: {
  day: Accessor<WeatherDay | undefined>
  moon: Accessor<MoonPath>
  now: Accessor<number>
}) {
  return drawing(
    { height: 104, className: "sky-path" },
    (widget, cr, width, height) => {
      const left = 18,
        right = width - 18,
        base = height - 14
      const fg = widget.get_color()
      const sun = sunPosition(day.peek(), now.peek()),
        lunar = moon.peek()
      const arc = (rise: number, until: number) => {
        for (let i = 0; i <= 64; i++) {
          const t = (i / 64) * until,
            x = left + (right - left) * t,
            y = base - Math.sin(t * Math.PI) * rise
          if (!i) cr.moveTo(x, y)
          else cr.lineTo(x, y)
        }
      }
      const position = (rise: number, progress: number) => ({
        x: left + (right - left) * progress,
        y: base - Math.sin(progress * Math.PI) * rise,
      })
      ink(cr, fg, 0.12)
      cr.setLineWidth(1)
      cr.moveTo(4, base)
      cr.lineTo(width - 4, base)
      cr.stroke()
      // The moon's path sits inside the sun's, as a reading aid rather than true altitude.
      const moonRise = base - 30,
        sunRise = base - 8
      cr.setLineWidth(2)
      cr.setDash([2, 5], 0)
      cr.setLineCap(Cairo.LineCap.ROUND)
      ink(cr, color(weatherColors.moon), 0.35)
      arc(moonRise, 1)
      cr.stroke()
      cr.setDash([], 0)
      ink(cr, fg, 0.16)
      arc(sunRise, 1)
      cr.stroke()
      if (sun.state === "day" && sun.progress !== null) {
        const gradient = new Cairo.LinearGradient(0, base - sunRise, 0, base)
        const sunInk = color(weatherColors.sun)
        gradient.addColorStopRGBA(0, sunInk.red, sunInk.green, sunInk.blue, 0.22)
        gradient.addColorStopRGBA(1, sunInk.red, sunInk.green, sunInk.blue, 0)
        arc(sunRise, sun.progress)
        const end = position(sunRise, sun.progress)
        cr.lineTo(end.x, base)
        cr.lineTo(left, base)
        cr.closePath()
        cr.setSource(gradient)
        cr.fill()
        ink(cr, sunInk)
        cr.setLineWidth(2.5)
        arc(sunRise, sun.progress)
        cr.stroke()
      }
      if (lunar.state === "up") {
        const at = position(moonRise, Math.max(0, Math.min(1, lunar.progress)))
        ink(cr, color(weatherColors.moon))
        cr.arc(at.x, at.y, 6, 0, Math.PI * 2)
        cr.fill()
      }
      if (sun.state === "day" && sun.progress !== null) {
        const at = position(sunRise, sun.progress)
        ink(cr, color(weatherColors.sun), 0.25)
        cr.arc(at.x, at.y, 12, 0, Math.PI * 2)
        cr.fill()
        ink(cr, color(weatherColors.sun))
        cr.arc(at.x, at.y, 7, 0, Math.PI * 2)
        cr.fill()
      }
    },
    () => {
      const sun = sunPosition(day(), now())
      const sunText =
        sun.state === "day"
          ? "Sun above the horizon"
          : sun.state === "polar-day"
            ? "Sun stays above the horizon"
            : sun.state === "polar-night"
              ? "Sun stays below the horizon"
              : sun.state === "night"
                ? "Sun below the horizon"
                : "Sun times unavailable"
      const lunar = moon()
      return `${sunText}; ${lunar.state === "up" ? "moon above the horizon" : lunar.state === "down" ? "moon below the horizon" : "moon times unavailable"}`
    },
  ).track(day, moon, now)
}

/**
 * Adds the moon's lit part, centred on the origin, to a new path. In the southern hemisphere the
 * waxing moon is lit from the left.
 */
export function litMoon(cr: Cairo.Context, radius: number, phase: number, south: boolean) {
  cr.save()
  if (moonPhase(phase).waxing === south) cr.scale(-1, 1)
  // Lit limb on the right, closed by the terminator: an ellipse whose width follows the phase.
  const terminator = Math.cos(phase * 2 * Math.PI)
  cr.newPath()
  cr.arc(0, 0, radius, -Math.PI / 2, Math.PI / 2)
  for (let i = 0; i <= 32; i++) {
    const angle = Math.PI / 2 - (i / 32) * Math.PI
    cr.lineTo(radius * terminator * Math.cos(angle), radius * Math.sin(angle))
  }
  cr.closePath()
  cr.restore()
}

/** The moon's lit portion as seen from the given hemisphere. */
export function MoonDisc({
  phase,
  south,
}: {
  phase: Accessor<number | null>
  south: Accessor<boolean>
}) {
  return drawing({ width: 34, height: 34, className: "moon-disc" }, (widget, cr, width, height) => {
    const value = phase.peek(),
      radius = 14
    cr.translate(width / 2, height / 2)
    ink(cr, widget.get_color(), 0.12)
    cr.arc(0, 0, radius, 0, Math.PI * 2)
    cr.fill()
    if (value === null) return
    litMoon(cr, radius, value, south.peek())
    ink(cr, color(weatherColors.moon))
    cr.fill()
  }).track(phase, south)
}

/** Quarter-hour precipitation for the next two hours. */
export function NowcastBars({
  quarters,
  snow,
  now,
  summary,
}: {
  quarters: Accessor<WeatherQuarter[]>
  snow: Accessor<boolean>
  now: Accessor<number>
  summary: Accessor<string>
}) {
  const span = 2 * 3600
  return drawing(
    { height: 64, className: "nowcast-bars" },
    (widget, cr, width, height) => {
      const items = quarters.peek(),
        fg = widget.get_color()
      const base = height - 20
      const maximum = Math.max(0.5, ...items.map((item) => item.precipitation ?? 0))
      // Bars keep their place in time when fewer than eight quarters remain.
      const step = (width * 900) / span
      const start = (item: WeatherQuarter) =>
        Math.max(0, ((item.time - 900 - now.peek() / 1000) / span) * width)
      ink(cr, fg, 0.12)
      cr.setLineWidth(1)
      cr.moveTo(0, base + 0.5)
      cr.lineTo(width, base + 0.5)
      cr.stroke()
      items.forEach((item) => {
        if (!item.precipitation) return
        const barHeight = Math.max(3, (item.precipitation / maximum) * (base - 4))
        ink(cr, color(snow.peek() ? weatherColors.snow : weatherColors.rain), 0.9)
        capsule(cr, start(item) + step * 0.18, base - barHeight, step * 0.64, barHeight + 3)
        cr.fill()
      })
      ink(cr, fg, 0.55)
      const marks = [
        [0, "Now"],
        [0.5, "+1 h"],
        [1, "+2 h"],
      ] as const
      for (const [at, text] of marks) label(cr, widget, text, at * width, base + 4, at)
    },
    () => summary(),
  ).track(quarters, snow, now, summary)
}
