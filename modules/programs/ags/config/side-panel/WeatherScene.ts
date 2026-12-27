import { createEffect, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import type Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import { weatherSceneKind, type WeatherSceneKind } from "../services/weather-state"
import { motionAllowed } from "./Motion"
import { drawStill, point, rect, renderStill, type Still } from "./still"
import { blend, color, weatherColors, withAlpha } from "./weather-colors"
import type { SkyEntrance } from "./weather-transition"
import { litMoon } from "./WeatherGraphs"
import {
  celestialPositions,
  cloudLayerCount,
  lightningPulse,
  lunarIllumination,
  rainTiltDegrees,
  sceneFrameIntervalUs,
} from "./weather-scene-math"

/** What the scene shows; everything but `code` and `day` may be unknown. */
export type SceneWeather = {
  code: number | null
  day: boolean
  wind: number | null
  /** Percent of the sky. */
  cloudCover: number | null
  /** Liquid-equivalent precipitation this hour, in millimetres. */
  intensity: number | null
  /** Progress of the sun from sunrise to sunset while it is up. */
  sun: number | null
  /** 1 at sunrise or sunset, fading to 0 an hour away. */
  twilight: number
  /** Progress of the moon from moonrise to moonset while it is up. */
  moon: number | null
  phase: number | null
  south: boolean
}

type RimLight = {
  x: number
  y: number
  rim: Gdk.RGBA
  scatter: Gdk.RGBA
  strength: number
}

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value))

function rounded(snapshot: Gtk.Snapshot, bounds: Graphene.Rect, radius: number, fill: Gdk.RGBA) {
  snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, radius))
  snapshot.append_color(fill, bounds)
  snapshot.pop()
}

function disc(snapshot: Gtk.Snapshot, x: number, y: number, radius: number, fill: Gdk.RGBA) {
  rounded(snapshot, rect(x - radius, y - radius, radius * 2, radius * 2), radius, fill)
}

function ellipticalGlow(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: Gdk.RGBA,
  strength: number,
) {
  snapshot.append_radial_gradient(rect(x - rx, y - ry, rx * 2, ry * 2), point(x, y), rx, ry, 0, 1, [
    new Gsk.ColorStop({ offset: 0, color: withAlpha(fill, strength) }),
    new Gsk.ColorStop({ offset: 0.45, color: withAlpha(fill, strength * 0.52) }),
    new Gsk.ColorStop({ offset: 0.78, color: withAlpha(fill, strength * 0.14) }),
    new Gsk.ColorStop({ offset: 1, color: withAlpha(fill, 0) }),
  ])
}

const strokes = new Map<number, Gsk.Stroke>()
function strokeOf(width: number) {
  let value = strokes.get(width)
  if (!value) {
    value = Gsk.Stroke.new(width)
    strokes.set(width, value)
  }
  return value
}

/** Lazily cached sculpted asymmetric cumulus contours (flat base, varied billowing tops). */
let cachedCumulus: Gsk.Path[] | undefined
function cumulusPaths(): Gsk.Path[] {
  if (cachedCumulus) return cachedCumulus
  const build = (draw: (b: Gsk.PathBuilder) => void) => {
    const builder = Gsk.PathBuilder.new()
    draw(builder)
    builder.close()
    return builder.to_path()
  }
  cachedCumulus = [
    build((b) => {
      b.move_to(-92, 24)
      b.cubic_to(-104, 24, -108, 6, -92, 0)
      b.cubic_to(-86, -18, -64, -22, -48, -12)
      b.cubic_to(-36, -42, 4, -48, 26, -24)
      b.cubic_to(46, -34, 74, -20, 78, 0)
      b.cubic_to(96, 2, 102, 24, 84, 24)
    }),
    build((b) => {
      b.move_to(-112, 22)
      b.cubic_to(-124, 22, -122, 2, -102, -2)
      b.cubic_to(-92, -26, -60, -32, -40, -16)
      b.cubic_to(-22, -46, 26, -44, 44, -18)
      b.cubic_to(64, -28, 92, -14, 96, 4)
      b.cubic_to(114, 6, 118, 22, 98, 22)
    }),
    build((b) => {
      b.move_to(-82, 20)
      b.cubic_to(-94, 20, -96, 4, -80, -2)
      b.cubic_to(-70, -28, -36, -34, -18, -16)
      b.cubic_to(-4, -36, 32, -32, 44, -10)
      b.cubic_to(60, -16, 78, -4, 80, 8)
      b.cubic_to(92, 10, 94, 20, 78, 20)
    }),
  ]
  return cachedCumulus
}

function circlePath(x: number, y: number, radius: number) {
  const builder = Gsk.PathBuilder.new()
  builder.add_circle(point(x, y), radius)
  return builder.to_path()
}

function pushHorizontalHeroMask(
  snapshot: Gtk.Snapshot,
  width: number,
  height: number,
  left: number,
  mid: number,
  fullStop = 0.68,
) {
  const white = color("#ffffff")
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_linear_gradient(rect(0, 0, width, height), point(0, 0), point(width, 0), [
    new Gsk.ColorStop({ offset: 0, color: withAlpha(white, left) }),
    new Gsk.ColorStop({ offset: 0.36, color: withAlpha(white, mid) }),
    new Gsk.ColorStop({ offset: fullStop, color: white }),
  ])
  snapshot.pop()
}

