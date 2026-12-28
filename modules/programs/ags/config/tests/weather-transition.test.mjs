import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === "./easing" ? "./easing.ts" : specifier, context),
})
const { closingFrame, closingMs, openingFrame, openingMs } =
  await import("../side-panel/weather-transition.ts")
hooks.deregister()

// The animation draws pictures and the pages themselves take over before and after it. Anything
// that isn't fully shown or gone at that moment would jump.
const controls = { growth: 0, sky: 0, controls: 1, rowText: 1 }
const hiddenPage = { header: 0, details: 0, cards: [0, 0, 0] }
const weather = { growth: 1, sky: 1, spread: 1, controls: 0, rowText: 0 }
const shownPage = { header: 1, details: 1, cards: [1, 1, 1] }
const picture = { clouds: 0, rest: 0, row: { growth: 0, details: 1 } }
const arrived = { rise: 1, clouds: 1, rest: 1, row: { growth: 1, details: 0 } }

test("opening the weather starts at the controls and ends at the page", () => {
  assert.partialDeepStrictEqual(openingFrame(0), {
    ...controls,
    ...hiddenPage,
    entrance: picture,
  })
  assert.partialDeepStrictEqual(openingFrame(openingMs), {
    ...weather,
    ...shownPage,
    entrance: arrived,
  })
})

test("closing the weather starts at the page and ends at the controls", () => {
  assert.partialDeepStrictEqual(closingFrame(0), { ...weather, ...shownPage, entrance: arrived })
  assert.partialDeepStrictEqual(closingFrame(closingMs), {
    ...controls,
    ...hiddenPage,
    entrance: picture,
  })
})
