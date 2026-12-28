import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"
import { cloudOutlines } from "../side-panel/cloud-outlines.ts"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      ["./easing", "./precipitation", "./sky", "../services/weather-state"].includes(specifier)
        ? `${specifier}.ts`
        : specifier,
      context,
    ),
})
const { cloudShapes, cloudX, skyInterval, skyOf, skyWidth } = await import("../side-panel/sky.ts")
const { carried, rowSky } = await import("../side-panel/row-sky.ts")
hooks.deregister()

const weather = {
  code: 2,
  day: true,
  wind: 8,
  cloudCover: 50,
  chance: 10,
  intensity: 0,
  sun: 0.5,
  twilight: 0,
  moon: null,
  phase: 0.3,
  south: false,
}
const sky = (changes) => skyOf({ ...weather, ...changes })
const codes = { clear: 0, partlyCloudy: 2, overcast: 3, fog: 45, rain: 61, snow: 73, storm: 95 }

test("clouds come and go only outside the sky", () => {
  const halfWidth = cloudOutlines.map((outline) => {
    const numbers = outline.match(/-?[\d.]+/g).map(Number)
    return Math.max(...numbers.filter((_number, index) => index % 2 === 0).map(Math.abs))
  })
  const skies = Object.entries(codes).flatMap(([kind, code]) =>
    [5, 20, 35, 60].map((cloudCover) => [`${kind}, ${cloudCover}%`, sky({ code, cloudCover })]),
  )
  for (const [name, { clouds }] of skies)
    clouds.forEach((cloud, index) => {
      if (!cloud.shown) return
      const reach = halfWidth[cloudShapes[index].outline] * cloud.scale
      // It jumps back from the end of its way to the start.
      const round = cloud.length / cloud.speed
      for (let part = 0; part < 1; part += 0.001) {
        const [x, next] = [part, part + 0.001].map((at) => cloudX(cloud, at * round))
        if (next < x)
          assert.ok(
            x - reach > skyWidth && next + reach < 0,
            `${name}: cloud ${index} jumps from ${x} to ${next}`,
          )
      }
    })
})

test("white text stays readable on every sky's page", () => {
  const luminance = (color) => {
    const [red, green, blue] = color.map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return red * 0.2126 + green * 0.7152 + blue * 0.0722
  }
  for (const [kind, code] of Object.entries(codes))
    for (const day of [true, false])
      for (const twilight of [0, 0.5, 1])
        for (const chance of [0, 100, null]) {
          const { page, section } = sky({ code, day, twilight, chance })
          for (const color of [page, section]) {
            const contrast = 1.05 / (luminance(color) + 0.05)
            assert.ok(contrast >= 4.5, `${kind}, day ${day}, ${twilight}: ${contrast}`)
          }
        }
})

test("a sky keeps its colours at the moment when day turns into night", () => {
  for (const [kind, code] of Object.entries(codes)) {
    const [before, after] = [true, false].map((day) => sky({ code, day, twilight: 1 }))
    const colors = ({ page, section, light, clouds }) =>
      [
        page,
        section,
        light.lit,
        light.body,
        light.base,
        ...clouds.flatMap(({ top, low }) => [top, low]),
      ].map((color) => color.map(Math.round))
    assert.deepEqual(colors(before), colors(after), kind)
  }
})

test("only an open sky shows the sun, the moon or stars", () => {
  const shown = (changes) => {
    const { sun, moon, stars } = sky(changes)
    return [sun.shown > 0, moon.shown > 0, stars > 0]
  }
  assert.deepEqual(shown({ code: codes.clear, moon: 0.5 }), [true, false, false])
  assert.deepEqual(shown({ code: codes.partlyCloudy, day: false, moon: 0.5 }), [false, true, true])
  assert.deepEqual(shown({ code: codes.clear, day: false, moon: null }), [false, false, true])
  assert.deepEqual(shown({ code: codes.rain, moon: 0.5 }), [false, false, false])
  assert.deepEqual(shown({ code: codes.overcast, day: false, moon: 0.5 }), [false, false, false])
})

test("the rising sun and moon stand out above the largest cloud", () => {
  for (const progress of [0, 0.05, 0.1, 0.2, 0.3])
    for (const time of [{ sun: progress }, { day: false, sun: null, moon: progress }]) {
      const { sun, moon, clouds } = sky(time)
      const [disc, radius] = sun.shown ? [sun, 30] : [moon, 26]
      const cloud = clouds.reduce((largest, other) =>
        other.shown && other.scale > largest.scale * largest.shown ? other : largest,
      )
      const above = cloud.y - 62 * cloud.scale - (disc.y - radius)
      assert.ok(above >= radius * 0.9, `${JSON.stringify(time)}: ${above}`)
    }
})

test("the weather row always has a picture, also at night without a moon", () => {
  for (const [kind, code] of Object.entries(codes))
    for (const time of [{}, { day: false, moon: 0.5 }, { day: false, moon: null }]) {
      const { sky: row, stars } = rowSky(sky({ code, cloudCover: 0, ...time }))
      const shown = [row.sun, row.moon, ...row.clouds].filter((part) => part.shown > 0)
      assert.ok(shown.length + stars.length > 0, `${kind}, ${JSON.stringify(time)}`)
    }
})

test("the row's picture turns into the page's sky without a jump or leaving the panel", () => {
  const spot = ({ x, y, scale }) => ({ x, y, scale })
  // The picture is this far below the top of the panel.
  const inPanel = ({ x, y, scale }) => ({ x: x + 20, y: y + 18, scale })
  for (const [kind, code] of Object.entries(codes)) {
    const page = sky({ code })
    const row = rowSky(page).sky
    const parts = [
      [row.sun, page.sun, 30],
      ...row.clouds.map((cloud, index) => [cloud, page.clouds[index], 62]),
    ].filter(([part]) => part.shown > 0)
    for (const [part, to, tall] of parts) {
      const at = (growth) => carried(inPanel(part), spot(to), growth, tall)
      for (const [growth, end] of [
        [0, inPanel(part)],
        [1, spot(to)],
      ])
        for (const [key, value] of Object.entries(end))
          assert.ok(Math.abs(at(growth)[key] - value) < 0.001, `${kind}: ${key} at ${growth}`)
      for (let growth = 0; growth <= 1; growth += 0.05) {
        const { y, scale } = at(growth)
        assert.ok(y - tall * scale >= 0, `${kind}: ${y} at ${growth}`)
      }
    }
  }
})

test("more rain or snow falls in more drops, but never fewer than the weather code stands for", () => {
  const per = (code, intensity) => sky({ code, intensity }).fall.per
  for (const [light, heavy] of [
    [61, 65],
    [71, 75],
  ]) {
    assert.ok(per(light, 0.2) < per(light, 2))
    assert.ok(per(light, 2) < per(light, 9))
    // The hour that stands for a day can be dry.
    assert.equal(per(heavy, 0), per(heavy, null))
    assert.ok(per(heavy, 0) > 2 * per(light, 0))
  }
})

test("a sky is only drawn as often as something in it moves", () => {
  const cloudless = sky({ code: codes.clear, cloudCover: 0 })
  assert.equal(skyInterval(cloudless, false, false), 100_000)
  assert.equal(skyInterval(cloudless, false, true), 33_333)
  assert.equal(skyInterval(sky({}), false, false), 33_333)
  assert.equal(skyInterval(sky({}), true, false), null)
  assert.equal(skyInterval(sky({ code: null }), false, false), null)
})
