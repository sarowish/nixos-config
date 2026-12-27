import assert from "node:assert/strict"
import test from "node:test"
import { strongestColor, textColor } from "../services/strongest-color.ts"

/** An image of 100 pixels in one row, from a number of pixels for each colour. */
function image(...parts) {
  const pixels = parts.flatMap(([count, red, green, blue, alpha = 255]) =>
    Array.from({ length: count }, () => [red, green, blue, alpha]),
  )
  assert.equal(pixels.length, 100)
  return {
    width: 100,
    height: 1,
    rowstride: 400,
    channels: 4,
    pixels: Uint8Array.from(pixels.flat()),
  }
}

const channels = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
const range = (hex) => Math.max(...channels(hex)) - Math.min(...channels(hex))

test("a vivid colour wins from a dull one that covers more", () => {
  const [red, green, blue] = channels(strongestColor(image([80, 70, 80, 110], [20, 230, 40, 40])))
  assert.ok(red > green + 60 && red > blue + 60)
})

test("reds on both sides of the start of the hue circle stay red", () => {
  // The hues of these are about 3 and 352 degrees in OKLCH.
  const [red, green, blue] = channels(strongestColor(image([50, 226, 60, 122], [50, 226, 60, 150])))
  assert.ok(red > green + 60 && red > blue + 30)
})

test("a colour in greys gets quieter with its share, and only greys give a grey", () => {
  const large = strongestColor(image([80, 120, 120, 120], [20, 40, 90, 230]))
  const tiny = strongestColor(image([99, 120, 120, 120], [1, 40, 90, 230]))
  assert.ok(range(tiny) < range(large) / 2)
  // OKLab's lightness is the cube root of a grey's linear value, and 0.68 cubed is 0.314. That is
  // 152 in sRGB.
  assert.equal(strongestColor(image([50, 20, 20, 20], [50, 200, 200, 200])), "#989898")
})

test("transparent pixels and the padding of rows don't count", () => {
  const [red, green, blue] = channels(
    strongestColor(image([70, 30, 220, 60, 0], [30, 50, 80, 230])),
  )
  assert.ok(blue > green + 40 && blue > red + 40)
  const padded = strongestColor({
    width: 1,
    height: 2,
    rowstride: 6,
    channels: 3,
    pixels: Uint8Array.from([50, 80, 230, 255, 0, 0, 50, 80, 230]),
  })
  assert.ok(channels(padded)[2] > channels(padded)[0] + 40)
})

/** The contrast ratio of WCAG 2. */
function contrast(first, second) {
  const luminance = (hex) => {
    const [red, green, blue] = channels(hex).map((value) => {
      const part = value / 255
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return (light + 0.05) / (dark + 0.05)
}

test("a text colour is readable on a dark card and keeps its hue", () => {
  const card = "#282b45"
  const blue = textColor("#4b6bff")
  assert.ok(contrast("#4b6bff", card) < 4.5 && contrast(blue, card) >= 4.5)
  assert.ok(channels(blue)[2] > channels(blue)[1] && channels(blue)[1] > channels(blue)[0])
})

test("a dull text colour gets more colourful, while greys stay grey and clear colours don't change", () => {
  const teal = textColor("#8fb3b0")
  assert.ok(range(teal) > range("#8fb3b0"))
  assert.ok(channels(teal)[0] < channels(teal)[2] && channels(teal)[2] < channels(teal)[1])
  assert.ok(range(textColor("#707172")) <= 3)
  assert.equal(textColor("#ff9d6b"), "#ff9d6b")
})
