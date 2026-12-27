import assert from "node:assert/strict"
import test from "node:test"
import {
  dayHint,
  differenceLabel,
  dropTarget,
  matchesZone,
  parseZoneTable,
  reorderClocks,
  savedClockIds,
  utcOffsetLabel,
} from "../services/world-clocks-state.ts"

test("the picker reads system zone data, preserves nested regions, and removes duplicate IDs", () => {
  // Coordinates are in degrees and minutes, with seconds in the first and last line. 27' is 0.45°,
  // 36' is 0.6°, 42'36" is 0.71° and 1'12" is 0.02°.
  const zones = parseZoneTable(
    "# comment\nUS\t+404236-0740112\tAmerica/New_York\nAR\t-3436-05827\tAmerica/Argentina/Buenos_Aires\tcomment\nUS\t+404236-0740112\tAmerica/New_York\n",
  )
  const places = zones.map(({ id, city, region }) => ({ id, city, region }))
  assert.deepEqual(places, [
    { id: "America/Argentina/Buenos_Aires", city: "Buenos Aires", region: "America / Argentina" },
    { id: "America/New_York", city: "New York", region: "America" },
    { id: "UTC", city: "UTC", region: "" },
  ])
  const [buenosAires, newYork, utc] = zones.map(({ coordinates }) => coordinates)
  assert.ok(Math.abs(buenosAires.latitude + 34.6) < 1e-6)
  assert.ok(Math.abs(buenosAires.longitude + 58.45) < 1e-6)
  assert.ok(Math.abs(newYork.latitude - 40.71) < 1e-6)
  assert.ok(Math.abs(newYork.longitude + 74.02) < 1e-6)
  assert.equal(utc, null)
})

test("offsets and differences keep their minutes and sign, also below one hour", () => {
  assert.equal(utcOffsetLabel(0), "UTC+0")
  assert.equal(utcOffsetLabel(345), "UTC+5:45")
  assert.equal(utcOffsetLabel(-210), "UTC−3:30")
  assert.equal(differenceLabel(0), "Same time")
  assert.equal(differenceLabel(-540), "−9 h")
  assert.equal(differenceLabel(450), "+7 h 30")
  assert.equal(differenceLabel(-30), "−30 min")
})

test("search accepts city names, region paths, spaces, underscores, and mixed case", () => {
  for (const query of ["New York", "new_york", "AMERICA/NEW YORK", "  new   york  ", "America"]) {
    assert.equal(matchesZone("America/New_York", query), true)
  }
  assert.equal(matchesZone("America/New_York", "Tokyo"), false)
})

test("saved clocks retain their order and discard invalid or duplicate entries", () => {
  const available = new Set(["Europe/London", "Asia/Tokyo"])
  assert.deepEqual(
    savedClockIds(["Asia/Tokyo", null, "unknown", "Europe/London", "Asia/Tokyo"], available),
    ["Asia/Tokyo", "Europe/London"],
  )
  assert.throws(() => savedClockIds({ clocks: [] }, available))
})

test("day hints compare civil dates across month and year boundaries", () => {
  assert.equal(dayHint("2026-10-30", "2026-10-30"), "")
  assert.equal(dayHint("2026-11-01", "2026-10-31"), "Yesterday")
  assert.equal(dayHint("2026-12-31", "2027-01-01"), "Tomorrow")
  assert.equal(dayHint("2026-12-31", "2027-01-02"), "2 days ahead")
  assert.equal(dayHint("2027-01-02", "2026-12-31"), "2 days behind")
})

test("reordering places clocks before or after a target in either direction", () => {
  const ids = ["a", "b", "c", "d"]
  assert.deepEqual(reorderClocks(ids, "a", "c", false), ["b", "a", "c", "d"])
  assert.deepEqual(reorderClocks(ids, "a", "c", true), ["b", "c", "a", "d"])
  assert.deepEqual(reorderClocks(ids, "d", "b", false), ["a", "d", "b", "c"])
  assert.deepEqual(reorderClocks(ids, "d", "b", true), ["a", "b", "d", "c"])
  assert.deepEqual(ids, ["a", "b", "c", "d"])
})

test("reordering rejects missing clocks and preserves unchanged orders", () => {
  const ids = ["a", "b", "c"]
  assert.equal(reorderClocks(ids, "unknown", "a", false), null)
  assert.equal(reorderClocks(ids, "a", "unknown", false), null)
  assert.equal(reorderClocks(ids, "b", "b", false), ids)
  assert.equal(reorderClocks(ids, "b", "a", true), ids)
  assert.equal(reorderClocks(ids, "b", "c", false), ids)
})

test("a clock is dropped on the nearer side of a tile, or last over the button", () => {
  // Three clocks and the button, in two columns with 6px between them.
  const tiles = [
    { x: 0, y: 0, width: 100, height: 80 },
    { x: 106, y: 0, width: 100, height: 80 },
    { x: 0, y: 86, width: 100, height: 80 },
    { x: 106, y: 86, width: 100, height: 80 },
  ]
  const drop = (x, y) => dropTarget(tiles, x, y, 6)
  assert.deepEqual(drop(20, 40), { index: 0, after: false })
  assert.deepEqual(drop(80, 40), { index: 0, after: true })
  assert.deepEqual(drop(102, 40), { index: 0, after: true })
  assert.deepEqual(drop(104, 40), { index: 1, after: false })
  assert.deepEqual(drop(20, 84), { index: 2, after: false })
  assert.deepEqual(drop(110, 120), { index: 2, after: true })
  assert.equal(drop(20, 200), null)
})
