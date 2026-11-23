import { createEffect, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import { weatherSceneKind, type WeatherSceneKind } from "../services/weather-state"
import { blend, color, weatherColors, withAlpha } from "./weather-colors"
import { litMoon } from "./WeatherGraphs"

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

const rect = (x: number, y: number, width: number, height: number) =>
  new Graphene.Rect().init(x, y, width, height)
const point = (x: number, y: number) => new Graphene.Point().init(x, y)
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value))

function rounded(snapshot: Gtk.Snapshot, bounds: Graphene.Rect, radius: number, fill: Gdk.RGBA) {
  snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, radius))
  snapshot.append_color(fill, bounds)
  snapshot.pop()
}

function disc(snapshot: Gtk.Snapshot, x: number, y: number, radius: number, fill: Gdk.RGBA) {
  rounded(snapshot, rect(x - radius, y - radius, radius * 2, radius * 2), radius, fill)
}

function glow(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  radius: number,
  fill: Gdk.RGBA,
  strength = 0.26,
) {
  snapshot.append_radial_gradient(
    rect(x - radius, y - radius, radius * 2, radius * 2),
    point(x, y),
    radius,
    radius,
    0,
    1,
    [
      new Gsk.ColorStop({ offset: 0, color: withAlpha(fill, strength) }),
      new Gsk.ColorStop({ offset: 0.5, color: withAlpha(fill, strength * 0.3) }),
      new Gsk.ColorStop({ offset: 1, color: withAlpha(fill, 0) }),
    ],
  )
}

/** Cloud outlines as overlapping puffs [x, y, radius] above a rounded base [x, y, width, height]. */
const cloudShapes = [
  {
    puffs: [
      [-34, 0, 22],
      [-4, -17, 32],
      [29, -3, 25],
    ],
    base: [-40, -5, 76, 28],
  },
  {
    puffs: [
      [-46, 4, 17],
      [-20, -11, 25],
      [10, -21, 30],
      [41, -4, 22],
    ],
    base: [-52, 0, 104, 25],
  },
  {
    puffs: [
      [-22, -2, 19],
      [5, -13, 23],
      [27, 1, 16],
    ],
    base: [-30, 2, 62, 19],
  },
] as const

function cloud(
  snapshot: Gtk.Snapshot,
  shape: (typeof cloudShapes)[number],
  x: number,
  y: number,
  scale: number,
  fill: Gdk.RGBA,
  opacity: number,
) {
  snapshot.save()
  snapshot.translate(point(x, y))
  snapshot.scale(scale, scale)
  snapshot.push_opacity(opacity)
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  const mask = color("#ffffff")
  for (const [px, py, radius] of shape.puffs) disc(snapshot, px, py, radius, mask)
  const [bx, by, bw, bh] = shape.base
  rounded(snapshot, rect(bx, by, bw, bh), 12, mask)
  snapshot.pop()
  snapshot.append_linear_gradient(rect(-60, -54, 120, 84), point(0, -54), point(0, 30), [
    new Gsk.ColorStop({ offset: 0, color: blend(fill, color("#ffffff"), 0.16) }),
    new Gsk.ColorStop({ offset: 1, color: withAlpha(fill, 0.28) }),
  ])
  snapshot.pop()
  snapshot.pop()
  snapshot.restore()
}

