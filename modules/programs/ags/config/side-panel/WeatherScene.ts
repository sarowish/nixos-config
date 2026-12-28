import { createEffect, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { between } from "./easing"
import { motionAllowed } from "./Motion"
import { cloudX, skyHeight, skyInterval, skyOf, skyWidth, type SceneWeather, type Sky } from "./sky"
import {
  drawAir,
  drawCloud,
  drawMoon,
  drawStars,
  drawSun,
  drawVeil,
  faded,
  rgba,
  widest,
  type TextLine,
} from "./sky-drawing"
import type { WeatherSceneKind } from "../services/weather-state"
import { point, rect } from "./still"
import { color, weatherColors, withAlpha } from "./weather-colors"
import type { SkyEntrance } from "./weather-transition"
import { lightningPulse, rainTiltDegrees } from "./weather-scene-math"

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value))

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

/** Whether a sky looks so different that it has to fade into the new one. */
function significantChange(from: Sky, to: Sky) {
  const moved = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y) > 4
  return (
    from.kind !== to.kind ||
    from.page.some((channel, index) => Math.abs(channel - to.page[index]) > 6) ||
    from.sun.shown !== to.sun.shown ||
    from.moon.shown !== to.moon.shown ||
    moved(from.sun, to.sun) ||
    moved(from.moon, to.moon) ||
    from.clouds.some((cloud, index) => cloud.shown !== to.clouds[index].shown)
  )
}

// The nearest clouds start this far from their places when the sky opens.
const cloudTravel = 110
const riseHeight = 60
/** The sky once everything in it is there. */
export const arrived: SkyEntrance = { glow: 1, rise: 1, clouds: 1, rest: 1 }

const TRANSITION_SECONDS = 0.22
const FADE_LERP_SECONDS = 0.18

/** What is shown: the weather itself, its sky, and the text that is on it. */
type Shown = { weather: SceneWeather; sky: Sky; lines: TextLine[] }

