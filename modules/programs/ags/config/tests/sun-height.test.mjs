import assert from "node:assert/strict"
import test from "node:test"
import { sunHeight } from "../services/sun-height.ts"

const minutes = (text) => {
  const [hours, rest] = text.split(":").map(Number)
  return hours * 60 + rest
}

test("the sun is up between the published sunrise and sunset", () => {
  for (const [place, latitude, longitude, day, month, offset, sunrise, sunset] of [
    ["London", 51.51, -0.13, 27, 12, 0, "08:06", "15:57"],
    ["Istanbul", 41.02, 28.97, 27, 12, 180, "08:28", "17:42"],
    // A summer south of the equator, with daylight saving time.
    ["Sydney", -33.87, 151.21, 21, 12, 660, "05:41", "20:05"],
  ]) {
    const height = sunHeight({ latitude, longitude }, { year: 2026, month, day }, offset)
    assert.ok(height(minutes(sunrise) - 3) < 0, `${place} before sunrise`)
    assert.ok(height(minutes(sunrise) + 3) > 0, `${place} after sunrise`)
    assert.ok(height(minutes(sunset) - 3) > 0, `${place} before sunset`)
    assert.ok(height(minutes(sunset) + 3) < 0, `${place} after sunset`)
  }
})

test("Longyearbyen has no daylight in December and no night in June", () => {
  const place = { latitude: 78.22, longitude: 15.64 }
  const hours = Array.from({ length: 25 }, (_, hour) => hour * 60)
  const winter = sunHeight(place, { year: 2026, month: 12, day: 21 }, 60)
  const summer = sunHeight(place, { year: 2026, month: 6, day: 21 }, 120)
  assert.ok(hours.every((minute) => winter(minute) < 0))
  assert.ok(hours.every((minute) => summer(minute) > 0))
})
