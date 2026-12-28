import { weatherSceneKind, type WeatherSceneKind } from "../services/weather-state"
import { mix } from "./easing"
import { fallOf, type Fall } from "./precipitation"

/** The weather that a sky shows; everything but `code` and `day` may be unknown. */
export type SceneWeather = {
  code: number | null
  day: boolean
  wind: number | null
  /** Percent of the sky. */
  cloudCover: number | null
  /** Percent chance of precipitation soon. */
  chance: number | null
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

export type Rgb = [number, number, number]

/** A sky is drawn in this size. A wider or narrower scene shows more or less of its left side. */
export const skyWidth = 400
export const skyHeight = 354

/** One of the clouds. A sky always has all of `cloudShapes`, even if it shows only some of them. */
export type Cloud = {
  /** Where its middle is at the start. */
  x: number
  y: number
  scale: number
  /** It drifts to the right by `speed` pixels per second. After `length` it comes back at `start`. */
  speed: number
  start: number
  length: number
  /** From 0 (far) to 1 (near). Nearer clouds are in front of others. */
  depth: number
  shown: number
  /** 1 for a cloud that the sun or moon lights, 0 for one of a covered sky, lit from above. */
  fair: number
  /** The colours of a cloud of a covered sky. */
  top: Rgb
  low: Rgb
  /** How far down it stays solid. Below that it melts away. */
  melt: number
}

/** The sun or moon. */
type Disc = {
  x: number
  y: number
  scale: number
  shown: number
  /** How far its rings have grown out of it, from 0 to 1. */
  grown: number
}

/** Everything that a scene draws, in numbers, so that one sky can turn into another. */
export type Sky = {
  kind: WeatherSceneKind
  /** The colour of the whole page and of the sections on it. */
  page: Rgb
  section: Rgb
  /** How much of the open sky is behind clouds, and the colour between them. */
  covered: number
  sheet: Rgb
  /** How calm a covered sky is behind the text. */
  calm: number
  /** The lighter sky around the sun or moon. */
  glow: { x: number; y: number; color: Rgb; strength: number }
  /** What lights the fair clouds: from where, and with which edge, body and shaded side. */
  light: { x: number; y: number; up: number; lit: Rgb; body: Rgb; base: Rgb }
  sun: Disc & { color: Rgb; rings: Rgb }
  moon: Disc & {
    /** From 0 (new) over 0.5 (full) to 1. */
    phase: number
    south: boolean
    /** How strong its rings are. */
    power: number
  }
  stars: number
  clouds: Cloud[]
  fall: Fall | null
  mist: { strength: number; low: Rgb; puff: Rgb }
}

export const rgb = (hex: string) =>
  [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)) as Rgb

/** Goes from one value to another by its numbers. Everything else is that of `to`. */
export function mixed<Value>(from: Value, to: Value, amount: number): Value {
  if (typeof from === "number" && typeof to === "number") return mix(from, to, amount) as Value
  if (Array.isArray(from) && Array.isArray(to))
    return to.map((value, index) => mixed(from[index], value, amount)) as Value
  if (from && to && typeof from === "object" && typeof to === "object")
    return Object.fromEntries(
      Object.entries(to).map(([key, value]) => [
        key,
        mixed((from as Record<string, unknown>)[key], value, amount),
      ]),
    ) as Value
  return to
}

export const cssColor = (color: Rgb) => `rgb(${color.map(Math.round).join(", ")})`

/**
 * The outline of each cloud, by its index in `cloudOutlines`, and whether it is mirrored. The clouds
 * of a fair sky aren't, because their light comes from one side.
 */
export const cloudShapes = [
  { outline: 1 },
  { outline: 5 },
  { outline: 4, mirrored: true },
  { outline: 3 },
  { outline: 2 },
  { outline: 0, mirrored: true },
  { outline: 3, mirrored: true },
  { outline: 0 },
  { outline: 2 },
  { outline: 5 },
  { outline: 1 },
  { outline: 4 },
  { outline: 1 },
  { outline: 4 },
  { outline: 5 },
  { outline: 2, mirrored: true },
  { outline: 3 },
  { outline: 3 },
  { outline: 2 },
  { outline: 4, mirrored: true },
]

