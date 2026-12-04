export const minimumTemperature = 1000
export const maximumTemperature = 25000
export const neutralTemperature = 6500

const rangeRatio = maximumTemperature / minimumTemperature
const logRange = Math.log(rangeRatio)

export function isTemperature(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minimumTemperature &&
    value <= maximumTemperature
  )
}

export function clampTemperature(kelvin: number) {
  return Math.max(minimumTemperature, Math.min(maximumTemperature, Math.round(kelvin)))
}

export function temperaturePosition(kelvin: number) {
  const clamped = clampTemperature(kelvin)
  return Math.log(clamped / minimumTemperature) / logRange
}

export function positionTemperature(position: number) {
  const clamped = Math.max(0, Math.min(1, position))
  return Math.round(minimumTemperature * rangeRatio ** clamped)
}

export function stepTemperature(kelvin: number, delta: number) {
  return clampTemperature(kelvin + delta)
}

export function parseTemperatureInput(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const kelvin = Number(trimmed)
  return isTemperature(kelvin) ? kelvin : null
}

export type SliderJumpMode = "discrete" | "click" | "scrub" | "noop"

export function createSliderPointer(dragThreshold = 4) {
  let active = false
  let moved = false
  let startX = 0
  let startY = 0
  let lastKelvin: number | null = null

  return {
    press(x: number, y: number) {
      active = true
      moved = false
      startX = x
      startY = y
      lastKelvin = null
    },
    move(x: number, y: number) {
      if (!active) return
      if (Math.hypot(x - startX, y - startY) >= dragThreshold) moved = true
    },
    jump(kelvin: number): SliderJumpMode {
      if (!active) return "discrete"
      if (kelvin === lastKelvin) return "noop"
      lastKelvin = kelvin
      return moved ? "scrub" : "click"
    },
    release() {
      if (!active) return false
      active = false
      moved = false
      lastKelvin = null
      return true
    },
  }
}
