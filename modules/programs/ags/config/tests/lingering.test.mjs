import assert from "node:assert/strict"
import test from "node:test"
import { withLeaving } from "../side-panel/lingering-order.ts"

test("removed items stay where they were while new ones arrive around them", () => {
  assert.deepEqual(withLeaving(["a", "b", "c", "d"], ["new", "a", "d"]), [
    "new",
    "a",
    "b",
    "c",
    "d",
  ])
  assert.deepEqual(withLeaving(["a", "b"], ["b"]), ["a", "b"])
  assert.deepEqual(withLeaving(["a", "b"], []), ["a", "b"])
})
