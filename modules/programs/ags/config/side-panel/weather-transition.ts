import { between, easeOut, glide } from "./easing"

/** How much of each part of the sky has arrived, from 0 to 1. */
export type SkyEntrance = {
  /** The sun or moon fading in, and rising to its place. */
  glow: number
  rise: number
  /** The clouds drifting in from the sides. */
  clouds: number
  /** Stars, rain, snow and fog. */
  rest: number
}

/** How the change between the controls and the weather page looks at one moment, from 0 to 1. */
export type WeatherFrame = {
  /** The panel's height, from the controls to the weather page; the temperature moves along. */
  growth: number
  sky: number
  /** How far the colour has run along the weather row. */
  spread: number
  /** Everything below the weather row. */
  controls: number
  rowIcon: number
  rowText: number
  header: number
  details: number
  /** The first, the second and all later cards. */
  cards: [number, number, number]
  /** How far below its place a card starts, in pixels. */
  cardDrop: number
  entrance: SkyEntrance
}

export const openingMs = 380
export const closingMs = 220

/** Colour runs along the weather row, which then grows into the sky while the page fills in. */
export function openingFrame(ms: number): WeatherFrame {
  const card = (index: number) => easeOut(between(ms, 120 + index * 25, 280 + index * 25))
  return {
    growth: glide(between(ms, 30, 330)),
    sky: between(ms, 0, 60),
    spread: glide(between(ms, 0, 150)),
    controls: 1 - between(ms, 0, 110),
    rowIcon: 1 - between(ms, 145, 235),
    rowText: 1 - between(ms, 30, 140),
    header: between(ms, 220, 330),
    details: between(ms, 130, 250),
    cards: [card(0), card(1), card(2)],
    cardDrop: 16,
    entrance: {
      glow: between(ms, 120, 260),
      rise: easeOut(between(ms, 120, 360)),
      clouds: easeOut(between(ms, 80, 370)),
      rest: between(ms, 140, 300),
    },
  }
}

/** The page clears first. The row is back on the sky before the sky folds up behind it. */
export function closingFrame(ms: number): WeatherFrame {
  const page = 1 - between(ms, 0, 85)
  const text = 1 - between(ms, 0, 60)
  const light = 1 - between(ms, 0, 110)
  return {
    growth: 1 - glide(between(ms, 0, closingMs)),
    sky: 1 - between(ms, closingMs - 80, closingMs),
    spread: 1,
    controls: between(ms, 65, 200),
    rowIcon: between(ms, 60, 140),
    rowText: between(ms, 120, 210),
    header: text,
    details: text,
    cards: [page, page, page],
    cardDrop: 0,
    // The clouds part, so that they don't pass over the controls that are fading in.
    entrance: { glow: light, rise: 1, clouds: 1 - between(ms, 0, 130), rest: light },
  }
}
