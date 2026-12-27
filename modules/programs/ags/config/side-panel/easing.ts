const clamp = (value: number) => Math.max(0, Math.min(1, value))

export const mix = (from: number, to: number, amount: number) => from + (to - from) * amount

/** How far `ms` is between two moments, from 0 to 1. */
export const between = (ms: number, start: number, end: number) =>
  clamp((ms - start) / (end - start))

/** Starts at full speed and slows down towards the end. */
export const easeOut = (progress: number) => 1 - (1 - clamp(progress)) ** 3

/** Starts and stops softly. */
export function easeInOut(progress: number) {
  const value = clamp(progress)
  return value * value * (3 - 2 * value)
}

/** CSS cubic-bezier(0.35, 0, 0.1, 1): a soft start and a long, gentle stop. */
export function glide(progress: number) {
  const curve = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
  const goal = clamp(progress)
  let low = 0
  let high = 1
  for (let step = 0; step < 20; step++) {
    const middle = (low + high) / 2
    if (curve(middle, 0.35, 0.1) < goal) low = middle
    else high = middle
  }
  // Exact at both ends, so that the last frame matches what stays on screen.
  return goal === 0 || goal === 1 ? goal : curve((low + high) / 2, 0, 1)
}