function drawSun(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  radius: number,
  low: number,
  showRings: boolean,
  t: number,
) {
  const core = color("#fff7dc")
  const mid = blend(color(weatherColors.sun), color("#fbc072"), low * 0.65)
  const rim = blend(color("#ef9e5c"), color("#e87c4f"), low * 0.7)
  const warm = blend(color(weatherColors.sun), color("#ef9e5c"), low * 0.75)
  const breathe = Math.sin(t * 0.5) * 3

  // Wide atmospheric glow extending smoothly beyond the outer ring.
  const outerR = radius * 6.4 + breathe * 1.4
  snapshot.append_radial_gradient(
    rect(x - outerR, y - outerR, outerR * 2, outerR * 2),
    point(x, y),
    outerR,
    outerR,
    0,
    1,
    [
      new Gsk.ColorStop({ offset: 0, color: withAlpha(warm, 0.28 + low * 0.05) }),
      new Gsk.ColorStop({ offset: 0.38, color: withAlpha(warm, 0.15 + low * 0.04) }),
      new Gsk.ColorStop({ offset: 0.68, color: withAlpha(warm, 0.05 + low * 0.015) }),
      new Gsk.ColorStop({ offset: 1, color: withAlpha(warm, 0) }),
    ],
  )

  // Subtle concentric glass halos on clear skies; omitted when clouds pass in front of the sun.
  if (showRings) {
    for (const [rad, fillAlpha, strokeAlpha] of [
      [radius * 2.4 + breathe * 0.5, 0.035, 0.06],
      [radius * 1.62 + breathe * 0.3, 0.065, 0.12],
    ] as const) {
      const ring = circlePath(x, y, rad)
      snapshot.append_fill(ring, Gsk.FillRule.WINDING, withAlpha(warm, fillAlpha))
      snapshot.append_stroke(ring, strokeOf(1), withAlpha(core, strokeAlpha))
    }
  }

  // Crisp 3D-shaded solar disc with upper-left specular highlight.
  const bounds = rect(x - radius, y - radius, radius * 2, radius * 2)
  snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, radius))
  const hx = x - radius * 0.32,
    hy = y - radius * 0.32,
    hr = radius * 1.38
  snapshot.append_radial_gradient(bounds, point(hx, hy), hr, hr, 0, 1, [
    new Gsk.ColorStop({ offset: 0, color: core }),
    new Gsk.ColorStop({ offset: 0.48, color: mid }),
    new Gsk.ColorStop({ offset: 1, color: withAlpha(rim, 0.96) }),
  ])
  snapshot.pop()

  if (showRings)
    snapshot.append_stroke(circlePath(x, y, radius - 0.5), strokeOf(1), withAlpha(core, 0.45))
}

function drawMoon(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  radius: number,
  phase: number | null,
  south: boolean,
  day: boolean,
  t: number,
) {
  const ink = color(weatherColors.moon)
  const illumination = lunarIllumination(phase)
  const auraFactor = 0.35 + 0.65 * illumination

  snapshot.push_opacity(day ? 0.42 : 1)
  if (!day) {
    const auraR = radius * 5.2 + Math.sin(t * 0.45) * 2.5
    const aura = color("#c7cff5")
    snapshot.append_radial_gradient(
      rect(x - auraR, y - auraR, auraR * 2, auraR * 2),
      point(x, y),
      auraR,
      auraR,
      0,
      1,
      [
        new Gsk.ColorStop({ offset: 0, color: withAlpha(aura, 0.29 * auraFactor) }),
        new Gsk.ColorStop({ offset: 0.4, color: withAlpha(aura, 0.13 * auraFactor) }),
        new Gsk.ColorStop({ offset: 0.74, color: withAlpha(aura, 0.04 * auraFactor) }),
        new Gsk.ColorStop({ offset: 1, color: withAlpha(aura, 0) }),
      ],
    )
  }

  // The unlit side stays faintly visible, as earthshine does.
  disc(snapshot, x, y, radius, withAlpha(ink, 0.11))
  const cr = snapshot.append_cairo(
    rect(x - radius - 1, y - radius - 1, radius * 2 + 2, radius * 2 + 2),
  )
  cr.translate(x, y)
  // Without a phase, draw a crescent rather than invent a full moon.
  litMoon(cr, radius, phase ?? 0.2, south)
  cr.setSourceRGBA(ink.red, ink.green, ink.blue, 0.96)
  cr.fill()
  cr.$dispose()
  snapshot.pop()
}

type CloudInstance = {
  path: Gsk.Path
  x: number
  y: number
  scale: number
  top: Gdk.RGBA
  bottom: Gdk.RGBA
  alpha: number
}

function drawCloudRimHalos(
  snapshot: Gtk.Snapshot,
  clouds: CloudInstance[],
  rimLight: RimLight,
  blur: number,
) {
  const near = clouds.filter((item) => Math.hypot(item.x - rimLight.x, item.y - rimLight.y) < 190)
  if (!near.length) return

  const white = color("#ffffff")
  const proxR = 98
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_radial_gradient(
    rect(rimLight.x - proxR, rimLight.y - proxR, proxR * 2, proxR * 2),
    point(rimLight.x, rimLight.y),
    proxR,
    proxR,
    0,
    1,
    [
      new Gsk.ColorStop({ offset: 0, color: white }),
      new Gsk.ColorStop({ offset: 0.45, color: withAlpha(white, 0.54) }),
      new Gsk.ColorStop({ offset: 0.78, color: withAlpha(white, 0.11) }),
      new Gsk.ColorStop({ offset: 1, color: withAlpha(white, 0) }),
    ],
  )
  snapshot.pop()

  const strokeLayer = (strokeWidth: number, blurRadius: number, fill: Gdk.RGBA) => {
    snapshot.push_blur(blurRadius)
    for (const item of near) {
      snapshot.save()
      snapshot.translate(point(item.x, item.y))
      snapshot.scale(item.scale, item.scale)
      snapshot.push_opacity(item.alpha)
      // Fade out along the dark flat bottom edge so only billowing crests catch silver lining.
      snapshot.push_mask(Gsk.MaskMode.ALPHA)
      snapshot.append_linear_gradient(rect(-140, -70, 280, 110), point(0, -48), point(0, 22), [
        new Gsk.ColorStop({ offset: 0, color: white }),
        new Gsk.ColorStop({ offset: 0.7, color: withAlpha(white, 0.82) }),
        new Gsk.ColorStop({ offset: 0.92, color: withAlpha(white, 0.12) }),
        new Gsk.ColorStop({ offset: 1, color: withAlpha(white, 0) }),
      ])
      snapshot.pop()
      snapshot.append_stroke(item.path, strokeOf(strokeWidth), fill)
      snapshot.pop()
      snapshot.pop()
      snapshot.restore()
    }
    snapshot.pop()
  }

  strokeLayer(9, Math.max(6.5, blur * 3), withAlpha(rimLight.scatter, 0.78 * rimLight.strength))
  strokeLayer(2.4, Math.max(2, blur * 1.1), withAlpha(rimLight.rim, 0.85 * rimLight.strength))
  snapshot.pop()
}

