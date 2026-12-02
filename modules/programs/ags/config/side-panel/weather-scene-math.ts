import type { WeatherSceneKind } from "../services/weather-state"

export type Point2D = { x: number; y: number }

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value))

/**
 * Places the sun and moon along the upper-right sky arc, clear of the left-aligned hero text and
 * header. When both are visible by day and their arcs nearly coincide, the moon steps aside so
 * the two discs never collide.
 */
export function celestialPositions(
  width: number,
  sunProgress: number | null,
  moonProgress: number | null,
): { sun: Point2D | null; moon: Point2D | null } {
  const along = (progress: number): Point2D => {
    const p = clamp(progress)
    return {
      x: width * (0.64 + 0.18 * p),
      y: 232 - Math.sin(p * Math.PI) * 96,
    }
  }
  const sun = sunProgress === null ? null : along(sunProgress)
  let moon = moonProgress === null ? null : along(moonProgress)
  if (sun && moon && Math.hypot(moon.x - sun.x, moon.y - sun.y) < 78) {
    const minX = width * 0.56
    const maxX = Math.max(minX, width - 36)
    const minY = 108
    const maxY = 248
    const candidates: Point2D[] = [
      { x: clamp(sun.x + 66, minX, maxX), y: clamp(sun.y + 62, minY, maxY) },
      { x: clamp(sun.x - 66, minX, maxX), y: clamp(sun.y + 62, minY, maxY) },
      { x: clamp(sun.x + 66, minX, maxX), y: clamp(sun.y - 62, minY, maxY) },
      { x: clamp(sun.x - 66, minX, maxX), y: clamp(sun.y - 62, minY, maxY) },
    ]
    moon = candidates.reduce((best, candidate) =>
      Math.hypot(candidate.x - sun.x, candidate.y - sun.y) >
      Math.hypot(best.x - sun.x, best.y - sun.y)
        ? candidate
        : best,
    )
  }
  return { sun, moon }
}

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

/** Number of sculpted cloud silhouettes to layer for a condition and sky coverage fraction (0..1). */
export function cloudLayerCount(kind: WeatherSceneKind, cover: number) {
  if (kind === "unknown" || kind === "fog") return 0
  if (kind === "clear") return cover > 0.12 ? Math.max(2, Math.round(cover * 6)) : 0
  if (kind === "partly-cloudy") return Math.max(4, Math.min(6, Math.round(3 + cover * 4)))
  if (kind === "snow") return 6
  return 7
}

/** Lunar brightness factor (0..1), defaulting to a quiet crescent when the phase is unknown. */
export function lunarIllumination(phase: number | null) {
  return (1 - Math.cos((phase ?? 0.2) * 2 * Math.PI)) / 2
}

/**
 * Frame interval in microseconds for the scene tick callback: full 30 fps during transitions or
 * actively moving weather, gentler 10 fps for clear-sky breathing/star twinkle, and `null` when
 * nothing needs updating.
 */
export function sceneFrameIntervalUs(
  kind: WeatherSceneKind,
  cover: number,
  hidden: boolean,
  transitioning: boolean,
) {
  if (transitioning) return 33_333
  if (hidden || kind === "unknown") return null
  if (kind === "clear" && cloudLayerCount(kind, cover) === 0) return 100_000
  return 33_333
}