type Place = [x: number, y: number, scale: number, depth: number]

// Where the clouds of a covered sky start. They are of all sizes and at all heights, without rows.
const overcastPlaces: Place[] = [
  [-130, 116, 0.62, 0.05],
  [280, 108, 0.74, 0.08],
  [20, 94, 0.7, 0.1],
  [540, 102, 0.64, 0.1],
  [140, 136, 0.66, 0.12],
  [420, 128, 0.68, 0.14],
  [-170, 174, 0.95, 0.35],
  [500, 162, 0.9, 0.36],
  [370, 182, 1.05, 0.38],
  [110, 190, 1.02, 0.4],
  [0, 68, 1, 0.42],
  [265, 64, 0.98, 0.45],
  [230, 230, 1.36, 0.64],
  [-80, 238, 1.3, 0.66],
  [545, 236, 1.22, 0.68],
  [75, 260, 1.2, 0.7],
  [395, 262, 1.28, 0.72],
  [-150, 330, 1.7, 0.95],
  [410, 334, 1.65, 0.97],
  [140, 342, 1.8, 1],
]
// Higher up, with open sky below them for the rain or snow. The last three clouds have no place.
const rainPlaces: Place[] = [
  [-130, 76, 0.62, 0.05],
  [280, 72, 0.74, 0.08],
  [20, 64, 0.7, 0.1],
  [540, 68, 0.64, 0.1],
  [140, 88, 0.66, 0.12],
  [420, 82, 0.68, 0.14],
  [-170, 122, 0.95, 0.4],
  [500, 112, 0.9, 0.38],
  [370, 126, 1.02, 0.4],
  [110, 132, 1, 0.42],
  [0, 100, 1, 0.45],
  [265, 96, 0.98, 0.48],
  [235, 162, 1.22, 0.78],
  [-95, 170, 1.2, 0.8],
  [535, 166, 1.18, 0.82],
  [72, 178, 1.08, 0.86],
  [390, 180, 1.12, 0.88],
]

/** A row of clouds that pass one after another at the same speed. */
type Row = {
  speed: number
  start: number
  length: number
  depth: number
  clouds: { cloud: number; x: number; y: number; scale: number }[]
}
const farRow: Row = {
  speed: 2.6,
  start: -70,
  length: 520,
  depth: 0.2,
  clouds: [
    { cloud: 10, x: 85, y: 145, scale: 0.5 },
    { cloud: 7, x: 215, y: 98, scale: 0.36 },
    { cloud: 8, x: 345, y: 134, scale: 0.4 },
    { cloud: 9, x: 475, y: 158, scale: 0.46 },
  ],
}
const nearRow: Row = {
  speed: 4.2,
  start: -100,
  length: 580,
  depth: 0.6,
  clouds: [
    { cloud: 16, x: 99, y: 184, scale: 0.64 },
    { cloud: 11, x: 244, y: 212, scale: 0.82 },
    { cloud: 12, x: 389, y: 196, scale: 0.6 },
    { cloud: 14, x: 534, y: 254, scale: 0.64 },
  ],
}
const fewClouds: Row = {
  speed: 2.6,
  start: -100,
  length: 900,
  depth: 0.2,
  clouds: [
    { cloud: 11, x: 236, y: 214, scale: 0.44 },
    { cloud: 12, x: 386, y: 88, scale: 0.34 },
    { cloud: 7, x: 690, y: 88, scale: 0.36 },
  ],
}

