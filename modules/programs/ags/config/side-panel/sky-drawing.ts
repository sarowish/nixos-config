import { Gdk, type Gtk } from "ags/gtk4"
import Gsk from "gi://Gsk?version=4.0"
import { cloudOutlines } from "./cloud-outlines"
import {
  cloudShapes,
  mixed,
  skyHeight,
  skyWidth,
  stars,
  type Cloud,
  type Rgb,
  type Sky,
} from "./sky"
import { mix } from "./easing"
import { point, rect } from "./still"

/** A line of text on the sky, which has to stay readable. */
export type TextLine = { top: number; bottom: number; right: number }

const outlines = cloudOutlines.map((outline) => Gsk.Path.parse(outline)!)
// Large enough for every outline.
export const cloudBounds = rect(-140, -90, 280, 130)

const white: Rgb = [255, 255, 255]

export const smooth = (value: number) => {
  const part = Math.max(0, Math.min(1, value))
  return part * part * (3 - 2 * part)
}

export const rgba = ([red, green, blue]: Rgb, alpha = 1) =>
  new Gdk.RGBA({ red: red / 255, green: green / 255, blue: blue / 255, alpha })

const stop = (offset: number, color: Gdk.RGBA) => new Gsk.ColorStop({ offset, color })

export function disc(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  radius: number,
  color: Gdk.RGBA,
) {
  const bounds = rect(x - radius, y - radius, radius * 2, radius * 2)
  snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, radius))
  snapshot.append_color(color, bounds)
  snapshot.pop()
}

export function faded(snapshot: Gtk.Snapshot, opacity: number, draw: () => void) {
  if (opacity <= 0) return
  if (opacity < 1) snapshot.push_opacity(opacity)
  draw()
  if (opacity < 1) snapshot.pop()
}

// How much of the lighter sky there is at some shares of its radius.
const glowRadius = 210
const glowStops = [
  [0, 0.32],
  [0.3, 0.2],
  [0.55, 0.09],
  [0.8, 0.02],
  [1, 0],
] as const

function glowAt({ x, y, strength }: Sky["glow"], atX: number, atY: number) {
  const distance = Math.min(1, Math.hypot(atX - x, atY - y) / glowRadius)
  const next = Math.max(
    1,
    glowStops.findIndex(([offset]) => offset >= distance),
  )
  const [[from, before], [to, after]] = [glowStops[next - 1], glowStops[next]]
  return (before + ((after - before) * (distance - from)) / (to - from)) * strength
}

/** How much of the lighter sky shows beside a text that ends at `right`. */
const besideText = (x: number, right: number) => smooth((x - right + 18) / 100)

/** The lighter sky around the sun or moon, where there is no text. */
export function drawAir(snapshot: Gtk.Snapshot, { glow }: Sky, right: number) {
  if (glow.strength <= 0) return
  const bounds = rect(glow.x - glowRadius, glow.y - glowRadius, glowRadius * 2, glowRadius * 2)
  const from = right - 18
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_linear_gradient(
    bounds,
    point(from, 0),
    point(from + 100, 0),
    [0, 0.25, 0.5, 0.75, 1].map((offset) => stop(offset, rgba(white, smooth(offset)))),
  )
  snapshot.pop()
  snapshot.append_radial_gradient(
    bounds,
    point(glow.x, glow.y),
    glowRadius,
    glowRadius,
    0,
    1,
    glowStops.map(([offset, alpha]) => stop(offset, rgba(glow.color, alpha * glow.strength))),
  )
  snapshot.pop()
}

const ringRadii = [88, 66, 46]

/** Where the outermost ring ends when it is at its largest. */
const ringReach = ringRadii[0] * 1.05

/** Flat rings around 0, 0, which slowly grow and shrink one after another. */
function drawRings(
  snapshot: Gtk.Snapshot,
  color: Rgb,
  opacities: number[],
  grown: number,
  seconds: number,
) {
  if (grown <= 0) return
  // They grow out of the disc, and are fully there before they have their size.
  const shown = Math.min(1, grown * 1.3)
  ringRadii.forEach((radius, index) => {
    const breath = (1 - Math.cos((((seconds + index * 0.8) * 2) / 12.5) * Math.PI)) / 2
    const size = mix(24, radius * (1 + breath * 0.05), grown)
    disc(snapshot, 0, 0, size, rgba(color, opacities[index] * shown))
  })
}

