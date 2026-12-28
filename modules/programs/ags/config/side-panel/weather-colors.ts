import { Gdk } from "ags/gtk4"

/** For the weather popup of the bar, whose card is dark. */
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
 * The same colours for the side panel's weather page, light enough for its palest sections
 * (#48586e). They reach a contrast of 4.5 there, because small text uses them too.
 */
export const pageColors: Record<keyof typeof weatherColors, string> = {
  temperature: "#f5c68f",
  rain: "#abd3f6",
  snow: "#cbeafa",
  wind: "#a2d9d1",
  sun: "#f8cd78",
  moon: "#e7e1f8",
  cloud: "#c5cfe2",
  cold: "#b4d0ff",
  feels: "#f8c2b2",
  humidity: "#9fd7eb",
  pressure: "#d5c8f5",
  visibility: "#c5cfe2",
}
/** For shapes and large text, which need a contrast of only 3. */
export const pageUvColors = ["#83cb91", "#e8c65d", "#f5a258", "#f39698", "#c69ff0"] as const
export const pageAirQualityColors = [
  "#79d4cb",
  "#91cd90",
  "#e8c65d",
  "#f2997b",
  "#f195a9",
  "#c69ff0",
] as const

/**
 * Colours of a weather icon in the side panel, from `weatherCondition`. Two-tone icons draw their
 * cloud in `color` and the sun, moon, drops, flakes or lightning in `accent`; other icons use
 * `color` alone.
 */
export function iconColors(icon: string): { color: string; accent: string } {
  const single = (value: string) => ({ color: value, accent: value })
  switch (icon) {
    case "weather-clear-symbolic":
      return single(pageColors.sun)
    case "weather-clear-night-symbolic":
      return single(pageColors.moon)
    case "weather-showers-scattered-symbolic":
      return single(pageColors.rain)
    case "weather-few-clouds-two-tone-symbolic":
      return { color: pageColors.cloud, accent: pageColors.sun }
    case "weather-few-clouds-night-two-tone-symbolic":
      return { color: pageColors.cloud, accent: pageColors.moon }
    case "weather-showers-two-tone-symbolic":
      return { color: pageColors.cloud, accent: pageColors.rain }
    case "weather-snow-two-tone-symbolic":
      return { color: pageColors.cloud, accent: pageColors.snow }
    case "weather-storm-two-tone-symbolic":
      return { color: pageColors.cloud, accent: pageColors.sun }
    default:
      return single(pageColors.cloud)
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