function drawCloudBodies(
  snapshot: Gtk.Snapshot,
  clouds: CloudInstance[],
  blur: number,
  rimLight: RimLight | null,
) {
  if (!clouds.length) return
  snapshot.push_blur(blur)
  for (const item of clouds) {
    const nearLight =
      rimLight !== null && Math.hypot(item.x - rimLight.x, item.y - rimLight.y) < 190
    snapshot.save()
    snapshot.translate(point(item.x, item.y))
    snapshot.scale(item.scale, item.scale)
    snapshot.push_opacity(item.alpha)
    snapshot.push_fill(item.path, Gsk.FillRule.WINDING)

    snapshot.append_linear_gradient(rect(-128, -50, 256, 78), point(0, -48), point(0, 26), [
      new Gsk.ColorStop({ offset: 0, color: withAlpha(item.top, 1) }),
      new Gsk.ColorStop({ offset: 0.58, color: withAlpha(blend(item.top, item.bottom, 0.54), 1) }),
      new Gsk.ColorStop({ offset: 0.88, color: withAlpha(item.bottom, 0.99) }),
      new Gsk.ColorStop({ offset: 0.97, color: withAlpha(item.bottom, 0.72) }),
      new Gsk.ColorStop({ offset: 1, color: withAlpha(item.bottom, 0) }),
    ])

    // Subtle inner sunlit rim bleed along the upper silhouette facing the sun or moon.
    if (nearLight && rimLight) {
      const lx = (rimLight.x - item.x) / item.scale
      const ly = (rimLight.y - item.y) / item.scale
      const glowR = 82 / item.scale
      snapshot.append_radial_gradient(
        rect(lx - glowR, ly - glowR, glowR * 2, glowR * 2),
        point(lx, ly),
        glowR,
        glowR,
        0,
        1,
        [
          new Gsk.ColorStop({
            offset: 0,
            color: withAlpha(rimLight.rim, 0.26 * rimLight.strength),
          }),
          new Gsk.ColorStop({
            offset: 0.45,
            color: withAlpha(rimLight.scatter, 0.1 * rimLight.strength),
          }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(rimLight.scatter, 0) }),
        ],
      )

      const strokeR = 86 / item.scale
      snapshot.push_stroke(item.path, strokeOf(2.8))
      snapshot.append_radial_gradient(
        rect(lx - strokeR, ly - strokeR, strokeR * 2, strokeR * 2),
        point(lx, ly),
        strokeR,
        strokeR,
        0,
        1,
        [
          new Gsk.ColorStop({
            offset: 0,
            color: withAlpha(rimLight.rim, 0.78 * rimLight.strength),
          }),
          new Gsk.ColorStop({
            offset: 0.45,
            color: withAlpha(rimLight.scatter, 0.28 * rimLight.strength),
          }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(rimLight.scatter, 0) }),
        ],
      )
      snapshot.pop()
    }

    snapshot.pop()
    snapshot.pop()
    snapshot.restore()
  }
  snapshot.pop()
}

// The clouds and their mask end here, below the page's large temperature.
const heroDepth = 360
const farBlur = 4
const nearBlur = 1.7

function drawCloudLayer(
  snapshot: Gtk.Snapshot,
  clouds: CloudInstance[],
  blur: number,
  rimLight: RimLight | null,
) {
  if (rimLight) drawCloudRimHalos(snapshot, clouds, rimLight, blur)
  drawCloudBodies(snapshot, clouds, blur, rimLight)
}

/** Whether the sun, the moon and the stars can be seen. */
const isOpenSky = (kind: WeatherSceneKind) =>
  kind === "clear" || kind === "partly-cloudy" || kind === "unknown"

const hasDenseClouds = (kind: WeatherSceneKind) =>
  kind === "overcast" || kind === "rain" || kind === "storm" || kind === "snow"

function faded(snapshot: Gtk.Snapshot, opacity: number, draw: () => void) {
  if (opacity <= 0) return
  if (opacity < 1) snapshot.push_opacity(opacity)
  draw()
  if (opacity < 1) snapshot.pop()
}

function skyPalette(kind: WeatherSceneKind, day: boolean, twilight: number) {
  const stormy = kind === "rain" || kind === "storm"
  const grey = kind === "overcast" || kind === "fog"
  let top: Gdk.RGBA
  let mid: Gdk.RGBA
  let alpha: number

  if (!day) {
    if (kind === "snow") {
      top = color("#233252")
      mid = color("#1e2840")
      alpha = 0.54
    } else if (kind === "fog") {
      top = color("#2b3145")
      mid = color("#232838")
      alpha = 0.5
    } else if (stormy) {
      top = color("#1b264a")
      mid = color("#19213c")
      alpha = 0.58
    } else if (kind === "overcast") {
      top = color("#262d47")
      mid = color("#20253a")
      alpha = 0.54
    } else {
      top = color("#1c224d")
      mid = color("#1e2240")
      alpha = 0.62
    }
  } else if (kind === "snow") {
    top = color("#517396")
    mid = color("#3e5570")
    alpha = 0.48
  } else if (kind === "fog") {
    top = color("#5a6378")
    mid = color("#464e61")
    alpha = 0.46
  } else if (stormy) {
    top = color("#283e63")
    mid = color("#243350")
    alpha = 0.54
  } else if (kind === "overcast") {
    top = color("#56617d")
    mid = color("#434c63")
    alpha = 0.46
  } else {
    top = color("#2d74c2")
    mid = color("#36649e")
    alpha = 0.56
  }

  const clearness = stormy || grey ? 0.35 : 1
  if (twilight > 0) {
    top = blend(top, color(day ? "#3f4c8a" : "#332956"), twilight * 0.65 * clearness)
    mid = blend(mid, color(day ? "#6d567d" : "#3b2d52"), twilight * 0.55 * clearness)
  }
  const horizon = twilight > 0 ? withAlpha(color("#f2956b"), twilight * 0.34 * clearness) : null
  return { top, mid, alpha, horizon }
}