/** Draws the sun or moon around 0, 0, in the size that it has on the page. */
function onDisc(
  snapshot: Gtk.Snapshot,
  { x, y, scale, grown }: Sky["sun"] | Sky["moon"],
  seconds: number,
  draw: () => void,
) {
  // It slowly moves up and down, but not while it has no rings yet.
  const bob = -Math.cos((seconds * 2 * Math.PI) / 18) * 2 * grown
  snapshot.save()
  snapshot.translate(point(x, y + bob))
  snapshot.scale(scale, scale)
  draw()
  snapshot.restore()
}

export function drawSun(snapshot: Gtk.Snapshot, sun: Sky["sun"], seconds: number) {
  onDisc(snapshot, sun, seconds, () => {
    drawRings(snapshot, sun.rings, [0.09, 0.11, 0.15], sun.grown, seconds)
    disc(snapshot, 0, 0, 30, rgba(sun.color))
  })
}

const moonRadius = 26
const moonLight: Rgb = [231, 225, 248]
const moonDark: Rgb = [74, 74, 112]
const moonSpot: Rgb = [207, 200, 234]
const moonSpots = [
  [-9, -8, 5.5],
  [7, 3, 7],
  [-6, 11, 3.5],
  [11, -12, 3],
]

/**
 * The lit part of the moon around 0, 0: its outline, and the spots as if they were in it. The lit side
 * points a little down, towards the sun.
 *
 * All points are already turned and mirrored. GTK (4.24) sometimes draws parts of other shapes next to
 * a fill inside a rotated snapshot, when it only redraws an area that ends in the middle of it.
 */
function litMoon(phase: number, south: boolean) {
  const side = phase < 0.5 !== south ? 1 : -1
  const angle = (25 * Math.PI) / 180
  const turned = (x: number, y: number) => [
    side * (x * Math.cos(angle) - y * Math.sin(angle)),
    x * Math.sin(angle) + y * Math.cos(angle),
  ]
  const terminator = Math.cos(phase * 2 * Math.PI)
  const across = Math.abs(terminator) * moonRadius
  const top = turned(0, -moonRadius).join(" ")
  const bottom = turned(0, moonRadius).join(" ")
  // Mirrored arcs go around the other way.
  const sweep = (clockwise: boolean) => (clockwise === side > 0 ? 1 : 0)
  // GTK can't draw an arc as flat as that of a half moon, which is a straight line.
  const back =
    across < 0.1 ? "" : `A${across} ${moonRadius} ${side * 25} 0 ${sweep(terminator <= 0)} ${top}`
  const outline = Gsk.Path.parse(
    `M${top}A${moonRadius} ${moonRadius} 0 0 ${sweep(true)} ${bottom}${back}Z`,
  )!
  const spots = moonSpots.map(([x, y, radius]) => [...turned(x, y), radius])
  return { phase, south, outline, spots }
}

let lastMoon: ReturnType<typeof litMoon> | null = null

/** The moon around 0, 0. */
function drawMoonDisc(snapshot: Gtk.Snapshot, phase: number, south: boolean) {
  // GTK keeps the picture of an outline for as long as the same one is drawn.
  if (lastMoon?.phase !== phase || lastMoon.south !== south) lastMoon = litMoon(phase, south)
  const { outline, spots } = lastMoon
  disc(snapshot, 0, 0, moonRadius, rgba(moonDark))
  snapshot.push_fill(outline, Gsk.FillRule.WINDING)
  snapshot.append_color(
    rgba(moonLight),
    rect(-moonRadius, -moonRadius, moonRadius * 2, moonRadius * 2),
  )
  for (const [x, y, radius] of spots) disc(snapshot, x, y, radius, rgba(moonSpot))
  snapshot.pop()
}

export function drawMoon(snapshot: Gtk.Snapshot, moon: Sky["moon"], seconds: number) {
  const opacities = [0.05, 0.07, 0.09].map((opacity) => opacity * moon.power)
  onDisc(snapshot, moon, seconds, () => {
    drawRings(snapshot, moonLight, opacities, moon.grown, seconds)
    drawMoonDisc(snapshot, moon.phase, moon.south)
  })
}

