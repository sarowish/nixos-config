import assert from "node:assert/strict"
import test from "node:test"
import {
  draftDeadline,
  formatDuration,
  localDate,
  localDeadline,
  minutesUntil,
  parseDuration,
  shiftDraft,
  shutdownSchedule,
  typedDeadline,
} from "../services/power-state.ts"

process.env.TZ = "UTC"
const now = Date.parse("2026-11-23T12:00:00Z")

test("logind shutdown timestamps convert from microseconds without losing their deadline", () => {
  assert.deepEqual(shutdownSchedule(["poweroff", 1795437000000000]), {
    type: "poweroff",
    when: 1795437000000,
  })
  for (const value of [
    undefined,
    ["", 0],
    ["poweroff", -1],
    ["poweroff", "1000"],
    ["poweroff", Infinity],
  ])
    assert.equal(shutdownSchedule(value), null)
})

test("a typed time means the next time the clock shows it, unless a day was chosen", () => {
  assert.equal(typedDeadline("12:30", null, now), Date.parse("2026-11-23T12:30:00Z"))
  assert.equal(typedDeadline("12:00", null, now), Date.parse("2026-11-24T12:00:00Z"))
  assert.equal(typedDeadline("1:00", null, now), Date.parse("2026-11-24T01:00:00Z"))
  // The editor reports a chosen day's past time instead of moving it to another day.
  assert.equal(typedDeadline("01:00", "2026-11-23", now), Date.parse("2026-11-23T01:00:00Z"))
  assert.equal(
    typedDeadline("00:10", null, Date.parse("2026-12-31T23:50:00Z")),
    Date.parse("2027-01-01T00:10:00Z"),
  )
})

test("impossible dates and times are rejected instead of rolling over to other ones", () => {
  for (const [date, time] of [
    ["2026-02-30", "14:00"],
    ["2026-13-01", "14:00"],
    ["2026-11-23", "24:00"],
    ["2026-11-23", "12:60"],
    ["2026-11-23", ""],
    ["", "12:30"],
  ])
    assert.throws(() => localDeadline(date, time))
})

test("durations are read with or without units", () => {
  for (const [text, minutes] of [
    ["88", 88],
    [" 095 ", 95],
    ["45 min", 45],
    ["1 hour", 60],
    ["2 hours", 120],
    ["1h30", 90],
    ["1 h 30 min", 90],
    ["7 days", 10080],
    ["1 d 3 h 20 min", 1640],
  ])
    assert.equal(parseDuration(text), minutes, text)
})

test("invalid or excessive durations cannot reach logind as immediate or imprecise shutdowns", () => {
  for (const value of [
    "",
    " ",
    "0",
    "0 h",
    "-5",
    "0.5",
    "1e3",
    "14:33",
    "Infinity",
    "999999999999",
  ])
    assert.throws(() => parseDuration(value), undefined, value)
})

test("a formatted duration reads back as the same number of minutes", () => {
  for (const [minutes, text] of [
    [45, "45 min"],
    [60, "1 hour"],
    [87, "1 h 27 min"],
    [120, "2 hours"],
    [1440, "1 day"],
    [10032, "6 d 23 h 12 min"],
  ]) {
    assert.equal(formatDuration(minutes), text)
    assert.equal(parseDuration(text), minutes)
  }
})

test("the value edited last stays fixed while time passes", () => {
  const later = now + 10 * 60_000
  const duration = { kind: "duration", minutes: 60 }
  assert.equal(draftDeadline(duration, later) - draftDeadline(duration, now), 10 * 60_000)
  assert.equal(minutesUntil(draftDeadline(duration, later), later), 60)
  const time = { kind: "time", when: now + 60 * 60_000 }
  assert.equal(draftDeadline(time, later), draftDeadline(time, now))
  assert.equal(minutesUntil(draftDeadline(time, later), later), 50)
  // A started minute still counts, so the last one never reads as zero.
  assert.equal(minutesUntil(draftDeadline(time, now), now + 59.5 * 60_000), 1)
})

test("steps never move a deadline to the present or the past", () => {
  const duration = { kind: "duration", minutes: 6 }
  assert.deepEqual(shiftDraft(duration, -5, now), { kind: "duration", minutes: 1 })
  assert.deepEqual(shiftDraft({ kind: "duration", minutes: 5 }, -5, now), {
    kind: "duration",
    minutes: 5,
  })
  const time = { kind: "time", when: now + 4 * 60_000 }
  assert.deepEqual(shiftDraft(time, -5, now), time)
  // A time that has passed can still be moved ahead again.
  assert.deepEqual(shiftDraft({ kind: "time", when: now - 60_000 }, 5, now), {
    kind: "time",
    when: now + 4 * 60_000,
  })
})

test("times skipped by a daylight-saving change are refused, and steps pass over them", () => {
  process.env.TZ = "America/New_York"
  try {
    assert.throws(() => localDeadline("2027-03-14", "02:30"), /skip/)
    assert.equal(localDeadline("2027-03-14", "03:30"), Date.parse("2027-03-14T07:30:00Z"))
    const { when } = shiftDraft(
      { kind: "time", when: localDeadline("2027-03-14", "01:58") },
      5,
      now,
    )
    assert.equal(when, localDeadline("2027-03-14", "03:03"))
    assert.equal(localDate(Date.parse("2027-03-14T04:30:00Z"), 1), "2027-03-14")
  } finally {
    process.env.TZ = "UTC"
  }
})