function cloudPalette(kind: WeatherSceneKind, day: boolean, twilight: number) {
  const stormy = kind === "rain" || kind === "storm"
  if (!day) {
    if (kind === "snow")
      return {
        farTop: color("#3f5273"),
        farBot: color("#202a3d"),
        nearTop: color("#6b85b0"),
        nearBot: color("#253046"),
      }
    if (stormy)
      return {
        farTop: color("#2d3957"),
        farBot: color("#161c2e"),
        nearTop: color("#455478"),
        nearBot: color("#141929"),
      }
    return {
      farTop: color("#39436b"),
      farBot: color("#1e233b"),
      nearTop: color("#5d6999"),
      nearBot: color("#282e4d"),
    }
  }
  if (kind === "snow")
    return {
      farTop: color("#7f9bb8"),
      farBot: color("#435770"),
      nearTop: color("#cbe0f5"),
      nearBot: color("#4e647f"),
    }
  if (stormy)
    return {
      farTop: color("#6b7fa3"),
      farBot: color("#222c40"),
      nearTop: color("#7589b0"),
      nearBot: color("#1b2333"),
    }
  if (kind === "overcast")
    return {
      farTop: color("#6d7994"),
      farBot: color("#363e52"),
      nearTop: color("#b3bfd9"),
      nearBot: color("#3c4559"),
    }
  // Clear / partly-cloudy daytime cumulus, warming gently near sunrise and sunset.
  const farTop = blend(color("#738fb8"), color("#968096"), twilight * 0.38)
  const farBot = blend(color("#394c6c"), color("#493d5c"), twilight * 0.35)
  const nearTop = blend(color("#dce6f7"), color("#f0d8d2"), twilight * 0.35)
  const nearBot = blend(color("#506487"), color("#544666"), twilight * 0.32)
  return { farTop, farBot, nearTop, nearBot }
}

function significantChange(a: SceneWeather, b: SceneWeather) {
  return (
    a.code !== b.code ||
    a.day !== b.day ||
    Math.abs(a.twilight - b.twilight) > 0.08 ||
    (a.sun === null) !== (b.sun === null) ||
    (a.sun !== null && b.sun !== null && Math.abs(a.sun - b.sun) > 0.05) ||
    (a.cloudCover !== null && b.cloudCover !== null && Math.abs(a.cloudCover - b.cloudCover) > 12)
  )
}

// The clouds start this far from their places when the sky opens.
const cloudTravel = 70
const riseHeight = 60
/** The sky once everything in it is there. */
export const arrived: SkyEntrance = { glow: 1, rise: 1, clouds: 1, rest: 1 }

const TRANSITION_SECONDS = 0.22
const FADE_LERP_SECONDS = 0.18

