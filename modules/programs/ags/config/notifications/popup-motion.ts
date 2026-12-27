import { between, easeOut } from "../side-panel/easing"
import { arrivingMs, popupFrame } from "../widgets/popup-motion"

/** How long a popup takes to change into the next one. */
export const changingMs = 180

// Vesktop replaces a notification by closing it and sending the next one up to 85ms later, which
// takes over the place of the old one. The gap waits for that, so that the popups below stay put.
const gapDelayMs = 120

/** How long a popup takes to leave, with the gap that it leaves behind. */
export const leavingMs = gapDelayMs + 200

/** How a popup looks at one moment while it arrives or leaves. */
export type SlotFrame = {
  scale: number
  opacity: number
  /** How much of its place in the stack the popup takes, from 0 to 1. */
  room: number
}

/**
 * A popup arrives and leaves like the ones from the bar. `left` is 0 as long as it isn't leaving.
 * `pushing` is whether others move down for it, and `closing` whether others move up after it.
 */
export function slotFrame(
  arrived: number,
  left: number,
  { pushing, closing }: { pushing: boolean; closing: boolean },
): SlotFrame {
  const { scale, opacity } = popupFrame(arrived, left)
  const opened = pushing ? easeOut(between(arrived, 0, arrivingMs)) : 1
  const closed = closing ? easeOut(between(left, gapDelayMs, leavingMs)) : 0
  return { scale, opacity, room: opened * (1 - closed) }
}