/** The rows of a fair sky. More of the sky covered means more clouds, up to eight. */
function fairRows(kind: WeatherSceneKind, cover: number): Row[] {
  if (kind === "clear" && cover < 0.12) return []
  if (kind === "clear" || cover < 0.3) return [fewClouds]
  if (cover >= 0.42) return [farRow, nearRow]
  const without = (row: Row, cloud: number) => ({
    ...row,
    clouds: row.clouds.filter((place) => place.cloud !== cloud),
  })
  return [without(farRow, 9), without(nearRow, 14)]
}

type Cover = {
  page: Rgb
  section: Rgb
  sheet: Rgb
  farTop: Rgb
  nearTop: Rgb
  farLow: Rgb
  nearLow: Rgb
}
const cover = (
  page: string,
  section: string,
  sheet: string,
  farTop: string,
  nearTop: string,
  farLow: string,
  nearLow: string,
): Cover => ({
  page: rgb(page),
  section: rgb(section),
  sheet: rgb(sheet),
  farTop: rgb(farTop),
  nearTop: rgb(nearTop),
  farLow: rgb(farLow),
  nearLow: rgb(nearLow),
})
const covers = {
  dry: cover("#5b6c83", "#48586e", "#8796ab", "#a3b0c1", "#adbac9", "#8796ab", "#8493a8"),
  // An overcast sky that is about to rain.
  heavy: cover("#495a71", "#37475c", "#506178", "#687990", "#71829a", "#506178", "#506178"),
  rain: cover("#43586f", "#32455b", "#526982", "#677d96", "#748aa3", "#4d637b", "#40546a"),
  snow: cover("#516682", "#415570", "#667c98", "#8195ad", "#94a7bd", "#647995", "#566b87"),
  storm: cover("#3a4763", "#2d3952", "#475674", "#5a698a", "#647497", "#414f6c", "#333f5a"),
  fog: cover("#566370", "#485460", "#6f7d8b", "#7b8997", "#8593a1", "#6f7d8b", "#6f7d8b"),
}

const nightBlue = rgb("#15183a")
/** Every colour moves towards night the same way, so skies stay as different as they are by day. */
const atNight = (day: Cover, amount = 0.6) =>
  Object.fromEntries(
    Object.entries(day).map(([key, color]) => [key, mixed(color, nightBlue, amount)]),
  ) as Cover
const mauve = rgb("#6d4a6f")
/** At sunset, a covered sky gets a little mauve and orange on the tops of its clouds. */
function atSunset(day: Cover): Cover {
  const dim = atNight(day, 0.28)
  const warm = (color: Rgb) => mixed(color, mauve, 0.38)
  const orange = rgb("#e0a08e")
  return {
    page: warm(dim.page),
    section: warm(dim.section),
    sheet: warm(dim.sheet),
    farTop: mixed(dim.farTop, orange, 0.28),
    nearTop: mixed(dim.nearTop, orange, 0.34),
    farLow: warm(dim.farLow),
    nearLow: warm(dim.nearLow),
  }
}

/** Mist moves towards night and sunset like the clouds behind it. */
function mistColors(day: boolean, twilight: number) {
  const at = (color: Rgb, night: number) =>
    mixed(
      day ? color : mixed(color, nightBlue, night),
      mixed(mixed(color, nightBlue, 0.28), mauve, 0.38),
      twilight,
    )
  return { low: at(rgb("#a7b3bf"), 0.6), puff: at(rgb("#c9d2db"), 0.55) }
}

const fairSkies = {
  day: {
    page: rgb("#3a699f"),
    section: rgb("#2c5485"),
    lit: rgb("#eaf2fc"),
    body: rgb("#cbddf3"),
    base: rgb("#a3c0e4"),
    up: 1.1,
    sun: rgb("#ffd67c"),
    rings: rgb("#ffd67c"),
    glow: rgb("#a0d8ff"),
    glowStrength: 1,
  },
  sunset: {
    page: rgb("#6d4a6f"),
    section: rgb("#573a5e"),
    lit: rgb("#f8c69e"),
    body: rgb("#d0969b"),
    base: rgb("#a97492"),
    up: 0.45,
    sun: rgb("#ffb86b"),
    rings: rgb("#ffb86b"),
    glow: rgb("#ffae85"),
    glowStrength: 0.9,
  },
  night: {
    page: rgb("#25284a"),
    section: rgb("#343762"),
    lit: rgb("#959fce"),
    body: rgb("#636e9f"),
    base: rgb("#49527f"),
    up: 0.7,
    sun: rgb("#ffb86b"),
    rings: rgb("#ffb86b"),
    glow: rgb("#8d9bf0"),
    glowStrength: 0.6,
  },
}

