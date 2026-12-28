import { between, easeOut, mix } from "../side-panel/easing"

/** How long a popup takes to open and to close. */
export const arrivingMs = 240
export const leavingMs = 150

/** How a popup grows into its place and shrinks out of it. */
export type Growth = {
  /** The part that keeps its place while the rest grows. */
  origin: "top" | "center" | "bottom" | "bottom right"
  /** The scale that it opens from. */
  from: number
  /** The scale that it closes to. */
  to: number
  /** How far below its place it starts, or above it when negative. */
  drop: number
}

/** For popups that open above the bar, or above a button. */
export const fromBottom: Growth = { origin: "bottom", from: 0.92, to: 0.95, drop: 8 }

/** For popups that open below a button. */
export const belowButton: Growth = { ...fromBottom, origin: "top", drop: -fromBottom.drop }

/**
 * For tall popups with a field at their top, which hardly moves. The smaller scale makes the other
 * end travel about as far as that of a small popup.
 */
export const fromTop: Growth = { origin: "top", from: 0.955, to: 0.972, drop: -6 }

/** For large popups in the middle of the screen, whose edges all travel a little. */
export const fromCenter: Growth = { origin: "center", from: 0.97, to: 0.98, drop: 0 }

/** For the side panel, which grows out of the corner that it sits in, by as much as the tall popups. */
export const fromCorner: Growth = { ...fromTop, origin: "bottom right", drop: 8 }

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
export function popupFrame(arrived: number, left: number, growth = fromBottom): PopupFrame {
  const opened = easeOut(between(arrived, 0, arrivingMs))
  const closed = easeOut(between(left, 0, leavingMs))
  return {
    scale: mix(growth.from, 1, opened) * mix(1, growth.to, closed),
    drop: (1 - opened) * growth.drop,
    opacity: between(arrived, 0, 90) * (1 - between(left, 0, leavingMs)),
    reach: opened * (1 - closed),
  }
}
