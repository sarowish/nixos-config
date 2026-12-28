import { between, easeOut, glide } from "./easing"

/** How much of the sky has arrived, from 0 to 1. */
export type SkyEntrance = {
  /** The sun or moon rising to its place. */
  rise: number
  /** The clouds drifting in from the right. */
  clouds: number
  /** The lighter sky, stars, rain, snow and mist. */
  rest: number
  /** Only while the picture in the weather row turns into the sky, or back. */
  row: {
    /** How far its sun or moon and its clouds are on their way. */
    growth: number
    /** The parts of the picture that the sky draws in another way, such as drops. */
    details: number
  } | null
}

/** How the change between the controls and the weather page looks at one moment, from 0 to 1. */
export type WeatherFrame = {
  /** The panel's height, from the controls to the weather page; the temperature moves along. */
  growth: number
  /** The colour of the page. */
  sky: number
  /** How far the colour has run along the weather row. */
  spread: number
  /** Everything below the weather row. */
  controls: number
  rowText: number
  header: number
  details: number
  /** The first, the second and all later cards. */
  cards: [number, number, number]
  /** How far below its place a card starts, in pixels. */
  cardDrop: number
  entrance: SkyEntrance
}

export const openingMs = 400
export const closingMs = 250

/**
 * Colour runs along the weather row, which then grows into the page while its picture grows into the
 * sky. The rest of the sky and the page fill in around it.
 */
export function openingFrame(ms: number): WeatherFrame {
  const card = (index: number) => easeOut(between(ms, 130 + index * 25, 290 + index * 25))
  const growth = glide(between(ms, 30, 370))
  return {
    growth,
    sky: between(ms, 0, 60),
    spread: glide(between(ms, 0, 150)),
    controls: 1 - between(ms, 0, 110),
    rowText: 1 - between(ms, 20, 110),
    header: between(ms, 220, 330),
    details: between(ms, 170, 290),
    cards: [card(0), card(1), card(2)],
    cardDrop: 16,
    entrance: {
      rise: 1,
      clouds: easeOut(between(ms, 130, 400)),
      rest: between(ms, 150, 330),
      row: { growth, details: 1 - between(ms, 0, 110) },
    },
  }
}

/** The page clears first. The picture is back in the row before the colour fades from it. */
export function closingFrame(ms: number): WeatherFrame {
  const page = 1 - between(ms, 0, 85)
  const text = 1 - between(ms, 0, 60)
  const growth = 1 - glide(between(ms, 0, closingMs))
  return {
    growth,
    sky: 1 - between(ms, 170, closingMs),
    spread: 1,
    controls: between(ms, 85, 230),
    rowText: between(ms, 150, 240),
    header: text,
    details: text,
    cards: [page, page, page],
    cardDrop: 0,
    entrance: {
      rise: 1,
      clouds: page,
      rest: page,
      row: { growth, details: between(ms, 170, closingMs) },
    },
  }
}
