import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"
import { popupPlacement } from "../widgets/popup-placement.ts"

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier.endsWith("/easing") ? `${specifier}.ts` : specifier, context),
})
const { arrivingMs, fromBottom, fromCenter, fromCorner, fromTop, leavingMs, popupFrame } =
  await import("../widgets/popup-motion.ts")
hooks.deregister()

test("the player's left edge stays fixed when the MPD section changes width", () => {
  for (const width of [80, 200, 800]) {
    const placement = popupPlacement(
      { x: 150, y: 1050, width, height: 30 },
      320,
      500,
      1920,
      "start",
    )
    assert.deepEqual(placement, { x: 150, y: 542 })
  }
})

test("the player stays within either screen edge", () => {
  assert.equal(
    popupPlacement({ x: 0, y: 1050, width: 100, height: 30 }, 320, 500, 1920, "start").x,
    8,
  )
  assert.equal(
    popupPlacement({ x: 1870, y: 1050, width: 50, height: 30 }, 320, 500, 1920, "start").x,
    1592,
  )
})

test("a tall player stays below the top screen edge", () => {
  assert.equal(
    popupPlacement({ x: 150, y: 400, width: 200, height: 30 }, 320, 500, 1920, "start").y,
    8,
  )
})

test("calendar and clock popups center above their anchors with an 8px gap", () => {
  assert.deepEqual(popupPlacement({ x: 900, y: 1050, width: 120, height: 30 }, 300, 320, 1920), {
    x: 810,
    y: 722,
  })
})

test("centered popups stay within the screen edges", () => {
  assert.equal(popupPlacement({ x: 0, y: 1050, width: 100, height: 30 }, 300, 320, 1920).x, 8)
  assert.equal(popupPlacement({ x: 1870, y: 1050, width: 50, height: 30 }, 300, 320, 1920).x, 1612)
})

test("an open popup rests at exactly its own size and place, and a closed one can't be seen", () => {
  for (const growth of [fromBottom, fromTop, fromCenter, fromCorner]) {
    const open = popupFrame(arrivingMs, 0, growth)
    // Adding 0 turns the -0 of a popup that comes from above into 0.
    assert.deepEqual({ ...open, drop: open.drop + 0 }, { scale: 1, drop: 0, opacity: 1, reach: 1 })
    assert.equal(popupFrame(0, 0, growth).opacity, 0)
    assert.equal(popupFrame(arrivingMs, leavingMs, growth).opacity, 0)
  }
})

test("a popup that closes while it opens never grows or gets more opaque", () => {
  for (const growth of [fromBottom, fromTop, fromCenter, fromCorner]) {
    let previous = popupFrame(60, 0, growth)
    for (let left = 10; left <= leavingMs; left += 10) {
      const frame = popupFrame(60, left, growth)
      assert.ok(frame.scale <= previous.scale)
      assert.ok(frame.opacity <= previous.opacity)
      previous = frame
    }
  }
})