function moon(
  snapshot: Gtk.Snapshot,
  x: number,
  y: number,
  radius: number,
  phase: number | null,
  south: boolean,
) {
  const ink = color(weatherColors.moon)
  // The unlit side stays faintly visible, as earthshine does.
  disc(snapshot, x, y, radius, withAlpha(ink, 0.12))
  const cr = snapshot.append_cairo(
    rect(x - radius - 1, y - radius - 1, radius * 2 + 2, radius * 2 + 2),
  )
  cr.translate(x, y)
  // Without a phase, draw a crescent rather than invent a full moon.
  litMoon(cr, radius, phase ?? 0.2, south)
  cr.setSourceRGBA(ink.red, ink.green, ink.blue, ink.alpha)
  cr.fill()
  cr.$dispose()
}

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
    private kind: WeatherSceneKind = "unknown"
    /** 0 while the hero is in view, 1 once it has scrolled away. */
    private fade = 0
    private phase = 0
    private frame = 0
    private tick?: number

    setWeather(weather: SceneWeather) {
      this.weather = weather
      this.kind = weatherSceneKind(weather.code)
      this.queue_draw()
    }

    setFade(fade: number) {
      if (fade === this.fade) return
      this.fade = fade
      this.queue_draw()
    }

    get hidden() {
      return this.fade >= 1
    }

    animate(enabled: boolean) {
      if (!enabled || !this.get_mapped() || this.kind === "unknown" || this.hidden) {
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
        const frame = clock.get_frame_time()
        if (this.frame && frame - this.frame < 33_333) return true
        if (this.frame) this.phase += Math.min(frame - this.frame, 100_000) / 1_000_000
        this.frame = frame
        this.queue_draw()
        return true
      })
    }

    /** Sky colours from the weather, the time of day, and how far the page has scrolled. */
    private sky(base: Gdk.RGBA) {
      const { day, twilight } = this.weather
      const stormy = this.kind === "rain" || this.kind === "storm"
      const grey = this.kind === "overcast" || this.kind === "fog"
      let top =
        this.kind === "unknown"
          ? base
          : !day
            ? color("#22264e")
            : this.kind === "snow"
              ? color("#698caa")
              : stormy
                ? color("#3a547b")
                : grey
                  ? color("#60677f")
                  : color("#3475b3")
      // Around sunrise and sunset clear skies deepen, and the horizon warms.
      const clearness = stormy || grey ? 0.35 : 1
      if (this.kind !== "unknown" && twilight > 0)
        top = blend(top, color(day ? "#4a4f8f" : "#3a2f5e"), twilight * 0.55 * clearness)
      const horizon =
        this.kind === "unknown" || twilight <= 0
          ? null
          : withAlpha(color("#f2956b"), twilight * 0.42 * clearness)
      const strength = (this.kind === "unknown" ? 0 : 0.62) * (1 - this.fade * 0.45)
      return {
        top: blend(base, top, strength),
        middle: blend(base, top, 0.24 * (1 - this.fade * 0.45)),
        horizon,
      }
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const width = this.get_width(),
        height = this.get_height()
      if (width <= 0 || height <= 0) return
      // The stylesheet sets the scene's colour to the panel background, which the sky fades into.
      const base = this.get_color()
      const sky = this.sky(base)
      snapshot.push_clip(rect(0, 0, width, height))
      snapshot.append_linear_gradient(
        rect(0, 0, width, height),
        point(0, 0),
        point(0, Math.max(650, height)),
        [
          new Gsk.ColorStop({ offset: 0, color: sky.top }),
          new Gsk.ColorStop({ offset: 0.46, color: sky.middle }),
          new Gsk.ColorStop({ offset: 1, color: base }),
        ],
      )
      if (sky.horizon)
        snapshot.append_radial_gradient(
          rect(0, 120, width, 360),
          point(width * 0.75, 330),
          width * 0.9,
          170,
          0,
          1,
          [
            new Gsk.ColorStop({ offset: 0, color: sky.horizon }),
            new Gsk.ColorStop({ offset: 1, color: withAlpha(sky.horizon, 0) }),
          ],
        )
      if (this.kind === "unknown" || this.hidden) {
        snapshot.pop()
        return
      }
      // Everything that moves fades out as the hero scrolls away, keeping the cards readable.
      snapshot.push_opacity(1 - this.fade)
      this.drawContents(snapshot, width, height, sky.top)
      snapshot.pop()
      snapshot.pop()
    }

    private drawContents(snapshot: Gtk.Snapshot, width: number, height: number, sky: Gdk.RGBA) {
      const weather = this.weather,
        kind = this.kind,
        t = this.phase
      const stormy = kind === "rain" || kind === "storm"
      const cover = clamp(
        (weather.cloudCover ?? (kind === "clear" ? 5 : kind === "partly-cloudy" ? 45 : 90)) / 100,
      )
      // Sun and moon travel the right-hand part of the sky, clear of the left-aligned hero text,
      // the header and the panel's edge.
      const along = (progress: number) => ({
        x: width * (0.56 + 0.29 * progress),
        y: 265 - Math.sin(progress * Math.PI) * 115,
      })
      const open = !stormy && kind !== "overcast" && kind !== "fog"

      if (!weather.day && open) {
        const stars = Math.round(32 * (1 - cover * 0.8))
        for (let i = 0; i < stars; i++) {
          const x = (((i * 97 + 31) % 389) / 389) * width
          const y = 65 + ((i * 71) % 320)
          const alpha = (0.24 + 0.18 * Math.sin(t * (0.5 + (i % 3) * 0.13) + i)) * (1 - y / 650)
          disc(snapshot, x, y, i % 4 === 0 ? 1.7 : 1, withAlpha(color(weatherColors.moon), alpha))
        }
      }
      if (open) {
        const sun = weather.day ? (weather.sun ?? 0.6) : null
        if (sun !== null) {
          const at = along(sun),
            ink = color(weatherColors.sun)
          // Low sun is warmer and larger in its glow.
          const low = 1 - Math.sin(sun * Math.PI)
          const tint = blend(ink, color("#f59a62"), low * 0.55)
          glow(snapshot, at.x, at.y, 108 + low * 30 + Math.sin(t * 0.5) * 8, tint)
          snapshot.save()
          snapshot.translate(point(at.x, at.y))
          snapshot.rotate(t * 1.6)
          for (let i = 0; i < 12; i++) {
            snapshot.rotate(30)
            rounded(snapshot, rect(-1.5, -59, 3, 11), 1.5, withAlpha(tint, 0.45))
          }
          snapshot.restore()
          disc(snapshot, at.x, at.y, 34, tint)
        }
        if (weather.moon !== null) {
          const at = along(weather.moon)
          // The moon stays visible by day, paler.
          snapshot.push_opacity(weather.day ? 0.45 : 1)
          if (!weather.day) glow(snapshot, at.x, at.y, 90, color(weatherColors.moon), 0.18)
          moon(snapshot, at.x, at.y, weather.day ? 22 : 30, weather.phase, weather.south)
          snapshot.pop()
        }
      }
      if (cover > 0.08 || kind !== "clear") {
        // Keep the moving clouds quieter behind the left-aligned hero text.
        snapshot.push_mask(Gsk.MaskMode.ALPHA)
        snapshot.append_linear_gradient(rect(0, 0, width, height), point(0, 0), point(width, 0), [
          new Gsk.ColorStop({ offset: 0, color: withAlpha(color("#ffffff"), 0.18) }),
          new Gsk.ColorStop({ offset: 0.35, color: withAlpha(color("#ffffff"), 0.3) }),
          new Gsk.ColorStop({ offset: 0.72, color: color("#ffffff") }),
        ])
        snapshot.pop()
        const heavy = stormy || kind === "overcast" || kind === "snow"
        const light = blend(color(weatherColors.cloud), sky, weather.day ? 0.12 : 0.42)
        const fill = heavy ? blend(light, color("#3b4252"), stormy ? 0.4 : 0.2) : light
        const count = Math.max(kind === "clear" ? 0 : 2, Math.round(cover * 7))
        const drift = 5 + Math.min(weather.wind ?? 8, 60) * 0.16
        const span = width + 300
        // The far layer moves at half speed for depth; the near layer is larger and denser.
        for (const [layer, members] of [
          [0, Math.ceil(count / 2)],
          [1, Math.floor(count / 2)],
        ] as const)
          for (let i = 0; i < members; i++) {
            const seed = (i + 0.5) / members + layer * 0.37
            const speed = drift * (layer ? 1 : 0.5) * (1 + (i % 3) * 0.12)
            const x = ((((seed * span + t * speed) % span) + span) % span) - 150
            const y =
              (layer ? 225 : 165) + ((i * 53 + layer * 29) % 70) + Math.sin(t * 0.22 + i) * 5
            const scale = (layer ? 1.15 : 0.8) + ((i * 37) % 10) / 25
            const opacity =
              kind === "fog" ? 0.14 : (layer ? 0.38 : 0.22) + (heavy ? 0.12 : 0) + (i % 2) * 0.05
            cloud(
              snapshot,
              cloudShapes[(i + layer * 2) % cloudShapes.length],
              x,
              y,
              scale,
              layer ? fill : blend(fill, sky, 0.3),
              opacity,
            )
          }
        snapshot.pop()
      }
      if (stormy || kind === "snow") {
        const snow = kind === "snow"
        // Light drizzle shows a few drops; a downpour fills the sky.
        const rate = Math.sqrt(Math.max(weather.intensity ?? 0.3, 0.1))
        const count = Math.round(
          clamp(12 + rate * (snow ? 26 : 30), 14, kind === "storm" ? 110 : 90),
        )
        const fill = color(snow ? weatherColors.snow : weatherColors.rain)
        const fall = snow ? 26 + rate * 6 : 240 + rate * 40
        for (let i = 0; i < count; i++) {
          const speed = fall + (i % (snow ? 7 : 5)) * (snow ? 5 : 28)
          const y = ((i * 139 + t * speed) % (height + 150)) - 70
          const sway = snow ? 10 : 46 + Math.min(weather.wind ?? 0, 60) * 0.5
          const x =
            ((((i * 83 - t * sway + Math.sin(t * 0.7 + i) * (snow ? 14 : 0)) % (width + 80)) +
              width +
              80) %
              (width + 80)) -
            40
          const alpha = (0.25 + (i % 4) * 0.1) * Math.exp(-Math.max(0, y - 300) / 330)
          if (snow) disc(snapshot, x, y, 1.7 + (i % 3) * 0.6, withAlpha(fill, alpha))
          else {
            snapshot.save()
            snapshot.translate(point(x, y))
            snapshot.rotate(16)
            rounded(
              snapshot,
              rect(-0.7, 0, 1.4, 13 + rate * 3 + (i % 3) * 4),
              0.7,
              withAlpha(fill, alpha),
            )
            snapshot.restore()
          }
        }
      }
      if (kind === "fog") {
        for (let i = 0; i < 3; i++) {
          const y = 220 + i * 110 + Math.sin(t * 0.18 + i) * 12
          glow(
            snapshot,
            width / 2 + Math.sin(t * 0.12 + i) * 65,
            y,
            width * 0.9,
            color(weatherColors.cloud),
          )
        }
      }
      if (kind === "storm" && this.tick !== undefined) {
        const lightning = t % 15
        const alpha =
          lightning > 8 && lightning < 8.18 ? Math.sin(((lightning - 8) / 0.18) * Math.PI) * 0.3 : 0
        if (alpha > 0) {
          snapshot.append_color(
            withAlpha(color("#d4d4ff"), alpha * 0.25),
            rect(0, 0, width, height),
          )
          const cr = snapshot.append_cairo(rect(width * 0.6, 180, 80, 180))
          cr.setSourceRGBA(0.83, 0.83, 1, alpha)
          cr.moveTo(width * 0.7, 185)
          cr.lineTo(width * 0.64, 247)
          cr.lineTo(width * 0.71, 238)
          cr.lineTo(width * 0.65, 300)
          cr.lineTo(width * 0.8, 221)
          cr.lineTo(width * 0.72, 228)
          cr.closePath()
          cr.fill()
          cr.$dispose()
        }
      }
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
  function animate() {
    const reduced =
      "gtk_interface_reduced_motion" in settings &&
      settings.gtk_interface_reduced_motion === Gtk.ReducedMotion.REDUCE
    scene.animate(active.peek() && settings.gtk_enable_animations && !reduced)
  }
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
