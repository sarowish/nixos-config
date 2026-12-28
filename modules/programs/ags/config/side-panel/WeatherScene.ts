import { createEffect, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import { between, mix } from "./easing"
import { Lightning } from "./lightning-drawing"
import { drawMist } from "./mist"
import { Motion, motionAllowed } from "./Motion"
import type { Fall } from "./precipitation"
import { Precipitation } from "./precipitation-drawing"
import { drawRowDetails, drawRowMist } from "./row-drawing"
import { carried, rowSky, type RowSky, type Spot } from "./row-sky"
import { mixed, skyHeight, skyInterval, skyOf, skyWidth, type SceneWeather, type Sky } from "./sky"
import {
  drifted,
  placesOf,
  skyBetween,
  skyChangeMs,
  type CloudPlace,
  type SkyMoment,
} from "./sky-change"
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

// The clouds start this far from their places when the sky opens, the nearest the furthest. While the
// weather row turns into the sky, they start closer.
const cloudTravel = { opening: [55, 110], row: [36, 70] }
// How far the sun, the moon and a cloud reach above their middles.
const tall = { sun: 30, moon: 26, cloud: 62 }
const riseHeight = 60
/** The sky once everything in it is there. */
const arrived: SkyEntrance = { rise: 1, clouds: 1, rest: 1, row: null }

const FADE_LERP_SECONDS = 0.18

/** What is shown: the weather itself, its sky, and what falls in it. */
type Shown = {
  weather: SceneWeather
  sky: Sky
  precipitation: Precipitation | null
}

type Moment = SkyMoment<Precipitation>

const sameValues = <Values extends object>(one: Values, other: Values) =>
  Object.entries(one).every(([key, value]) => other[key as keyof Values] === value)

/** Rain that stays the same keeps falling where it is. */
function fallingAs(fall: Fall, sky: Sky, before: Shown | null) {
  const last = before?.sky.fall
  const kept = last && sameValues(fall, last) ? before.precipitation : null
  return kept ?? new Precipitation(fall, sky)
}

type Point = { x: number; y: number }

/** The picture of the weather row while it turns into the sky. */
type GrowingRow = NonNullable<SkyEntrance["row"]> & { origin: Point; picture: RowSky }

const fromRow = ({ x, y, scale }: Spot, origin: Point): Spot => ({
  x: x + origin.x,
  y: y + origin.y,
  scale,
})

function growingDiscs({ sun, moon }: Sky, { picture, origin, growth }: GrowingRow) {
  const { sky } = picture
  return {
    sun: {
      ...sun,
      ...carried(fromRow(sky.sun, origin), sun, growth, tall.sun),
      grown: growth,
    },
    moon: {
      ...moon,
      ...carried(fromRow(sky.moon, origin), moon, growth, tall.moon),
      grown: growth,
    },
  }
}

const Scene = GObject.registerClass(
  class WeatherScene extends Gtk.Widget {
    private shown: Shown | null = null
    /** While the weather changes: what was there when it started, and how far it is. */
    private change: { from: Moment; cloudSeconds: number; ms: number } | null = null
    private changing = new Motion(this, (ms, done) => {
      if (!this.change) return
      this.change = done ? null : { ...this.change, ms }
      this.queue_draw()
    })
    /** The lines of text on the sky, wherever the page is scrolled to. */
    private textLines: () => TextLine[] = () => []
    /** The lines as they were drawn the last time. */
    private lines: TextLine[] = []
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
    private origin: Point = { x: 0, y: 0 }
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
      if (weather && this.shown && sameValues(weather, this.shown.weather)) return
      const sky = weather && skyOf(weather)
      const before = this.shown
      const from = before && this.moment(before, this.lines)
      this.shown = sky && {
        weather,
        sky,
        precipitation: sky.fall && fallingAs(sky.fall, sky, before),
      }
      this.changing.stop()
      this.change = null
      if (this.motionAllowed && this.get_mapped() && from && sky) {
        this.change = { from, cloudSeconds: this.cloudSeconds, ms: 0 }
        this.changing.run(0, skyChangeMs)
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

    /** The sky as it is now, with the text on it at `lines`. */
    private moment({ sky, precipitation }: Shown, lines: TextLine[]): Moment {
      const goal: Moment = {
        sky,
        clouds: placesOf(sky, this.cloudSeconds),
        falling: precipitation ? [{ drops: precipitation, shown: 1 }] : [],
        lines,
      }
      if (!this.change) return goal
      const { from, cloudSeconds, ms } = this.change
      const clouds = drifted(from.clouds, this.cloudSeconds - cloudSeconds)
      return skyBetween({ ...from, clouds }, goal, ms / skyChangeMs)
    }

    animate(enabled: boolean) {
      this.motionAllowed = enabled
      if (!enabled) {
        this.changing.stop()
        this.change = null
        this.displayFade = this.targetFade
        this.fadeProgress = 1
      }
      this.syncTick()
    }

    private interval() {
      if (!this.motionAllowed || !this.get_mapped()) return null
      return skyInterval(this.shown?.sky ?? null, this.hidden, this.fadeProgress < 1)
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
        if (this.fadeProgress < 1) {
          this.fadeProgress = Math.min(1, this.fadeProgress + dt / FADE_LERP_SECONDS)
          const eased = 1 - (1 - this.fadeProgress) ** 3
          this.displayFade = this.fadeFrom + (this.targetFade - this.fadeFrom) * eased
        }
        this.queue_draw()
        return true
      })
    }

    /** Draws the scene on its way in, for the animation that opens the panel. */
    paint(snapshot: Gtk.Snapshot, entrance: SkyEntrance) {
      this.entrance = entrance
      this.vfunc_snapshot(snapshot)
      this.entrance = arrived
    }

    /** Only the colour of the page. */
    paintPage(snapshot: Gtk.Snapshot) {
      if (!this.shown) return
      const bounds = rect(0, 0, this.get_width(), this.get_height())
      snapshot.append_color(rgba(this.shown.sky.page), bounds)
    }

    /**
     * Draws the sky without the colour of the page while the picture in the weather row turns into
     * it. `origin` is where that picture starts.
     */
    paintGrowing(snapshot: Gtk.Snapshot, entrance: SkyEntrance, origin: Point) {
      if (!this.shown) return
      this.entrance = entrance
      this.origin = origin
      const moment = this.moment(this.shown, this.lines)
      // A page that is scrolled down has no sky, but the picture still has to get back.
      faded(snapshot, 1 - this.displayFade * entrance.rest, () => this.drawSky(snapshot, moment))
      this.entrance = arrived
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const width = this.get_width(),
        height = this.get_height()
      if (width <= 0 || height <= 0 || !this.shown) return
      const moment = this.moment(this.shown, this.textLines())
      this.lines = moment.lines

      const { page } = moment.sky
      const bounds = rect(0, 0, width, height)
      const fade = this.displayFade
      snapshot.push_clip(bounds)
      snapshot.append_color(rgba(page), bounds)
      if (fade < 1) this.drawSky(snapshot, moment)
      if (fade > 0 && fade < 1) snapshot.append_color(rgba(page, fade), bounds)
      snapshot.pop()
    }

    private drawSky(snapshot: Gtk.Snapshot, moment: Moment) {
      // The right side of the sky stays the same in a narrower panel.
      const left = this.get_width() - skyWidth
      const lines = moment.lines.map((line) => ({ ...line, right: line.right - left }))
      const { row } = this.entrance
      const origin = { x: this.origin.x - left, y: this.origin.y }
      snapshot.save()
      snapshot.translate(point(left, 0))
      this.drawContents(
        snapshot,
        { ...moment, lines },
        row && { ...row, origin, picture: rowSky(moment.sky) },
      )
      snapshot.restore()
    }

    private drawContents(
      snapshot: Gtk.Snapshot,
      { sky, clouds: drifting, falling, lines }: Moment,
      row: GrowingRow | null,
    ) {
      const { rise, clouds, rest } = this.entrance
      const right = widest(lines)
      faded(snapshot, rest, () => {
        drawAir(snapshot, sky, right)
        faded(snapshot, sky.stars, () => drawStars(snapshot, sky, right, this.seconds))
      })

      const { sun, moon } = row ? growingDiscs(sky, row) : sky
      const disc = sun.shown ? sun : moon.shown ? moon : null
      const lit = row && disc ? { ...sky, light: { ...sky.light, x: disc.x, y: disc.y } } : sky
      snapshot.save()
      snapshot.translate(point(0, (1 - rise) * riseHeight))
      faded(snapshot, sun.shown, () => drawSun(snapshot, sun, this.seconds))
      faded(snapshot, moon.shown, () => drawMoon(snapshot, moon, this.seconds))
      snapshot.restore()

      if (sky.covered > 0)
        snapshot.append_color(rgba(sky.sheet, sky.covered * rest), rect(0, 0, skyWidth, skyHeight))
      const places = this.cloudPlaces(drifting, row)
      const storm = sky.kind === "storm" && (!this.change || this.change.from.sky.kind === "storm")
      const lightning =
        storm && this.tick !== undefined && !row
          ? this.lightning.update(sky, places, this.seconds)
          : 0
      if (lightning > 0) this.lightning.drawBolt(snapshot, places, lightning)
      // All of it is behind all clouds.
      for (const { drops, shown } of falling) {
        drops.prepare(this)
        faded(snapshot, shown * rest, () => {
          for (const { index, x, y, cloud } of places)
            faded(snapshot, cloud.shown, () => drops.draw(snapshot, index, x, y, this.seconds))
        })
      }
      const front = row && places.filter(({ index }) => row.picture.sky.clouds[index].shown).at(-1)
      const details = () => {
        if (!row) return
        snapshot.save()
        snapshot.translate(point(row.origin.x, row.origin.y))
        faded(snapshot, row.details, () => drawRowDetails(snapshot, row.picture))
        snapshot.restore()
      }
      if (!front) details()
      for (const place of places) {
        const { index, x, y, cloud } = place
        if (place === front) details()
        const guest = row !== null && !row.picture.sky.clouds[index].shown
        // The clouds of the row stay solid until they have passed the text.
        const textShown = row && !guest ? between(row.growth, 0.75, 1) : 1
        faded(snapshot, guest ? clouds : 1, () =>
          drawCloud(snapshot, lit, cloud, index, x, y, lines, textShown),
        )
        if (lightning > 0) this.lightning.drawCloud(snapshot, sky, place, lightning)
      }
      if (row?.picture.mist) {
        snapshot.save()
        snapshot.translate(point(row.origin.x, row.origin.y))
        faded(snapshot, row.details, () => drawRowMist(snapshot))
        snapshot.restore()
      }
      faded(snapshot, sky.covered * rest, () => {
        drawVeil(snapshot, sky, lines)
        faded(snapshot, sky.mist.strength, () => drawMist(snapshot, sky, this.seconds))
        drawBottom(snapshot, sky)
      })
    }

    /**
     * The clouds on their way into the sky, from the furthest to the nearest. They slowly move up and
     * down.
     */
    private cloudPlaces(places: CloudPlace[], row: GrowingRow | null): CloudPlace[] {
      const [near, far] = row ? cloudTravel.row : cloudTravel.opening
      return places
        .map(({ index, x, y, cloud }) => {
          const start = row?.picture.sky.clouds[index]
          const bob = Math.sin(this.seconds * 0.24 + index * 1.7) * 1.8
          const place = { x, y: y + bob, scale: cloud.scale }
          if (row && start?.shown) {
            const from = fromRow(start, row.origin)
            const spot = carried(from, place, row.growth, tall.cloud)
            const grown = { ...mixed(start, cloud, row.growth), scale: spot.scale }
            return { index, x: spot.x, y: spot.y, cloud: grown }
          }
          const travel = (1 - this.entrance.clouds) * mix(near, far, cloud.depth)
          return { index, x: x + travel, y: place.y, cloud }
        })
        .sort((a, b) => a.cloud.depth - b.cloud.depth)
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
  createEffect(() => scene.setWeather(weather()))
  createEffect(() => {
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
