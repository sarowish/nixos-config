import { between, easeInOut, easeOut, mix } from "./easing"
import type { PanelPage } from "./PanelPages"
import type { SkyEntrance } from "./weather-transition"

/** How long the panel takes to open with each page. */
export const arrivingMs: Record<PanelPage, number> = { controls: 315, weather: 490 }
export const leavingMs = 210

// The weather page starts this wide, so that the panel is never a thin sliver while it opens.
const firstWidth = 180
// It closes to less than that, so that hardly anything is left to fade.
const lastWidth = 14
// How far to the right of their place the contents of the weather page start and end.
const drift = 30
const lastPart = 5

/** How the panel looks at one moment while it opens or closes. */
export type PanelFrame = {
  /** Whether the panel is fully open and still. */
  settled: boolean
  /** How much of the panel's width there is, from the right edge. */
  width: number
  /** The size of the panel with everything in it. The bottom right corner stays where it is. */
  scale: { x: number; y: number }
  /** How far the panel is below its place. */
  drop: number
  opacity: number
  /** How much of the way the panel has come, from 0 to 1, for things that move along with it. */
  reach: number
  /** How far the contents are to the right of their place. */
  shift: number
  /** How much of the contents is left while the panel closes, from 1 to 0. */
  contents: number
  /** The rows of the controls or the cards of the weather page, from top to bottom. */
  part: (index: number) => number
  /** The texts on the sky, and the sky itself. Only for the weather page. */
  header: number
  entrance: SkyEntrance
}

/**
 * With the controls, the panel grows into place while the rows rise one after another. With the
 * weather page, it widens from the right while the cards come in from there.
 *
 * Closing continues from whatever has arrived until then: `left` is 0 as long as the panel isn't
 * closing.
 */
export function panelFrame(
  page: PanelPage,
  arrived: number,
  left: number,
  fullWidth: number,
): PanelFrame {
  const closed = easeInOut(between(left, 0, leavingMs))
  const parts = (start: number, step: number, length: number) => (index: number) => {
    const from = start + Math.min(index, lastPart) * step
    return easeOut(between(arrived, from, from + length))
  }
  const shared = {
    settled: arrived >= arrivingMs[page] && left <= 0,
    contents: 1 - between(left, 0, 125),
    header: between(arrived, 63, 210),
    entrance: {
      glow: between(arrived, 31, 233),
      rise: easeOut(between(arrived, 31, 436)),
      clouds: easeOut(between(arrived, 0, 467)),
      rest: between(arrived, 47, 311),
    },
  }
  if (page === "controls") {
    const opened = easeOut(between(arrived, 0, 308))
    const shrunk = mix(1, 0.95, closed)
    return {
      ...shared,
      width: fullWidth,
      scale: { x: mix(0.92, 1, opened) * shrunk, y: mix(0.88, 1, opened) * shrunk },
      drop: (1 - opened) * 8,
      opacity: between(arrived, 0, 98) * (1 - between(left, 42, leavingMs)),
      reach: opened * (1 - closed),
      shift: 0,
      part: parts(35, 28, 140),
    }
  }
  const opened = easeOut(between(arrived, 0, 336))
  return {
    ...shared,
    width: Math.round(mix(mix(firstWidth, fullWidth, opened), lastWidth, closed)),
    scale: { x: 1, y: 1 },
    drop: 0,
    opacity: between(arrived, 0, 98) * (1 - between(left, 156, leavingMs)),
    reach: opened * (1 - closed),
    shift: (1 - opened + closed) * drift,
    part: parts(90, 39, 175),
  }
}
