import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier === "./easing" ? "./easing.ts" : specifier, context),
})
const { arrivingMs, pageFrame } = await import("../side-panel/panel-arrival.ts")
hooks.deregister()

test("everything on a page is in its place once the page has arrived", () => {
  // The live page takes over from the animation here, so anything unfinished would jump.
  for (const page of ["controls", "weather"]) {
    const frame = pageFrame(arrivingMs[page])
    for (const index of [0, 5, 20]) assert.equal(frame.part(index), 1)
  }
  assert.partialDeepStrictEqual(pageFrame(arrivingMs.weather), {
    header: 1,
    entrance: { glow: 1, rise: 1, clouds: 1, rest: 1 },
  })
})
