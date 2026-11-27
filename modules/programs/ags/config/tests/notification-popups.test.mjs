import assert from "node:assert/strict"
import test from "node:test"
import { planPopupChanges } from "../notifications/popup-order.ts"

test("updating existing handles preserves their visual order", () => {
  assert.deepEqual(planPopupChanges([3, 2, 1], [1, 3, 2]), {
    presented: [3, 2, 1],
    replacements: [],
    closing: [],
  })
})

test("independent arrivals prepend without replacing live notifications", () => {
  assert.deepEqual(planPopupChanges([2, 1], [4, 3, 2, 1]), {
    presented: [4, 3, 2, 1],
    replacements: [],
    closing: [],
  })
})

test("a successor reuses a vacated middle slot without moving its neighbours", () => {
  assert.deepEqual(planPopupChanges([3, 2, 1], [4, 3, 1]), {
    presented: [3, 4, 1],
    replacements: [{ previous: 2, next: 4 }],
    closing: [],
  })
})

test("excess arrivals prepend while the oldest incoming notification reuses a closing slot", () => {
  assert.deepEqual(planPopupChanges([2, 1], [5, 4, 3, 2]), {
    presented: [5, 4, 2, 3],
    replacements: [{ previous: 1, next: 3 }],
    closing: [],
  })
})

test("closing notifications retain their positions until the presentation removes them", () => {
  assert.deepEqual(planPopupChanges([3, 2, 1], [3]), {
    presented: [3, 2, 1],
    replacements: [],
    closing: [2, 1],
  })
})
