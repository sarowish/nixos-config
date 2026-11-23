import { Gdk } from "ags/gtk4"

export const weatherColors = {
  temperature: "#f3bc7b",
  rain: "#82bdf2",
  snow: "#cbeafa",
  wind: "#a2d9d1",
  sun: "#f8cd78",
  moon: "#e7e1f8",
  cloud: "#b7c3db",
  cold: "#a8c8ff",
  feels: "#f5a48c",
  humidity: "#8fd0e8",
  pressure: "#c8b6f2",
  visibility: "#b7c3db",
} as const

/** Indexed by `uvLevel(...).level`: low, moderate, high, very high, extreme. */
export const uvColors = ["#83cb91", "#e8c65d", "#f5a258", "#f07779", "#c39aef"] as const
/** Indexed by `airQualityLevel(...).level`: good through extremely poor. */
export const airQualityColors = [
  "#79d4cb",
  "#91cd90",
  "#e8c65d",
  "#f19171",
  "#ed7791",
  "#c39aef",
] as const

/**
 * Colours of a weather icon from `weatherCondition`. Two-tone icons draw their cloud in `color`
 * and the sun, moon, drops, flakes or lightning in `accent`; other icons use `color` alone.
 */
export function iconColors(icon: string): { color: string; accent: string } {
  const single = (value: string) => ({ color: value, accent: value })
  switch (icon) {
    case "weather-clear-symbolic":
      return single(weatherColors.sun)
    case "weather-clear-night-symbolic":
      return single(weatherColors.moon)
    case "weather-showers-scattered-symbolic":
      return single(weatherColors.rain)
    case "weather-few-clouds-two-tone-symbolic":
      return { color: weatherColors.cloud, accent: weatherColors.sun }
    case "weather-few-clouds-night-two-tone-symbolic":
      return { color: weatherColors.cloud, accent: weatherColors.moon }
    case "weather-showers-two-tone-symbolic":
      return { color: weatherColors.cloud, accent: weatherColors.rain }
    case "weather-snow-two-tone-symbolic":
      return { color: weatherColors.cloud, accent: weatherColors.snow }
    case "weather-storm-two-tone-symbolic":
      return { color: weatherColors.cloud, accent: weatherColors.sun }
    default:
      return single(weatherColors.cloud)
  }
}

const colors = new Map<string, Gdk.RGBA>()
export function color(hex: string) {
  let value = colors.get(hex)
  if (!value) {
    value = new Gdk.RGBA()
    value.parse(hex)
    colors.set(hex, value)
  }
  return value
}

export function blend(a: Gdk.RGBA, b: Gdk.RGBA, amount: number) {
  return new Gdk.RGBA({
    red: a.red + (b.red - a.red) * amount,
    green: a.green + (b.green - a.green) * amount,
    blue: a.blue + (b.blue - a.blue) * amount,
    alpha: a.alpha + (b.alpha - a.alpha) * amount,
  })
}

export function withAlpha(value: Gdk.RGBA, alpha: number) {
  return new Gdk.RGBA({ red: value.red, green: value.green, blue: value.blue, alpha })
}
