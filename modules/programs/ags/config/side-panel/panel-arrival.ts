import { between, easeOut } from "./easing"
import type { PanelPage } from "./PanelPages"
import type { SkyEntrance } from "./weather-transition"

/** How long it takes until each page has arrived, which is longer than the panel itself takes. */
export const arrivingMs: Record<PanelPage, number> = { controls: 310, weather: 420 }

const firstPartMs = 20
const partMs = 190
const partStep = 20
const lastPart = 5

/** How much of the page in the panel has arrived while the panel opens, from 0 to 1. */
export type PageFrame = {
  /** The rows of the controls or the cards of the weather page, from top to bottom. */
  part: (index: number) => number
  /** The texts on the sky, and the sky itself. Only for the weather page. */
  header: number
  entrance: SkyEntrance
}

/** The rows or cards rise one after another, while the sun and the clouds move into their places. */
export function pageFrame(arrived: number): PageFrame {
  return {
    part(index) {
      const from = firstPartMs + Math.min(index, lastPart) * partStep
      return easeOut(between(arrived, from, from + partMs))
    },
    header: between(arrived, 20, 170),
    entrance: {
      rise: easeOut(between(arrived, 20, 420)),
      clouds: easeOut(between(arrived, 0, 420)),
      rest: between(arrived, 20, 300),
      row: null,
    },
  }
}
