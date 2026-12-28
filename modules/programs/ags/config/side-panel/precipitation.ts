import { between, mix } from "./easing"
import type { Cloud, SceneWeather } from "./sky"

/** What falls out of the clouds, and how much of it. */
export type Fall = {
  /** Drizzle is drawn as short drops, and all other rain as long, faint lines. */
  shape: "drops" | "lines" | "flakes"
  /** How many there are under a cloud with a scale of 1. */
  per: number
  size: number
  speed: number
  /** How far they move to the right for each pixel down. */
  tilt: number
}

type Amount = Pick<Fall, "per" | "size" | "speed">
/** Amounts by millimetres of water in an hour, from little to much. */
type Amounts = [number, Amount][]
const rainAmounts: Amounts = [
  [0.5, { per: 6.4, size: 0.85, speed: 0.9 }],
  [2.5, { per: 11, size: 1, speed: 1 }],
  [8, { per: 22, size: 1.2, speed: 1.2 }],
]
const snowAmounts: Amounts = [
  [0.3, { per: 7, size: 1, speed: 1 }],
  [1, { per: 16, size: 1, speed: 1 }],
  [2.5, { per: 32, size: 1, speed: 1 }],
]
const drizzle: Amount = { per: 4, size: 0.65, speed: 0.75 }
const drizzleCodes = [51, 53, 55, 56, 57]

// The least that each weather code stands for, as an index into the amounts. Light is 0.
const strengths: Record<number, number> = { 63: 1, 81: 1, 65: 2, 67: 2, 82: 2, 73: 1, 75: 2, 86: 2 }

function amountOf(amounts: Amounts, water: number): Amount {
  const next = amounts.findIndex(([most]) => water <= most)
  if (next === 0) return amounts[0][1]
  if (next === -1) return amounts.at(-1)![1]
  const [[from, less], [to, more]] = [amounts[next - 1], amounts[next]]
  const part = between(water, from, to)
  return {
    per: mix(less.per, more.per, part),
    size: mix(less.size, more.size, part),
    speed: mix(less.speed, more.speed, part),
  }
}

/** Rain or snow for a sky that has some. */
export function fallOf(kind: "rain" | "snow" | "storm", weather: SceneWeather): Fall {
  const { code, intensity, wind } = weather
  const windy = between(wind ?? 0, 15, 60)
  const amounts = kind === "snow" ? snowAmounts : rainAmounts
  // The code of a day stands for the whole of it, even if the hour that is shown is dry.
  const least = kind === "storm" ? 2 : (strengths[code ?? 0] ?? 0)
  const amount = amountOf(amounts, Math.max(intensity ?? 0, amounts[least][0]))
  if (kind === "snow") return { shape: "flakes", ...amount, tilt: mix(0.25, 0.7, windy) }
  if (drizzleCodes.includes(code ?? 0))
    return { shape: "drops", ...drizzle, tilt: mix(0.19, 0.42, windy) }
  return { shape: "lines", ...amount, tilt: mix(kind === "storm" ? 0.3 : 0.19, 0.42, windy) }
}

/** Always the same number from 0 to 1 for the same `seed`. */
export function random(seed: number) {
  const value = Math.sin(seed * 127.1) * 43758.5453
  return value - Math.floor(value)
}

/** Drops or flakes that fall together, over and over again. */
export type Strip = {
  /** They start again after this many pixels. */
  length: number
  /** In pixels per second, downwards. */
  speed: number
  /** `x` is where one crosses the top of the strip, from the middle of the cloud. */
  items: { x: number; y: number; size: number }[]
}

// Parts of the drops of a cloud have a speed of their own, so that they don't look like one piece.
const paces = { drops: [0.95, 1.05], lines: [0.95, 1.05], flakes: [0.85, 1, 1.15] }

/**
 * What falls out of a cloud until it is `way` pixels further down. It is spread evenly over the width
 * of the cloud and over the way, with some chance, so that it neither bunches up nor forms a pattern.
 */
export function stripsOf(fall: Fall, { scale, depth }: Cloud, index: number, way: number): Strip[] {
  const { shape } = fall
  // They fall a little further, so that even the longest drop doesn't end in plain sight.
  const length = way + 72
  const count = Math.round((fall.per * scale * length) / way)
  const pace = { drops: 150 + depth * 170, lines: 210 + depth * 210, flakes: 20 + depth * 20 }
  const items = Array.from({ length: count }, (_, item) => {
    const seed = index * 100 + item
    const across = ((item + 0.1 + random(seed) * 0.8) / count) * 2 - 1
    const down = (item * 0.618 + index * 0.37 + random(seed + 0.5) * 0.3) % 1
    return {
      x: across * 66 * scale,
      y: down * length,
      size: shape === "flakes" ? 1 + depth * 1.1 + random(seed + 0.25) * 0.7 : fall.size,
    }
  })
  return paces[shape].map((own, part, all) => ({
    length,
    speed: pace[shape] * fall.speed * own,
    items: items.filter((_item, item) => item % all.length === part),
  }))
}
