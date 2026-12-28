/**
 * Rain streak rotation in degrees matching the actual velocity vector: falling downward by `fall`
 * while drifting leftward by `sway`.
 */
export function rainTiltDegrees(sway: number, fall: number) {
  if (fall <= 0) return 0
  return (Math.atan2(sway, fall) * 180) / Math.PI
}

/**
 * Double-pulse envelope for in-cloud sheet lightning, cycling every 11 seconds with a varying
 * strike index so flashes shift across the storm deck rather than repeating in one spot.
 */
export function lightningPulse(time: number): { intensity: number; seed: number } {
  const period = 11
  const seed = Math.floor(time / period)
  const age = (((time % period) + period) % period) - 3.6
  if (age < 0 || age > 0.56) return { intensity: 0, seed }
  if (age < 0.16) return { intensity: Math.sin((age / 0.16) * Math.PI), seed }
  if (age < 0.24) return { intensity: 0.34, seed }
  return { intensity: Math.sin(((age - 0.24) / 0.32) * Math.PI) * 0.85, seed }
}