/** The stars, except behind the text and where the rings of the moon are. */
export function drawStars(snapshot: Gtk.Snapshot, { moon }: Sky, right: number, seconds: number) {
  for (const { x, y, radius, opacity, color, twinkle } of stars) {
    const outside = moon.shown
      ? smooth((Math.hypot(x - moon.x, y - moon.y) - ringReach) / 8 + 1 - moon.shown)
      : 1
    const wave = twinkle
      ? (1 - Math.cos((((seconds + twinkle.offset) * 2) / twinkle.period) * Math.PI)) / 2
      : 0
    const shown = opacity * outside * smooth((x - right) / 6) * (1 - wave * 0.35)
    if (shown > 0.01) disc(snapshot, x, y, radius, rgba(color, shown))
  }
}

/** Draws with the middle of a cloud at 0, 0, and with its outline in its own size. */
export function inCloud(
  snapshot: Gtk.Snapshot,
  index: number,
  x: number,
  y: number,
  scale: number,
  draw: (path: Gsk.Path) => void,
) {
  const { outline, mirrored } = cloudShapes[index]
  snapshot.save()
  snapshot.translate(point(x, y))
  snapshot.scale(mirrored ? -scale : scale, scale)
  draw(outlines[outline])
  snapshot.restore()
}

/**
 * Fills the outline of a cloud, with the middle of the cloud at 0, 0. The colour is solid at the top
 * and melts away towards the base.
 */
function fillCovered(snapshot: Gtk.Snapshot, path: Gsk.Path, { top, low, melt }: Cloud) {
  snapshot.push_fill(path, Gsk.FillRule.WINDING)
  snapshot.append_linear_gradient(cloudBounds, point(0, -52), point(0, 25), [
    stop(0, rgba(top)),
    stop(melt, rgba(low)),
    stop(1, rgba(low, 0)),
  ])
  snapshot.pop()
}

/** How much of a cloud is left behind the text, where small text keeps a contrast of 4.5. */
const behindText = 0.06

/**
 * Fills the outline with a thin edge towards the light and a body that gets darker away from it.
 * Clouds get a little dimmer further from the light.
 */
function fillFair(
  snapshot: Gtk.Snapshot,
  path: Gsk.Path,
  { light }: Sky,
  { scale }: Cloud,
  x: number,
  y: number,
) {
  const distance = Math.hypot(light.x - x, light.y - y) || 1
  let toX = (light.x - x) / distance
  let toY = (light.y - y) / distance - light.up
  const length = Math.hypot(toX, toY) || 1
  toX /= length
  toY /= length
  const dimmed = Math.min(1, distance / 170) * 0.22
  const edge = 5.5 / Math.sqrt(scale)
  snapshot.push_fill(path, Gsk.FillRule.WINDING)
  snapshot.append_color(rgba(mixed(light.lit, light.base, dimmed)), cloudBounds)
  snapshot.save()
  snapshot.translate(point(-toX * edge, -toY * edge))
  snapshot.push_fill(path, Gsk.FillRule.WINDING)
  snapshot.append_linear_gradient(
    cloudBounds,
    point(toX * 34, toY * 34 - 8),
    point(-toX * 30, -toY * 30 - 4),
    [stop(0, rgba(mixed(light.body, light.base, dimmed))), stop(1, rgba(light.base))],
  )
  snapshot.pop()
  snapshot.restore()
  snapshot.pop()
}

/** Where a cloud has to have disappeared: at the end of the lines of text that it passes behind. */
function textBeside(lines: TextLine[], { scale }: Cloud, y: number) {
  if (!lines.length) return -Infinity
  const passed = lines.filter((line) => y - 62 * scale < line.bottom && y + 26 * scale > line.top)
  return Math.max(0, ...(passed.length ? passed : lines).map((line) => line.right))
}

