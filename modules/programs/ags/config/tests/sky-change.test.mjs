import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(
      ["./easing", "./precipitation", "./sky", "../services/weather-state"].includes(specifier)
        ? `${specifier}.ts`
        : specifier,
      context,
    ),
})
const { skyOf } = await import("../side-panel/sky.ts")
const { placesOf, skyBetween } = await import("../side-panel/sky-change.ts")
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
function moment(changes) {
  const sky = skyOf({ ...weather, ...changes })
  return {
    sky,
    clouds: placesOf(sky, 0),
    falling: sky.fall ? [{ drops: sky.fall, shown: 1 }] : [],
    lines: [{ top: 0, bottom: 20, right: changes.right ?? 100 }],
  }
}
const skies = {
  day: moment({}),
  "clear day": moment({ code: 0, cloudCover: 0, sun: 0.9 }),
  night: moment({ day: false, sun: null, moon: 0.4 }),
  "night without a moon": moment({ day: false, sun: null }),
  overcast: moment({ code: 3, right: 160 }),
  rain: moment({ code: 61, intensity: 1 }),
  "heavy rain": moment({ code: 65, intensity: 9 }),
  "night storm": moment({ code: 95, day: false }),
  fog: moment({ code: 45 }),
}
const pairs = Object.keys(skies).flatMap((from) =>
  Object.keys(skies)
    .filter((to) => to !== from)
    .map((to) => [`${from} to ${to}`, skies[from], skies[to]]),
)

/** Everything on the screen: how visible each part is, and where. */
function visible({ sky, clouds, falling }) {
  const parts = [
    ["sun", sky.sun.shown, sky.sun.x, sky.sun.y],
    ["moon", sky.moon.shown, sky.moon.x, sky.moon.y],
    ["glow", sky.glow.strength, sky.glow.x, sky.glow.y],
    ["stars", sky.stars, 0, 0],
    ["mist", sky.mist.strength, 0, 0],
    ["covered", sky.covered, 0, 0],
    ...falling.map(({ drops, shown }) => [`drops ${JSON.stringify(drops)}`, shown, 0, 0]),
    ...clouds.map(({ index, x, y, cloud }) => [`cloud ${index}`, cloud.shown, x, y]),
  ]
  return parts.filter(([, shown]) => shown > 0.05)
}
const near =
  ([name, shown, x, y]) =>
  (part) =>
    part[0] === name && Math.abs(part[1] - shown) < 0.05 && Math.hypot(part[2] - x, part[3] - y) < 3

function assertSame(actual, expected, message) {
  const [one, other] = [visible(actual), visible(expected)]
  for (const [parts, others] of [
    [one, other],
    [other, one],
  ])
    for (const part of parts) assert.ok(others.some(near(part)), `${message}: ${part}`)
  for (const color of ["page", "section"])
    actual.sky[color].forEach((channel, index) =>
      assert.ok(Math.abs(channel - expected.sky[color][index]) < 1, `${message}: ${color}`),
    )
  assert.ok(Math.abs(actual.lines[0].right - expected.lines[0].right) < 1, `${message}: lines`)
}

test("a sky changes from what is there to the new one without a jump", () => {
  for (const [name, from, to] of pairs) {
    assertSame(skyBetween(from, to, 0), from, `start of ${name}`)
    assertSame(skyBetween(from, to, 0.9999), to, `end of ${name}`)
  }
})

test("a sky that changes again halfway goes on from what is there", () => {
  for (const [name, from, to] of pairs)
    for (const progress of [0.15, 0.3, 0.6]) {
      const halfway = skyBetween(from, to, progress)
      for (const goal of [from, skies.rain, skies.night])
        assertSame(skyBetween(halfway, goal, 0), halfway, `${name}, turned at ${progress}`)
    }
})

test("the sun is gone before the moon rises", () => {
  for (const [from, to] of [
    [skies.day, skies.night],
    [skies.night, skies.day],
  ]) {
    let both = 0
    for (let progress = 0; progress <= 1; progress += 0.02) {
      const { sun, moon } = skyBetween(from, to, progress).sky
      both = Math.max(both, Math.min(sun.shown, moon.shown))
    }
    assert.ok(both < 0.15, `${both}`)
  }
})

test("the moon rises while someone quickly goes through the hours of a night", () => {
  const hours = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].map((moon) => moment({ day: false, moon }))
  // Every step comes before the change of the last one is through, first of all the sunset.
  let sky = skies.day
  for (const hour of hours) sky = skyBetween(sky, hour, 0.25)
  assert.equal(sky.sky.sun.shown, 0)
  assert.ok(sky.sky.moon.shown > 0.9, `${sky.sky.moon.shown}`)
})

test("a cloud never rushes across the sky", () => {
  const later = (sky, seconds) => ({ ...sky, clouds: placesOf(sky.sky, seconds) })
  for (const [name, from, to] of pairs)
    for (const seconds of [0, 60, 130]) {
      const [start, end] = [later(from, seconds), later(to, seconds)]
      // About halfway in distance, because the change starts quickly.
      const middle = skyBetween(start, end, 0.2)
      for (const place of middle.clouds) {
        const same = ({ index }) => index === place.index
        const way = ({ x, y }) => Math.hypot(x - place.x, y - place.y)
        const nearest = Math.min(...[...start.clouds, ...end.clouds].filter(same).map(way))
        assert.ok(nearest <= 70, `${name}: cloud ${place.index} is ${nearest} away`)
      }
    }
})

test("the moon goes from the end of one month to the next without getting full", () => {
  const moon = (phase) => moment({ day: false, moon: 0.5, phase })
  const { phase } = skyBetween(moon(0.98), moon(0.02), 0.2).sky.moon
  assert.ok(phase > 0.98 || phase < 0.02, `${phase}`)
})