const Scene = GObject.registerClass(
  class WeatherScene extends Gtk.Widget {
    private weather: SceneWeather = {
      code: null,
      day: true,
      wind: null,
      cloudCover: null,
      intensity: null,
      sun: null,
      twilight: 0,
      moon: null,
      phase: null,
      south: false,
    }
    private previous: { weather: SceneWeather; kind: WeatherSceneKind } | null = null
    private transition = 1
    private kind: WeatherSceneKind = "unknown"
    /** Target scroll fade: 0 while the hero is in view, 1 once it has scrolled away. */
    private targetFade = 0
    private displayFade = 0
    private fadeFrom = 0
    private fadeProgress = 1
    private motionAllowed = false
    private phase = 0
    // The clouds' own time. It stands still while pictures of them are shown, so that the clouds
    // go on from the same place afterwards.
    private cloudPhase = 0
    private frame = 0
    private tick?: number
    private entrance = arrived
    // The clouds' blurs and shapes take longer to draw than a frame lasts, so the entrance moves
    // pictures of them.
    private cloudStills: { far: Still | null; near: Still | null } | null = null

    setWeather(weather: SceneWeather) {
      const nextKind = weatherSceneKind(weather.code)
      if (
        this.motionAllowed &&
        this.get_mapped() &&
        this.kind !== "unknown" &&
        nextKind !== "unknown" &&
        significantChange(this.weather, weather)
      ) {
        this.previous = { weather: this.weather, kind: this.kind }
        this.transition = 0
      } else {
        this.previous = null
        this.transition = 1
      }
      this.weather = weather
      this.kind = nextKind
      this.syncTick()
      this.queue_draw()
    }

    setFade(fade: number) {
      if (fade === this.targetFade) return
      const jump = Math.abs(fade - this.displayFade)
      this.targetFade = fade
      if (this.motionAllowed && this.get_mapped() && jump > 0.15) {
        this.fadeFrom = this.displayFade
        this.fadeProgress = 0
      } else {
        this.displayFade = fade
        this.fadeProgress = 1
      }
      this.syncTick()
      this.queue_draw()
    }

    private get hidden() {
      return this.displayFade >= 1 && this.targetFade >= 1
    }

    private get transitioning() {
      return this.transition < 1 || this.fadeProgress < 1
    }

    private coverFor(weather: SceneWeather, kind: WeatherSceneKind) {
      return clamp(
        (weather.cloudCover ?? (kind === "clear" ? 0 : kind === "partly-cloudy" ? 50 : 92)) / 100,
      )
    }

    animate(enabled: boolean) {
      this.motionAllowed = enabled
      if (!enabled) {
        this.previous = null
        this.transition = 1
        this.displayFade = this.targetFade
        this.fadeProgress = 1
      }
      this.syncTick()
    }

    private syncTick() {
      const interval =
        this.motionAllowed && this.get_mapped()
          ? sceneFrameIntervalUs(
              this.kind,
              this.coverFor(this.weather, this.kind),
              this.hidden,
              this.transitioning,
            )
          : null
      if (interval === null) {
        if (this.tick !== undefined) {
          this.remove_tick_callback(this.tick)
          this.queue_draw()
        }
        this.tick = undefined
        this.frame = 0
        return
      }
      if (this.tick !== undefined) return
      this.tick = this.add_tick_callback((_widget, clock) => {
        const currentInterval = sceneFrameIntervalUs(
          this.kind,
          this.coverFor(this.weather, this.kind),
          this.hidden,
          this.transitioning,
        )
        if (currentInterval === null || !this.motionAllowed || !this.get_mapped()) {
          this.tick = undefined
          this.frame = 0
          return false
        }
        const frame = clock.get_frame_time()
        if (this.frame && frame - this.frame < currentInterval) return true
        const dt = this.frame ? Math.min(frame - this.frame, 100_000) / 1_000_000 : 0
        this.frame = frame
        this.phase += dt
        if (!this.cloudStills) this.cloudPhase += dt
        if (this.transition < 1) {
          this.transition = Math.min(1, this.transition + dt / TRANSITION_SECONDS)
          if (this.transition >= 1) this.previous = null
        }
        if (this.fadeProgress < 1) {
          this.fadeProgress = Math.min(1, this.fadeProgress + dt / FADE_LERP_SECONDS)
          const eased = 1 - (1 - this.fadeProgress) ** 3
          this.displayFade = this.fadeFrom + (this.targetFade - this.fadeFrom) * eased
        }
        this.queue_draw()
        return true
      })
    }

    /** Takes the pictures of the clouds that `paint` moves, until `releaseClouds`. */
    holdClouds() {
      const width = this.get_width(),
        height = this.get_height()
      const layers = this.cloudLayers(width, this.weather, this.kind)
      if (!layers) return
      const area = rect(-cloudTravel, 0, width + cloudTravel * 2, Math.min(height, heroDepth))
      const still = (clouds: CloudInstance[], blur: number) => {
        const snapshot = new Gtk.Snapshot()
        drawCloudLayer(snapshot, clouds, blur, layers.rimLight)
        return renderStill(this, snapshot.to_node(), area)
      }
      this.previous = null
      this.transition = 1
      this.cloudStills = { far: still(layers.far, farBlur), near: still(layers.near, nearBlur) }
    }

    releaseClouds() {
      this.cloudStills = null
    }

    /** Draws the scene on its way in, for the animation that opens and closes the page. */
    paint(snapshot: Gtk.Snapshot, entrance: SkyEntrance) {
      this.entrance = entrance
      this.vfunc_snapshot(snapshot)
      this.entrance = arrived
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const width = this.get_width(),
        height = this.get_height()
      if (width <= 0 || height <= 0) return

      snapshot.push_clip(rect(0, 0, width, height))
      if (this.previous && this.transition < 1) {
        const eased = 1 - (1 - this.transition) ** 3
        snapshot.push_opacity(1 - eased)
        this.drawScene(snapshot, width, height, this.previous.weather, this.previous.kind)
        snapshot.pop()
        snapshot.push_opacity(eased)
        this.drawScene(snapshot, width, height, this.weather, this.kind)
        snapshot.pop()
      } else {
        this.drawScene(snapshot, width, height, this.weather, this.kind)
      }
      snapshot.pop()
    }

    private drawScene(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      weather: SceneWeather,
      kind: WeatherSceneKind,
    ) {
      if (kind === "unknown") return
      const fade = this.displayFade
      const sky = skyPalette(kind, weather.day, weather.twilight)
      const washScale = 1 - fade * 0.58
      const washHeight = Math.min(height, 420)

      // Translucent atmospheric wash fading smoothly to transparent over .panel-content's blur.
      snapshot.append_linear_gradient(
        rect(0, 0, width, washHeight),
        point(0, 0),
        point(0, washHeight),
        [
          new Gsk.ColorStop({ offset: 0, color: withAlpha(sky.top, sky.alpha * washScale) }),
          new Gsk.ColorStop({
            offset: 0.5,
            color: withAlpha(sky.mid, sky.alpha * 0.44 * washScale),
          }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(sky.mid, 0) }),
        ],
      )

      if (sky.horizon) {
        const hx = width * 0.78
        const hy = 245
        const rx = Math.max(width * 0.72, 260)
        const ry = 165
        snapshot.append_radial_gradient(
          rect(hx - rx, hy - ry, rx * 2, ry * 2),
          point(hx, hy),
          rx,
          ry,
          0,
          1,
          [
            new Gsk.ColorStop({
              offset: 0,
              color: withAlpha(sky.horizon, sky.horizon.alpha * washScale),
            }),
            new Gsk.ColorStop({
              offset: 0.55,
              color: withAlpha(sky.horizon, sky.horizon.alpha * 0.3 * washScale),
            }),
            new Gsk.ColorStop({ offset: 1, color: withAlpha(sky.horizon, 0) }),
          ],
        )
      }

      if (fade < 1) {
        snapshot.push_opacity(1 - fade)
        this.drawContents(snapshot, width, height, weather, kind)
        snapshot.pop()
      }

      // Subtle top scrim keeps the weather header and location subtitle sharp over bright skies.
      const scrimAlpha = (weather.day ? 0.32 : 0.24) * (1 - fade * 0.6)
      snapshot.append_linear_gradient(rect(0, 0, width, 76), point(0, 0), point(0, 76), [
        new Gsk.ColorStop({ offset: 0, color: withAlpha(color("#12131e"), scrimAlpha) }),
        new Gsk.ColorStop({ offset: 1, color: withAlpha(color("#12131e"), 0) }),
      ])
    }

    private drawContents(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      weather: SceneWeather,
      kind: WeatherSceneKind,
    ) {
      const t = this.phase
      const { glow, rise, rest } = this.entrance
      const stormy = kind === "rain" || kind === "storm"
      const cover = this.coverFor(weather, kind)
      const count = cloudLayerCount(kind, cover)
      const open = isOpenSky(kind)
      const { celestial, sunProgress } = this.celestial(width, weather, kind)

      if (!weather.day && open)
        faded(snapshot, rest, () => this.drawStars(snapshot, width, cover, t))

      snapshot.save()
      snapshot.translate(point(0, (1 - rise) * riseHeight))
      snapshot.push_opacity(glow)

      if (celestial.sun && sunProgress !== null) {
        const low = clamp(1 - Math.sin(clamp(sunProgress) * Math.PI) + weather.twilight * 0.4)
        const showRings = kind === "clear" && count === 0
        drawSun(
          snapshot,
          celestial.sun.x,
          celestial.sun.y + Math.sin(t * 0.4) * 2,
          showRings ? 33 : 28,
          low,
          showRings,
          t,
        )
      }

      if (celestial.moon) {
        drawMoon(
          snapshot,
          celestial.moon.x,
          celestial.moon.y + Math.sin(t * 0.35) * 2,
          weather.day ? 22 : count > 0 ? 26 : 28,
          weather.phase,
          weather.south,
          weather.day,
          t,
        )
      }
      snapshot.pop()
      snapshot.restore()

      this.drawClouds(snapshot, width, height, weather, kind, t)

      faded(snapshot, rest, () => {
        if (stormy) this.drawRain(snapshot, width, height, weather, kind, t)
        if (kind === "snow") this.drawSnow(snapshot, width, height, weather, t)
        if (kind === "fog") this.drawFog(snapshot, width, height, weather.day, t)
      })
    }

    private celestial(width: number, weather: SceneWeather, kind: WeatherSceneKind) {
      const open = isOpenSky(kind)
      const sunProgress = open && weather.day ? (weather.sun ?? 0.55) : null
      const moonProgress = open ? weather.moon : null
      return { celestial: celestialPositions(width, sunProgress, moonProgress), sunProgress }
    }

    private resolveRimLight(
      weather: SceneWeather,
      celestial: ReturnType<typeof celestialPositions>,
      t: number,
    ): RimLight | null {
      if (celestial.sun) {
        const tw = weather.twilight
        // Neutral-warm silver at midday, warming gently toward pearled gold near sunrise/sunset.
        return {
          x: celestial.sun.x,
          y: celestial.sun.y + Math.sin(t * 0.4) * 2,
          rim: blend(color("#ffffff"), color("#fff0e2"), tw * 0.85),
          scatter: blend(color("#f0efe9"), color("#f5c9a8"), tw * 0.85),
          strength: 1,
        }
      }
      if (celestial.moon && !weather.day) {
        const illumination = lunarIllumination(weather.phase)
        return {
          x: celestial.moon.x,
          y: celestial.moon.y + Math.sin(t * 0.35) * 2,
          rim: color("#eef4ff"),
          scatter: color("#b9ccf5"),
          strength: 0.35 + 0.65 * illumination,
        }
      }
      return null
    }

    private drawStars(snapshot: Gtk.Snapshot, width: number, cover: number, t: number) {
      const stars = Math.round(34 * (1 - cover * 0.45))
      const moonInk = color(weatherColors.moon)
      for (let i = 0; i < stars; i++) {
        const x = (((i * 97 + 31) % 389) / 389) * width
        const y = 38 + ((i * 71) % 230)
        const hMask = clamp((x - 40) / 220, 0.2, 1)
        const vMask = Math.exp(-Math.max(0, y - 180) / 85)
        const twinkle = 0.62 + 0.38 * Math.sin(t * (0.65 + (i % 4) * 0.18) + i * 1.9)
        const alpha = (0.36 + (i % 3) * 0.18) * twinkle * hMask * vMask
        const radius = i % 5 === 0 ? 1.55 : i % 3 === 0 ? 1.15 : 0.85
        if (i % 5 === 0) {
          const halo = radius * 3.2
          snapshot.append_radial_gradient(
            rect(x - halo, y - halo, halo * 2, halo * 2),
            point(x, y),
            halo,
            halo,
            0,
            1,
            [
              new Gsk.ColorStop({ offset: 0, color: withAlpha(moonInk, alpha * 0.65) }),
              new Gsk.ColorStop({ offset: 1, color: withAlpha(moonInk, 0) }),
            ],
          )
        }
        disc(snapshot, x, y, radius, withAlpha(moonInk, alpha))
      }
    }

    /** The clouds behind and in front, or nothing for a sky without any. */
    private cloudLayers(width: number, weather: SceneWeather, kind: WeatherSceneKind) {
      const t = this.cloudPhase
      const count = cloudLayerCount(kind, this.coverFor(weather, kind))
      if (count === 0) return null
      const paths = cumulusPaths()
      const palette = cloudPalette(kind, weather.day, weather.twilight)
      const dense = hasDenseClouds(kind)
      const drift = 2.6 + Math.min(weather.wind ?? 10, 60) * 0.1
      const span = width + 220
      const farCount = Math.ceil(count / 2)

      const collect = (start: number, end: number): CloudInstance[] => {
        const items: CloudInstance[] = []
        for (let i = start; i < end; i++) {
          const depth = count > 1 ? i / (count - 1) : 1
          const speed = drift * (0.7 + depth * 1.15) * (1 + (i % 3) * 0.08)
          const seed = (i * 0.37 + (i % 2) * 0.23 + 0.19) % 1
          const x = ((((seed * span + t * speed) % span) + span) % span) - 110
          const y = 106 + depth * 130 + ((i * 29) % 24) - 12 + Math.sin(t * 0.24 + i * 1.7) * 3
          const scale = (dense ? 1.12 : 0.96) + (1 - Math.abs(depth - 0.45)) * 0.18
          const alpha = 0.9 + depth * 0.1
          const top = blend(palette.farTop, palette.nearTop, depth)
          const bottom = blend(palette.farBot, palette.nearBot, depth)
          const shape = paths[(i * 2 + (depth > 0.5 ? 0 : 1)) % paths.length]

          for (const ox of [x, x - span]) {
            if (ox < -180 || ox > width + 180) continue
            items.push({ path: shape, x: ox, y, scale, top, bottom, alpha })
          }
        }
        return items
      }

      return {
        far: collect(0, farCount),
        near: collect(farCount, count),
        rimLight: this.resolveRimLight(
          weather,
          this.celestial(width, weather, kind).celestial,
          this.phase,
        ),
      }
    }

    private drawClouds(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      weather: SceneWeather,
      kind: WeatherSceneKind,
      t: number,
    ) {
      const stills = this.cloudStills
      const layers = stills ? null : this.cloudLayers(width, weather, kind)
      if (!stills && !layers) return
      const dense = hasDenseClouds(kind)
      pushHorizontalHeroMask(
        snapshot,
        width,
        Math.min(height, heroDepth),
        dense ? 0.24 : 0.18,
        dense ? 0.54 : 0.48,
      )
      if (stills) {
        // The far clouds come in from the left and the near ones from the right.
        const { clouds } = this.entrance
        const offset = (1 - clouds) * cloudTravel
        drawStill(snapshot, stills.far, clamp(clouds * 2), -offset)
        drawStill(snapshot, stills.near, clamp(clouds * 2), offset)
      } else if (layers) this.drawLiveClouds(snapshot, width, layers, kind, t)
      snapshot.pop()
    }

    private drawLiveClouds(
      snapshot: Gtk.Snapshot,
      width: number,
      { far, near, rimLight }: NonNullable<ReturnType<typeof this.cloudLayers>>,
      kind: WeatherSceneKind,
      t: number,
    ) {
      const lightning =
        kind === "storm" && this.tick !== undefined ? lightningPulse(t) : { intensity: 0, seed: 0 }
      drawCloudLayer(snapshot, far, farBlur, rimLight)

      // Sheet lightning illuminates the storm deck from between the far and near cloud layers.
      if (lightning.intensity > 0.005) {
        const fx = width * 0.7 + ((lightning.seed % 3) - 1) * 26
        const fy = 152 + (lightning.seed % 2) * 18
        const glow = color("#8aa4eb")
        const core = color("#e2e9ff")
        snapshot.append_linear_gradient(rect(0, 0, width, 300), point(0, 0), point(0, 300), [
          new Gsk.ColorStop({ offset: 0, color: withAlpha(glow, lightning.intensity * 0.34) }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(glow, 0) }),
        ])
        ellipticalGlow(snapshot, fx, fy, 175, 76, glow, lightning.intensity * 0.78)
        ellipticalGlow(snapshot, fx - 44, fy + 24, 96, 40, core, lightning.intensity * 0.68)
        ellipticalGlow(
          snapshot,
          fx + 10,
          fy - 4,
          68,
          30,
          color("#ffffff"),
          lightning.intensity * 0.9,
        )
      }

      drawCloudLayer(snapshot, near, nearBlur, rimLight)

      if (lightning.intensity > 0.005) {
        const fx = width * 0.7 + ((lightning.seed % 3) - 1) * 26
        const fy = 162 + (lightning.seed % 2) * 18
        ellipticalGlow(snapshot, fx, fy, 125, 48, color("#e2e9ff"), lightning.intensity * 0.28)
      }
    }

    private drawRain(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      weather: SceneWeather,
      kind: WeatherSceneKind,
      t: number,
    ) {
      const rate = Math.sqrt(Math.max(weather.intensity ?? 0.3, 0.1))
      const count = Math.round(clamp(16 + rate * 30, 18, kind === "storm" ? 96 : 76))
      const fill = color(weatherColors.rain)
      const fall = 250 + rate * 40
      const sway = 46 + Math.min(weather.wind ?? 12, 60) * 0.5
      const tilt = rainTiltDegrees(sway, fall)

      pushHorizontalHeroMask(snapshot, width, Math.min(height, 420), 0.12, 0.3, 0.7)
      for (let i = 0; i < count; i++) {
        const speed = fall + (i % 5) * 26
        const y = ((i * 139 + t * speed) % (Math.min(height, 420) + 110)) - 60
        const x = ((((i * 83 - t * sway) % (width + 80)) + width + 80) % (width + 80)) - 40
        const alpha = (0.34 + (i % 4) * 0.11) * Math.exp(-Math.max(0, y - 220) / 95)
        if (alpha < 0.01) continue
        const length = 15 + rate * 3 + (i % 3) * 5
        snapshot.save()
        snapshot.translate(point(x, y))
        snapshot.rotate(tilt)
        snapshot.append_linear_gradient(
          rect(-0.65, 0, 1.3, length),
          point(0, 0),
          point(0, length),
          [
            new Gsk.ColorStop({ offset: 0, color: withAlpha(fill, 0) }),
            new Gsk.ColorStop({ offset: 0.45, color: withAlpha(fill, alpha) }),
            new Gsk.ColorStop({ offset: 1, color: withAlpha(fill, alpha * 0.25) }),
          ],
        )
        snapshot.restore()
      }
      snapshot.pop()
    }

    private drawSnow(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      weather: SceneWeather,
      t: number,
    ) {
      const rate = Math.sqrt(Math.max(weather.intensity ?? 0.3, 0.1))
      const count = Math.round(clamp(30 + rate * 28, 32, 84))
      const white = color("#ffffff")
      const snowTint = color("#d9f0ff")
      const drift = 5 + Math.min(weather.wind ?? 8, 40) * 0.2
      const spanY = Math.min(height, 400) + 80

      pushHorizontalHeroMask(snapshot, width, Math.min(height, 400), 0.22, 0.48, 0.72)
      for (let i = 0; i < count; i++) {
        const near = i % 3 === 0
        const speed = (near ? 34 : 20) + (i % 5) * 4
        const y = ((i * 97 + t * speed) % spanY) - 40
        const sway = Math.sin(t * (near ? 0.9 : 0.55) + i * 1.7) * (near ? 14 : 8)
        const x =
          ((((i * 83 - t * (near ? drift * 1.4 : drift * 0.7) + sway) % (width + 60)) +
            width +
            60) %
            (width + 60)) -
          30
        const alpha = (near ? 0.84 : 0.48) * Math.exp(-Math.max(0, y - 220) / 80)
        if (alpha < 0.01) continue
        const r = (near ? 2.25 + (i % 2) * 0.55 : 1.3 + (i % 2) * 0.35) * 1.4
        snapshot.append_radial_gradient(rect(x - r, y - r, r * 2, r * 2), point(x, y), r, r, 0, 1, [
          new Gsk.ColorStop({ offset: 0, color: withAlpha(white, alpha) }),
          new Gsk.ColorStop({ offset: 0.55, color: withAlpha(snowTint, alpha * 0.78) }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(snowTint, 0) }),
        ])
      }
      snapshot.pop()
    }

    private drawFog(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      day: boolean,
      t: number,
    ) {
      const bands = day
        ? [
            { y: 122, amp: 14, freq: 0.012, sp: 0.14, h: 64, col: color("#aab6cf"), a: 0.36 },
            { y: 162, amp: 16, freq: 0.015, sp: -0.18, h: 74, col: color("#d4dff2"), a: 0.46 },
            { y: 202, amp: 13, freq: 0.011, sp: 0.22, h: 64, col: color("#8c98b3"), a: 0.42 },
            { y: 234, amp: 10, freq: 0.017, sp: -0.16, h: 52, col: color("#dfe8f7"), a: 0.38 },
          ]
        : [
            { y: 124, amp: 14, freq: 0.012, sp: 0.14, h: 64, col: color("#6f7ca0"), a: 0.36 },
            { y: 164, amp: 16, freq: 0.015, sp: -0.18, h: 72, col: color("#8a98bd"), a: 0.44 },
            { y: 204, amp: 13, freq: 0.011, sp: 0.22, h: 62, col: color("#5a678a"), a: 0.42 },
            { y: 236, amp: 10, freq: 0.017, sp: -0.16, h: 52, col: color("#99a8cf"), a: 0.36 },
          ]

      const white = color("#ffffff")
      // Confine fog bands cleanly to the hero region so cards below stay crisp.
      snapshot.push_mask(Gsk.MaskMode.ALPHA)
      snapshot.append_linear_gradient(rect(0, 80, width, 220), point(0, 90), point(0, 295), [
        new Gsk.ColorStop({ offset: 0, color: withAlpha(white, 0.35) }),
        new Gsk.ColorStop({ offset: 0.25, color: white }),
        new Gsk.ColorStop({ offset: 0.76, color: withAlpha(white, 0.85) }),
        new Gsk.ColorStop({ offset: 1, color: withAlpha(white, 0) }),
      ])
      snapshot.pop()

      pushHorizontalHeroMask(snapshot, width, Math.min(height, 320), 0.28, 0.58, 0.75)

      snapshot.push_blur(9)
      for (let i = 0; i < bands.length; i++) {
        const band = bands[i]
        const builder = Gsk.PathBuilder.new()
        builder.move_to(-20, band.y + band.h)
        for (let x = -20; x <= width + 20; x += 12) {
          const y =
            band.y +
            Math.sin(x * band.freq + i * 1.9 + t * band.sp) * band.amp * 0.65 +
            Math.cos(x * band.freq * 1.9 - t * band.sp * 1.2) * band.amp * 0.35
          builder.line_to(x, y)
        }
        builder.line_to(width + 20, band.y + band.h)
        builder.close()
        const path = builder.to_path()

        snapshot.push_fill(path, Gsk.FillRule.WINDING)
        snapshot.append_linear_gradient(
          rect(-20, band.y - band.amp, width + 40, band.h + band.amp),
          point(0, band.y - band.amp),
          point(0, band.y + band.h),
          [
            new Gsk.ColorStop({ offset: 0, color: withAlpha(band.col, band.a) }),
            new Gsk.ColorStop({ offset: 0.45, color: withAlpha(band.col, band.a * 0.72) }),
            new Gsk.ColorStop({ offset: 1, color: withAlpha(band.col, 0) }),
          ],
        )
        snapshot.pop()
      }
      snapshot.pop()

      snapshot.pop()
      snapshot.pop()
    }
  },
)

