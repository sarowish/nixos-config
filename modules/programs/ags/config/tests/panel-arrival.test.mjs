import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === "./easing" ? "./easing.ts" : specifier, context),
})
const { arrivingMs, leavingMs, panelFrame } = await import("../side-panel/panel-arrival.ts")
hooks.deregister()

test("the open panel shows everything in its place", () => {
  // The live panel takes over from the animation here, so anything unfinished would jump.
  for (const page of ["controls", "weather"]) {
    const frame = panelFrame(page, arrivingMs[page], 0, 390)
    assert.partialDeepStrictEqual(frame, {
      settled: true,
      width: 390,
      scale: { x: 1, y: 1 },
      drop: 0,
      opacity: 1,
      reach: 1,
      shift: 0,
      contents: 1,
    })
    for (const index of [0, 5, 20]) assert.equal(frame.part(index), 1)
  }
  assert.partialDeepStrictEqual(panelFrame("weather", arrivingMs.weather, 0, 390), {
    header: 1,
    entrance: { glow: 1, rise: 1, clouds: 1, rest: 1 },
  })
})

test("the panel is invisible when it starts to open and when it has closed", () => {
  for (const page of ["controls", "weather"]) {
    assert.equal(panelFrame(page, 0, 0, 390).opacity, 0)
    // Also when it was closed before it had fully opened.
    for (const arrived of [arrivingMs[page], 150])
      assert.partialDeepStrictEqual(panelFrame(page, arrived, leavingMs, 390), {
        opacity: 0,
        reach: 0,
      })
  }
})