/**
 * The path of the sun and the moon, right of the text, from where they rise to where they set. They rise
 * out of the largest cloud, which would hide them if they started any lower.
 */
function celestialPosition(progress: number) {
  const along = Math.max(0, Math.min(1, progress))
  const horizon = mix(160, 232, along)
  return { x: 256 + along * 72, y: mix(horizon, 136, Math.sin(along * Math.PI)) }
}

/** Lunar brightness, from 0 to 1. */
const illumination = (phase: number) => (1 - Math.cos(phase * 2 * Math.PI)) / 2

// Rain and snow already leave more of the sky dark behind the text.
const calmness: Partial<Record<WeatherSceneKind, number>> = {
  rain: 0.78,
  storm: 0.78,
  snow: 0.88,
  fog: 0.86,
}

const isFair = (kind: WeatherSceneKind) => kind === "clear" || kind === "partly-cloudy"

/** The sky for a kind of weather, or null while there is none to show. */
export function skyOf(weather: SceneWeather): Sky | null {
  const kind = weatherSceneKind(weather.code)
  if (kind === "unknown") return null
  const { day, twilight } = weather
  const fair = isFair(kind)
  const open = mixed(day ? fairSkies.day : fairSkies.night, fairSkies.sunset, twilight)
  const covered = coverOf(kind, weather)

  // Without a phase, show a crescent rather than invent a full moon.
  const phase = weather.phase ?? 0.2
  const power = 0.35 + 0.65 * illumination(phase)
  const sun = celestialPosition(weather.sun ?? 0.55)
  const moon = celestialPosition(weather.moon ?? 0.5)
  const sunShown = fair && day
  const moonShown = fair && !day && weather.moon !== null
  // Without a sun or moon, the clouds are lit from above.
  const source = sunShown ? sun : moonShown ? moon : { x: 270, y: -136 }

  return {
    kind,
    page: fair ? open.page : covered.page,
    section: fair ? open.section : covered.section,
    covered: fair ? 0 : 1,
    sheet: covered.sheet,
    calm: calmness[kind] ?? 0.92,
    glow: {
      ...source,
      color: open.glow,
      strength: sunShown ? open.glowStrength : moonShown ? open.glowStrength * power : 0,
    },
    light: { ...source, up: open.up, lit: open.lit, body: open.body, base: open.base },
    sun: {
      ...sun,
      scale: 1,
      grown: 1,
      shown: sunShown ? 1 : 0,
      color: open.sun,
      rings: open.rings,
    },
    moon: {
      ...moon,
      scale: 1,
      grown: 1,
      shown: moonShown ? 1 : 0,
      phase,
      south: weather.south,
      power,
    },
    stars: fair && !day ? 1 - twilight * 0.7 : 0,
    clouds: fair
      ? fairClouds(fairRows(kind, (weather.cloudCover ?? (kind === "clear" ? 0 : 50)) / 100))
      : hasRain(kind)
        ? coveredClouds(rainPlaces, covered, 0.74)
        : coveredClouds(overcastPlaces, covered, 0.68),
    fall: hasRain(kind) ? fallOf(kind, weather) : null,
    mist: { strength: kind === "fog" ? 1 : 0, ...mistColors(day, twilight) },
  }
}

