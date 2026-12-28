import { createEffect, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import { between } from "./easing"
import { Lightning } from "./lightning-drawing"
import { drawMist } from "./mist"
import { motionAllowed } from "./Motion"
import { Precipitation } from "./precipitation-drawing"
import { cloudX, skyHeight, skyInterval, skyOf, skyWidth, type SceneWeather, type Sky } from "./sky"
import {
  drawAir,
  drawBottom,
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
import { point, rect } from "./still"
import type { SkyEntrance } from "./weather-transition"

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

/** What is shown: the weather itself, its sky, what falls in it, and the text that is on it. */
type Shown = {
  weather: SceneWeather
  sky: Sky
  precipitation: Precipitation | null
  lines: TextLine[]
}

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
    private lightning = new Lightning()

    setup(textLines: () => TextLine[]) {
      this.textLines = textLines
    }

    /** Starts over with the clouds where they are when the page opens. */
    restart() {
      this.seconds = 0
      this.cloudSeconds = 0
      this.queue_draw()
    }

    setWeather(weather: SceneWeather | null) {
      const sky = weather && skyOf(weather)
      const before = this.shown
      this.shown = sky && {
        weather,
        sky,
        precipitation: sky.fall && new Precipitation(sky.fall, sky),
        lines: before?.lines ?? [],
      }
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

    private drawScene(snapshot: Gtk.Snapshot, width: number, height: number, shown: Shown) {
      const { sky } = shown
      const fade = this.displayFade
      if (fade >= 1) return snapshot.append_color(rgba(sky.page), rect(0, 0, width, height))
      // The right side of the sky stays the same in a narrower panel.
      const left = width - skyWidth
      const lines = shown.lines.map((line) => ({ ...line, right: line.right - left }))
      snapshot.save()
      snapshot.translate(point(left, 0))
      drawAir(snapshot, sky, skyWidth, height, widest(lines))
      this.drawContents(snapshot, { ...shown, lines })
      if (fade > 0) snapshot.append_color(rgba(sky.page, fade), rect(0, 0, skyWidth, height))
      snapshot.restore()
    }

    private drawContents(snapshot: Gtk.Snapshot, { sky, precipitation, lines }: Shown) {
      const { glow, rise, clouds, rest } = this.entrance
      const right = widest(lines)
      faded(snapshot, rest * sky.stars, () => drawStars(snapshot, sky, right, this.seconds))

      snapshot.save()
      snapshot.translate(point(0, (1 - rise) * riseHeight))
      faded(snapshot, glow * sky.sun.shown, () => drawSun(snapshot, sky, this.seconds))
      faded(snapshot, glow * sky.moon.shown, () => drawMoon(snapshot, sky, this.seconds))
      snapshot.restore()

      if (sky.covered > 0)
        snapshot.append_color(rgba(sky.sheet, sky.covered), rect(0, 0, skyWidth, skyHeight))
      const places = this.cloudPlaces(sky)
      const lightning =
        sky.kind === "storm" && this.tick !== undefined
          ? this.lightning.update(sky, places, this.seconds)
          : 0
      if (lightning > 0) this.lightning.drawBolt(snapshot, places, lightning)
      // All of it is behind all clouds.
      if (precipitation) {
        precipitation.prepare(this)
        faded(snapshot, rest, () => {
          for (const { index, x, y } of places)
            precipitation.draw(snapshot, index, x, y, this.seconds)
        })
      }
      faded(snapshot, between(clouds, 0, 0.5), () => {
        for (const place of places) {
          drawCloud(snapshot, sky, place.index, place.x, place.y, lines)
          if (lightning > 0) this.lightning.drawCloud(snapshot, sky, place, lightning)
        }
      })
      faded(snapshot, sky.covered, () => {
        drawVeil(snapshot, sky, lines)
        faded(snapshot, sky.mist.strength * rest, () => drawMist(snapshot, sky, this.seconds))
        drawBottom(snapshot, sky)
      })
    }

    /** Where the clouds are at the moment, from the furthest to the nearest. */
    private cloudPlaces({ clouds }: Sky) {
      return clouds
        .map((cloud, index) => {
          const travel = (1 - this.entrance.clouds) * cloudTravel * (0.5 + cloud.depth * 0.5)
          const bob = Math.sin(this.seconds * 0.24 + index * 1.7) * 1.8
          const x = cloudX(cloud, this.cloudSeconds) + travel
          return { index, x, y: cloud.y + bob, depth: cloud.depth, shown: cloud.shown }
        })
        .filter(({ shown }) => shown > 0)
        .sort((a, b) => a.depth - b.depth)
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
  weather: Accessor<SceneWeather | null>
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
