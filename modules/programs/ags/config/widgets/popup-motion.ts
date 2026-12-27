import { between, easeOut, mix } from "../side-panel/easing"

/** How long a popup takes to open and to close. */
export const arrivingMs = 240
export const leavingMs = 150

/** How a popup looks at one moment while it opens or closes. */
export type PopupFrame = {
  scale: number
  /** How far the popup is below its place. */
  drop: number
  opacity: number
  /** How much of the way the popup has come, from 0 to 1, for things that move along with it. */
  reach: number
}

/**
 * A popup grows into its place and shrinks a little while it fades out. Closing continues from
 * whatever has arrived until then: `left` is 0 as long as the popup isn't closing.
 */
export function popupFrame(arrived: number, left: number): PopupFrame {
  const opened = easeOut(between(arrived, 0, arrivingMs))
  const closed = easeOut(between(left, 0, leavingMs))
  return {
    scale: mix(0.92, 1, opened) * mix(1, 0.95, closed),
    drop: (1 - opened) * 8,
    opacity: between(arrived, 0, 90) * (1 - between(left, 0, leavingMs)),
    reach: opened * (1 - closed),
  }
}