export default function WeatherScene({
  weather,
  fade,
  active,
}: {
  weather: Accessor<SceneWeather>
  /** 0 while the hero is in view, 1 once it has scrolled away. */
  fade: Accessor<number>
  active: Accessor<boolean>
}) {
  const scene = new Scene({
    css_classes: ["weather-scene"],
    hexpand: true,
    vexpand: true,
    can_target: false,
    accessible_role: Gtk.AccessibleRole.PRESENTATION,
  })
  const settings = Gtk.Settings.get_default()!
  const animate = () => scene.animate(active.peek() && motionAllowed())
  const map = scene.connect("map", animate)
  const unmap = scene.connect("unmap", () => scene.animate(false))
  const animationSettings = settings.connect("notify::gtk-enable-animations", animate)
  const reducedSettings =
    "gtk_interface_reduced_motion" in settings
      ? settings.connect("notify::gtk-interface-reduced-motion", animate)
      : undefined
  createEffect(() => {
    scene.setWeather(weather())
    active()
    animate()
  })
  // Scrolling only redraws, but stops the animation once the scene is hidden and restarts it
  // when the hero comes back.
  createEffect(() => {
    scene.setFade(fade())
    animate()
  })
  onCleanup(() => {
    scene.animate(false)
    scene.disconnect(map)
    scene.disconnect(unmap)
    settings.disconnect(animationSettings)
    if (reducedSettings !== undefined) settings.disconnect(reducedSettings)
  })
  return scene
}
