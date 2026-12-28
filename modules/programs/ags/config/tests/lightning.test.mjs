import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === "./easing" ? "./easing.ts" : specifier, context),
})
const { boltOutlines, lightningAt } = await import("../side-panel/lightning.ts")
hooks.deregister()

test("lightning flashes twice for a second and is dark for most of the time", () => {
  const seconds = Array.from({ length: 1100 }, (_, index) => index / 100)
  const strengths = seconds.map((time) => lightningAt(time).strength)
  const peaks = strengths.filter(
    (value, index) => value > strengths[index - 1] && value > strengths[index + 1],
  )
  assert.equal(peaks.length, 2)
  assert.ok(Math.abs(peaks[0] - 1) < 0.02, `first flash: ${peaks[0]}`)
  assert.ok(strengths.filter(Boolean).length <= 100)
  assert.equal(lightningAt(0).strike + 1, lightningAt(11).strike)
})

test("every bolt reaches the length that it is asked for", () => {
  for (const strike of [0, 1, 2, 3, 4]) {
    const heights = boltOutlines(strike, 150)
      .main.match(/-?[\d.]+/g)
      .map(Number)
      .filter((_number, index) => index % 2 === 1)
    assert.ok(Math.abs(Math.max(...heights) - 150) < 2, `strike ${strike}`)
  }
})