function drawFair(
  snapshot: Gtk.Snapshot,
  path: Gsk.Path,
  sky: Sky,
  cloud: Cloud,
  x: number,
  y: number,
  lines: TextLine[],
  textShown: number,
) {
  const { scale } = cloud
  const right = textBeside(lines, cloud, y)
  const from = right - 16
  const to = right + 53
  if (x - 100 * scale > to) return fillFair(snapshot, path, sky, cloud, x, y)

  const across = (at: number) => point((at - x) / scale, 0)
  const parts = [0, 0.25, 0.5, 0.75, 1]
  // A patch of plain sky hides the rings sooner than the cloud gets solid.
  snapshot.push_fill(path, Gsk.FillRule.WINDING)
  const covering = mix(from, to, 0.55)
  snapshot.append_linear_gradient(
    cloudBounds,
    across(from),
    across(covering),
    parts.map((offset) => {
      const at = mix(from, covering, offset)
      const air = glowAt(sky.glow, at, y) * besideText(at, widest(lines))
      return stop(offset, rgba(mixed(sky.page, sky.glow.color, air), smooth(offset) * textShown))
    }),
  )
  snapshot.pop()
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_linear_gradient(
    cloudBounds,
    across(from),
    across(to),
    parts.map((offset) =>
      stop(offset, rgba(white, mix(mix(1, behindText, textShown), 1, smooth(offset)))),
    ),
  )
  snapshot.pop()
  fillFair(snapshot, path, sky, cloud, x, y)
  snapshot.pop()
}

/**
 * A cloud of any sky, with its middle at `x` and `y`. A fair one is almost gone behind the text. In a
 * covered sky, `drawVeil` makes the text readable. `textShown` is how much of the text is there.
 */
export function drawCloud(
  snapshot: Gtk.Snapshot,
  sky: Sky,
  cloud: Cloud,
  index: number,
  x: number,
  y: number,
  lines: TextLine[],
  textShown = 1,
) {
  const { scale, fair, shown } = cloud
  // While one look turns into the other, both are there.
  faded(snapshot, shown * (1 - fair ** 3), () => {
    inCloud(snapshot, index, x, y, scale, (path) => fillCovered(snapshot, path, cloud))
  })
  faded(snapshot, shown * fair, () => {
    inCloud(snapshot, index, x, y, scale, (path) =>
      drawFair(snapshot, path, sky, cloud, x, y, lines, textShown),
    )
  })
}

export const widest = (lines: TextLine[]) => Math.max(0, ...lines.map((line) => line.right))

// How far a covered sky is calm: at least past the usual temperature, but not so far that a wide one
// hides the whole sky.
const calmLimits = [172, 215]

/** Lets a covered sky end in the page's colour. */
export function drawBottom(snapshot: Gtk.Snapshot, { page }: Sky) {
  const from = 262
  snapshot.append_linear_gradient(
    rect(0, from, skyWidth, skyHeight - from),
    point(0, from),
    point(0, skyHeight),
    [stop(0, rgba(page, 0)), stop(1, rgba(page))],
  )
}

/** Makes a covered sky calmer behind the buttons and the text. */
export function drawVeil(snapshot: Gtk.Snapshot, { page, calm }: Sky, lines: TextLine[]) {
  const top = 138
  snapshot.append_linear_gradient(rect(0, 0, skyWidth, top), point(0, 0), point(0, top), [
    stop(0, rgba(page, 0.7)),
    stop(0.48, rgba(page, 0.62)),
    stop(0.72, rgba(page, 0.25)),
    stop(1, rgba(page, 0)),
  ])
  const right = Math.max(calmLimits[0], Math.min(calmLimits[1], widest(lines)))
  snapshot.append_linear_gradient(
    rect(0, 0, right + 130, skyHeight),
    point(right, 0),
    point(right + 130, 0),
    [0, 0.25, 0.5, 0.75, 1].map((offset) => stop(offset, rgba(page, calm * (1 - smooth(offset))))),
  )
  // Longer lines get their own patch.
  for (const line of lines)
    if (line.right > right + 10) {
      const patch = new Gsk.RoundedRect().init_from_rect(
        rect(-40, line.top - 2, line.right + 44, line.bottom - line.top + 4),
        10,
      )
      const color = rgba(page, calm * 0.8)
      snapshot.append_outset_shadow(patch, color, 0, 0, 14, 20)
      snapshot.push_rounded_clip(patch)
      snapshot.append_color(color, patch.bounds)
      snapshot.pop()
    }
}
