import type { PixelImage } from "./wallpaper-colors"

/** Lightness, chroma, and hue in radians, in the OKLCH colour space. */
type Lch = { lightness: number; chroma: number; hue: number }

const lightness = 0.68
const maxChroma = 0.17
const binCount = 72
// How far a pixel's hue may be from the strongest one to count towards the colour.
const spread = (25 / 180) * Math.PI

const toLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
const fromLinear = (value: number) =>
  value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055

// Both conversions are from https://bottosson.github.io/posts/oklab/.
function toLch(red: number, green: number, blue: number): Lch {
  const [r, g, b] = [toLinear(red), toLinear(green), toLinear(blue)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const alpha = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const beta = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    chroma: Math.hypot(alpha, beta),
    hue: Math.atan2(beta, alpha),
  }
}

function toRgb({ lightness, chroma, hue }: Lch) {
  const alpha = chroma * Math.cos(hue)
  const beta = chroma * Math.sin(hue)
  const l = (lightness + 0.3963377774 * alpha + 0.2158037573 * beta) ** 3
  const m = (lightness - 0.1055613458 * alpha - 0.0638541728 * beta) ** 3
  const s = (lightness - 0.0894841775 * alpha - 1.291485548 * beta) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

/** The colour as hex, with as much of its chroma as sRGB can show. */
function toHex(color: Lch) {
  let { chroma } = color
  let linear = toRgb(color)
  while (chroma > 0 && linear.some((value) => value < -0.001 || value > 1.001)) {
    chroma = Math.max(0, chroma - 0.004)
    linear = toRgb({ ...color, chroma })
  }
  const channel = (value: number) =>
    Math.round(fromLinear(Math.min(1, Math.max(0, value))) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${linear.map(channel).join("")}`
}

function fromHex(hex: string) {
  const channel = (index: number) => parseInt(hex.slice(index, index + 2), 16) / 255
  return toLch(channel(1), channel(3), channel(5))
}

const greyChroma = 0.03

/** Whether a colour is too close to grey to be recognized as a colour. */
export const isGrey = (hex: string) => fromHex(hex).chroma < greyChroma

/**
 * A colour for text on a dark card, among text that is nearly white. Colours that are too dark to
 * read get lighter, and dull ones get more colourful. Others stay as they are.
 */
export function textColor(hex: string) {
  const color = fromHex(hex)
  const lightness = Math.max(0.72, color.lightness)
  // The hue of a grey is noise, so it can't become more colourful.
  const chroma = color.chroma < greyChroma ? color.chroma : Math.max(0.075, color.chroma)
  if (lightness === color.lightness && chroma === color.chroma) return hex
  return toHex({ lightness, chroma, hue: color.hue })
}

/** The strongest hue, or null for an image without one. */
function strongestHue(colors: Lch[]) {
  const bins = new Array<number>(binCount).fill(0)
  const bin = (index: number) => (index + binCount) % binCount
  // Vivid pixels count for more, so that a colour can win from a duller one on a larger area.
  for (const { chroma, hue } of colors)
    bins[bin(Math.floor((hue / (2 * Math.PI)) * binCount))] += chroma ** 1.5
  // Shades of one colour are spread over neighbouring bins.
  const smooth = bins.map((_, index) => {
    let sum = 0
    for (let offset = -4; offset <= 4; offset++)
      sum += bins[bin(index + offset)] * (5 - Math.abs(offset))
    return sum
  })
  const best = Math.max(...smooth)
  return best > 0 ? ((smooth.indexOf(best) + 0.5) / binCount) * 2 * Math.PI : null
}

const hueDistance = (first: number, second: number) => {
  const distance = Math.abs(first - second) % (2 * Math.PI)
  return Math.min(distance, 2 * Math.PI - distance)
}

/** The mean of a value over colours, in which vivid colours count for more. */
function weightedMean(colors: Lch[], value: (color: Lch) => number) {
  let sum = 0
  let weights = 0
  for (const color of colors) {
    const weight = color.chroma ** 2
    sum += weight * value(color)
    weights += weight
  }
  return sum / weights
}

/** The colours around the strongest hue and their mean hue, or null for an image without one. */
function strongestGroup(colors: Lch[]) {
  const strongest = strongestHue(colors)
  if (strongest === null) return null
  const members = colors.filter(({ hue }) => hueDistance(hue, strongest) <= spread)
  const hue = Math.atan2(
    weightedMean(members, (color) => Math.sin(color.hue)),
    weightedMean(members, (color) => Math.cos(color.hue)),
  )
  return { members, hue }
}

/** The pixels of an image that have a colour, and the number of all that aren't transparent. */
function readColors({ width, height, rowstride, channels, pixels }: PixelImage) {
  const colors: Lch[] = []
  let opaque = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * rowstride + x * channels
      if (channels === 4 && pixels[offset + 3] < 128) continue
      opaque++
      const color = toLch(pixels[offset] / 255, pixels[offset + 1] / 255, pixels[offset + 2] / 255)
      // Hues of nearly black and nearly grey pixels are noise.
      if (color.lightness >= 0.15 && color.chroma >= 0.006) colors.push(color)
    }
  }
  return { colors, opaque }
}

function strongest({ colors, opaque }: ReturnType<typeof readColors>): Lch {
  const group = strongestGroup(colors)
  if (!group) return { lightness, chroma: 0, hue: 0 }
  // A colour on less than 4% of the image fades towards grey.
  const share = Math.min(1, group.members.length / opaque / 0.04)
  const chroma = weightedMean(group.members, (color) => color.chroma) * 1.15 * share
  return { lightness, chroma: Math.min(maxChroma, chroma), hue: group.hue }
}

/**
 * The colour that stands out the most in an image, as hex. All results are equally light, and as
 * vivid as the image itself, so an image in greys gives a grey.
 */
export const strongestColor = (image: PixelImage) => toHex(strongest(readColors(image)))

// Which pixels are dark, and how much of the image they have to fill to count.
const darkLightness = 0.52
const darkChroma = 0.012
const darkShare = 0.06
// How far the hue of the dark parts may be from the strongest colour.
const relatedHue = (60 / 180) * Math.PI
// How much more colourful than the strongest colour the one of the dark parts may be.
const darkBoost = 1.7

export type CoverColors = {
  /** The colour that stands out the most, as hex. */
  color: string
  /** The colour of the dark parts, as hex, for the surface of a card. */
  dark: string
}

/** The CSS that gives a `.vivid` card its colours. */
export const cardCss = ({ color, dark }: CoverColors) =>
  `--tone: ${color}; --surface-tone: ${dark};`

/**
 * The strongest colour of an image, and the one of its dark parts for a dark surface next to it,
 * both as hex. Light and dark parts often differ in hue, like bright leaves in front of a teal
 * forest. The dark parts only count if they look related to the strongest colour and are large
 * enough. Otherwise both colours are the same.
 */
export function coverColors(image: PixelImage): CoverColors {
  const { colors, opaque } = readColors(image)
  const main = strongest({ colors, opaque })
  const color = toHex(main)
  const shades = colors.filter(
    (shade) =>
      shade.lightness <= darkLightness &&
      shade.chroma >= darkChroma &&
      hueDistance(shade.hue, main.hue) <= relatedHue,
  )
  // The hue of a grey is noise, so nothing is related to it.
  const group =
    main.chroma >= greyChroma && shades.length >= opaque * darkShare ? strongestGroup(shades) : null
  if (!group) return { color, dark: color }
  // The same paint has less chroma in the shade, in proportion to its lightness.
  const chroma = weightedMean(group.members, (shade) => shade.chroma / shade.lightness) * lightness
  const dark = { lightness, chroma: Math.min(maxChroma, main.chroma * darkBoost, chroma) }
  return { color, dark: toHex({ ...dark, hue: group.hue }) }
}