const Scene = GObject.registerClass(
  class WeatherScene extends Gtk.Widget {
    private shown: Shown | null = null
    private previous: Shown | null = null
    private transition = 1
    /** The lines of text on the sky, wherever the page is scrolled to. */
    private textLines: () => TextLine[] = () => []
    /** Target scroll fade: 0 while the hero is in view, 1 once it has scrolled away. */
    private targetFade = 0
    private displayFade = 0
    private fadeFrom = 0
    private fadeProgress = 1
    private motionAllowed = false
    private seconds = 0
    // More wind lets the clouds' own time pass faster.
    private cloudSeconds = 0
    private frame = 0
    private tick?: number
    private entrance = arrived

    setup(textLines: () => TextLine[]) {
      this.textLines = textLines
    }

    /** Starts over with the clouds where they are when the page opens. */
    restart() {
      this.seconds = 0
      this.cloudSeconds = 0
      this.queue_draw()
    }

    setWeather(weather: SceneWeather) {
      const sky = skyOf(weather)
      const before = this.shown
      this.shown = sky && { weather, sky, lines: before?.lines ?? [] }
      if (
        this.motionAllowed &&
        this.get_mapped() &&
        before &&
        sky &&
        significantChange(before.sky, sky)
      ) {
        this.previous = before
        this.transition = 0
      } else {
        this.previous = null
        this.transition = 1
      }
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

    private interval() {
      if (!this.motionAllowed || !this.get_mapped()) return null
      return skyInterval(this.shown?.sky ?? null, this.hidden, this.transitioning)
    }

    private syncTick() {
      if (this.interval() === null) {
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
        const interval = this.interval()
        if (interval === null) {
          this.tick = undefined
          this.frame = 0
          return false
        }
        const frame = clock.get_frame_time()
        if (this.frame && frame - this.frame < interval) return true
        const dt = this.frame ? Math.min(frame - this.frame, 100_000) / 1_000_000 : 0
        this.frame = frame
        this.seconds += dt
        this.cloudSeconds += (dt * (2.6 + Math.min(this.shown?.weather.wind ?? 8, 60) * 0.1)) / 3.4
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

    /** Draws the scene on its way in, for the animation that opens and closes the page. */
    paint(snapshot: Gtk.Snapshot, entrance: SkyEntrance) {
      this.entrance = entrance
      this.vfunc_snapshot(snapshot)
      this.entrance = arrived
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const width = this.get_width(),
        height = this.get_height()
      if (width <= 0 || height <= 0 || !this.shown) return
      this.shown.lines = this.textLines()

      snapshot.push_clip(rect(0, 0, width, height))
      if (this.previous) this.drawScene(snapshot, width, height, this.previous)
      const eased = this.previous ? 1 - (1 - this.transition) ** 3 : 1
      faded(snapshot, eased, () => this.drawScene(snapshot, width, height, this.shown!))
      snapshot.pop()
    }

    private drawScene(
      snapshot: Gtk.Snapshot,
      width: number,
      height: number,
      { weather, sky, lines: shownLines }: Shown,
    ) {
      const fade = this.displayFade
      if (fade >= 1) return snapshot.append_color(rgba(sky.page), rect(0, 0, width, height))
      // The right side of the sky stays the same in a narrower panel.
      const left = width - skyWidth
      const lines = shownLines.map((line) => ({ ...line, right: line.right - left }))
      snapshot.save()
      snapshot.translate(point(left, 0))
      drawAir(snapshot, sky, skyWidth, height, widest(lines))
      this.drawContents(snapshot, sky, weather, lines)
      if (fade > 0) snapshot.append_color(rgba(sky.page, fade), rect(0, 0, skyWidth, height))
      snapshot.restore()
    }

    private drawContents(
      snapshot: Gtk.Snapshot,
      sky: Sky,
      weather: SceneWeather,
      lines: TextLine[],
    ) {
      const { glow, rise, clouds, rest } = this.entrance
      const { kind } = sky
      const right = widest(lines)
      faded(snapshot, rest * sky.stars, () => drawStars(snapshot, sky, right, this.seconds))

      snapshot.save()
      snapshot.translate(point(0, (1 - rise) * riseHeight))
      faded(snapshot, glow * sky.sun.shown, () => drawSun(snapshot, sky, this.seconds))
      faded(snapshot, glow * sky.moon.shown, () => drawMoon(snapshot, sky, this.seconds))
      snapshot.restore()

      if (sky.covered > 0)
        snapshot.append_color(rgba(sky.sheet, sky.covered), rect(0, 0, skyWidth, skyHeight))
      faded(snapshot, rest, () => {
        if (kind === "rain" || kind === "storm")
          this.drawRain(snapshot, skyWidth, skyHeight, weather, kind, this.seconds)
        if (kind === "snow") this.drawSnow(snapshot, skyWidth, skyHeight, weather, this.seconds)
      })
      faded(snapshot, between(clouds, 0, 0.5), () => this.drawClouds(snapshot, sky, lines))
      faded(snapshot, rest, () => {
        if (kind === "storm" && this.tick !== undefined) this.drawLightning(snapshot)
        if (kind === "fog") this.drawFog(snapshot, skyWidth, skyHeight, weather.day, this.seconds)
      })
      faded(snapshot, sky.covered, () => drawVeil(snapshot, sky, skyWidth, lines))
    }

    /** The clouds from the furthest to the nearest. */
    private drawClouds(snapshot: Gtk.Snapshot, sky: Sky, lines: TextLine[]) {
      const order = sky.clouds
        .map((_cloud, index) => index)
        .filter((index) => sky.clouds[index].shown)
      for (const index of order.sort((a, b) => sky.clouds[a].depth - sky.clouds[b].depth)) {
        const cloud = sky.clouds[index]
        const travel = (1 - this.entrance.clouds) * cloudTravel * (0.5 + cloud.depth * 0.5)
        const bob = Math.sin(this.seconds * 0.24 + index * 1.7) * 1.8
        const x = cloudX(cloud, this.cloudSeconds) + travel
        drawCloud(snapshot, sky, index, x, cloud.y + bob, lines)
      }
    }

    /** Sheet lightning lights up the front of the clouds. */
    private drawLightning(snapshot: Gtk.Snapshot) {
      const { intensity, seed } = lightningPulse(this.seconds)
      if (intensity <= 0.005) return
      const x = skyWidth * 0.7 + ((seed % 3) - 1) * 26
      const y = 152 + (seed % 2) * 18
      const glow = color("#8aa4eb")
      snapshot.append_linear_gradient(rect(0, 0, skyWidth, 300), point(0, 0), point(0, 300), [
        new Gsk.ColorStop({ offset: 0, color: withAlpha(glow, intensity * 0.34) }),
        new Gsk.ColorStop({ offset: 1, color: withAlpha(glow, 0) }),
      ])
      ellipticalGlow(snapshot, x, y, 175, 76, glow, intensity * 0.5)
      ellipticalGlow(snapshot, x - 44, y + 24, 96, 40, color("#e2e9ff"), intensity * 0.4)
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

export type WeatherSceneWidget = InstanceType<typeof Scene>

export default function WeatherScene({
  weather,
  fade,
  active,
  textLines,
}: {
  weather: Accessor<SceneWeather>
  /** 0 while the hero is in view, 1 once it has scrolled away. */
  fade: Accessor<number>
  active: Accessor<boolean>
  textLines: () => TextLine[]
}): WeatherSceneWidget {
  const scene = new Scene({
    css_classes: ["weather-scene"],
    hexpand: true,
    vexpand: true,
    can_target: false,
    accessible_role: Gtk.AccessibleRole.PRESENTATION,
  })
  scene.setup(textLines)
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
    if (active()) scene.restart()
  })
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