/** Whether something falls out of the clouds. */
const hasRain = (kind: WeatherSceneKind): kind is "rain" | "snow" | "storm" =>
  kind === "rain" || kind === "snow" || kind === "storm"

function coverOf(kind: WeatherSceneKind, { day, twilight, chance }: SceneWeather) {
  const byDay =
    hasRain(kind) || kind === "fog"
      ? covers[kind]
      : mixed(covers.dry, covers.heavy, (chance ?? 10) / 100)
  return mixed(day ? byDay : atNight(byDay), atSunset(byDay), twilight)
}

function coveredClouds(places: Place[], colors: Cover, melt: number): Cloud[] {
  return cloudShapes.map((_shape, index) => {
    const [x, y, scale, depth] = places[index] ?? overcastPlaces[index]
    return {
      x,
      y,
      scale,
      speed: 1.5 + depth * 2.7,
      start: -190,
      length: 780,
      depth,
      shown: index < places.length ? 1 : 0,
      fair: 0,
      top: mixed(colors.farTop, colors.nearTop, depth),
      low: mixed(colors.farLow, colors.nearLow, depth),
      melt,
    }
  })
}

function fairClouds(rows: Row[]): Cloud[] {
  const clouds = coveredClouds([], covers.dry, 0.68)
  for (const { speed, start, length, depth, clouds: places } of rows)
    for (const { cloud, x, y, scale } of places)
      clouds[cloud] = {
        ...clouds[cloud],
        x,
        y,
        scale,
        speed,
        start,
        length,
        depth,
        shown: 1,
        fair: 1,
      }
  return clouds
}

/** Where a cloud has drifted to after some seconds. */
export function cloudX({ x, speed, start, length }: Cloud, seconds: number) {
  const along = (x - start + seconds * speed) % length
  return start + (along < 0 ? along + length : along)
}

/** How often a sky has to be drawn, or null if nothing in it moves. */
export function skyInterval(sky: Sky | null, hidden: boolean, changing: boolean) {
  if (changing) return 33_333
  if (hidden || !sky) return null
  // The rings and stars of a clear sky move slowly.
  return sky.clouds.some((cloud) => cloud.shown > 0) ? 33_333 : 100_000
}

const white = rgb("#e5e8fd")
const blue = rgb("#d3dcfd")
const warm = rgb("#f4e4da")

type Star = {
  x: number
  y: number
  radius: number
  opacity: number
  color: Rgb
  /** Bright stars twinkle: the seconds that it takes, and where in it they start. */
  twinkle?: { period: number; offset: number }
}
const bright = (x: number, y: number, color: Rgb, period: number, offset: number): Star => ({
  x,
  y,
  radius: 1.5,
  opacity: 1,
  color,
  twinkle: { period, offset },
})
const medium = (x: number, y: number, color: Rgb): Star => ({
  x,
  y,
  radius: 1,
  opacity: 0.72,
  color,
})
const faint = (x: number, y: number, color: Rgb): Star => ({
  x,
  y,
  radius: 0.62,
  opacity: 0.45,
  color,
})

/** The stars are always at the same places, beside the text and clear of the buttons above. */
export const stars: Star[] = [
  bright(212, 190, warm, 4.5, 6.1),
  bright(262, 233, white, 5.8, 1.3),
  bright(383, 194, white, 7.6, 4.8),
  bright(376, 215, blue, 8.1, 5.4),
  bright(238, 48, white, 7.5, 6.6),
  medium(336, 226, blue),
  medium(204, 36, blue),
  medium(195, 106, white),
  medium(194, 70, blue),
  medium(313, 38, white),
  medium(373, 242, blue),
  medium(302, 280, white),
  medium(214, 219, blue),
  faint(375, 85, white),
  faint(218, 268, white),
  faint(284, 239, white),
  faint(183, 211, white),
  faint(388, 145, blue),
  faint(199, 191, white),
  faint(383, 115, blue),
  faint(189, 41, warm),
  faint(231, 276, white),
]
