import { mix } from "./easing"
import { rgb, type Cloud, type Rgb, type Sky } from "./sky"

/** The size of the picture in the weather row. */
export const rowWidth = 74
export const rowHeight = 60

/**
 * The picture in the weather row: the sun or moon and two clouds of the page's sky, with what falls
 * from them. It stands on the panel, so it has no sky behind it.
 */
export type RowSky = {
  sky: Sky
  /** Drawn around the moon, or alone on a clear night without one. */
  stars: { x: number; y: number; radius: number }[]
  /** Where drops or flakes are. They are between the two clouds. */
  falling: { x: number; y: number }[]
  shape: "drizzle" | "rain" | "snow"
  bolt: boolean
  mist: boolean
}

export type Spot = { x: number; y: number; scale: number }

// These two clouds of the page are also in the row.
const large = 11
const small = 12

const wetPlaces: Record<number, Spot> = {
  [large]: { x: 49, y: 15, scale: 0.25 },
  [small]: { x: 31, y: 26, scale: 0.39 },
}
const dryPlaces: Record<number, Spot> = {
  [large]: { x: 52, y: 20, scale: 0.29 },
  [small]: { x: 34, y: 36, scale: 0.45 },
}
const fairPlaces: Record<number, Spot> = {
  [large]: { x: 35, y: 41, scale: 0.4 },
  [small]: { x: 50, y: 15, scale: 0.186 },
}
/** The sun or moon next to clouds, and alone. The scales are for the sun, which is larger. */
const besideClouds: Spot = { x: 29, y: 21, scale: 0.587 }
const alone: Spot = { x: 36, y: 26, scale: 0.65 }
const moonSize = 30 / 26

// The clouds of a covered sky are paler here than on the page, which stand out from the panel.
type Tones = { top: Rgb; low: Rgb }
const tones = (back: [string, string], front: [string, string]): { back: Tones; front: Tones } => ({
  back: { top: rgb(back[0]), low: rgb(back[1]) },
  front: { top: rgb(front[0]), low: rgb(front[1]) },
})
const pale = tones(["#8a9ab2", "#6b7d97"], ["#c3cfdf", "#8294ad"])
const violet = tones(["#727fa3", "#525f86"], ["#a3aecb", "#66749b"])
const grey = tones(["#8d98a4", "#727e8b"], ["#bcc6cf", "#8a96a3"])

const starsAround = [
  { x: 4, y: 4, radius: 1.2 },
  { x: 62, y: 0, radius: 1.1 },
  { x: 66, y: 36, radius: 1 },
  { x: 7, y: 44, radius: 1 },
]
const starsAlone = [
  { x: 14, y: 14, radius: 1.9 },
  { x: 38, y: 6, radius: 1.3 },
  { x: 56, y: 22, radius: 2.1 },
  { x: 28, y: 33, radius: 1.5 },
  { x: 68, y: 5, radius: 1.2 },
  { x: 5, y: 39, radius: 1.2 },
  { x: 48, y: 46, radius: 1.4 },
  { x: 71, y: 42, radius: 1.1 },
]
const starsBesideClouds = [
  { x: 18, y: 13, radius: 1.8 },
  { x: 32, y: 5, radius: 1.2 },
  { x: 7, y: 27, radius: 1.2 },
]
const fallingPlaces = [
  { x: 16, y: 39 },
  { x: 26, y: 43 },
  { x: 36, y: 39 },
  { x: 46, y: 43 },
  { x: 22, y: 51 },
  { x: 42, y: 51 },
]

/**
 * Where a part of the picture is while the row turns into the page. It first goes up while the
 * temperature goes down, and only then do they pass each other. `tall` is how far it reaches above
 * its middle at a scale of 1, which keeps it below the top of the panel.
 */
export function carried(from: Spot, to: Spot, growth: number, tall: number): Spot {
  const scale = mix(from.scale, to.scale, growth)
  const lifted = Math.max(0, Math.sin(Math.PI * growth)) ** 0.65 * 30
  const highest = Math.min(tall * scale + 4, to.y)
  const y = Math.max(mix(from.y, to.y, growth ** 4.5) - lifted, highest)
  return { x: mix(from.x, to.x, growth ** 1.05), y, scale }
}

function starsFor(cloudless: boolean, moon: boolean) {
  if (moon) return cloudless ? starsAround : []
  return cloudless ? starsAlone : starsBesideClouds
}

/** The picture for a sky of the page. */
export function rowSky(sky: Sky): RowSky {
  const { kind, sun, moon, clouds } = sky
  const cloudless = kind === "clear"
  const fair = cloudless || kind === "partly-cloudy"
  const spot = cloudless ? alone : besideClouds
  const places = fair ? fairPlaces : kind === "overcast" || kind === "fog" ? dryPlaces : wetPlaces
  const colors = kind === "storm" ? violet : kind === "fog" ? grey : pale
  // On a fair day the large cloud is in front, and in the rain the small one.
  const front = fair ? large : small
  const night = !sun.shown && !moon.shown
  return {
    sky: {
      ...sky,
      sun: { ...sun, ...spot, grown: 0 },
      moon: { ...moon, ...spot, scale: spot.scale * moonSize, grown: 0 },
      light: { ...sky.light, ...(night ? {} : { x: spot.x, y: spot.y }) },
      clouds: clouds.map((cloud, index): Cloud => {
        const place = places[index]
        if (!place || cloudless) return { ...cloud, shown: 0 }
        const { top, low } = index === front ? colors.front : colors.back
        return { ...cloud, ...place, top, low, melt: 1, shown: 1, depth: index === front ? 1 : 0.5 }
      }),
    },
    stars: sky.stars > 0 ? starsFor(cloudless, moon.shown > 0) : [],
    falling: sky.fall ? fallingPlaces : [],
    shape: sky.fall?.shape === "flakes" ? "snow" : sky.fall?.shape === "drops" ? "drizzle" : "rain",
    bolt: kind === "storm",
    mist: kind === "fog",
  }
}
