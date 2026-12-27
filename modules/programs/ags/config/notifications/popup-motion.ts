import { between, easeOut } from "../side-panel/easing"

/** How long a popup takes to arrive, to leave, and to change into the next one. */
export const arrivingMs = 180
export const leavingMs = 180
export const changingMs = 180

/** How a popup looks at one moment while it arrives or leaves. */
export type SlotFrame = {
  /** How much of its way in from the right is left, from 1 to 0. */
  away: number
  opacity: number
  /** How much of its place in the stack the popup takes, from 0 to 1. */
  room: number
}

/**
 * `left` is 0 as long as the popup isn't leaving. `pushing` is whether others move down for it.
 */
export function slotFrame(arrived: number, left: number, pushing: boolean): SlotFrame {
  const come = easeOut(between(arrived, 0, arrivingMs))
  return {
    away: 1 - come,
    opacity: 1 - easeOut(between(left, 0, leavingMs)),
    room: pushing ? come : 1,
  }
}
