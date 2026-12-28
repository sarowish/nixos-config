import { between, easeOut, mix } from "./easing"
import { cloudX, mixed, type Cloud, type Sky } from "./sky"
import type { TextLine } from "./sky-drawing"

/** How long one weather takes to turn into another. */
export const skyChangeMs = 450

/** Where a cloud is at the moment, and what it looks like. */
export type CloudPlace = { index: number; x: number; y: number; cloud: Cloud }

/** The sky at one moment, which can be halfway from one weather to another. */
export type SkyMoment<Falling> = {
  sky: Sky
  clouds: CloudPlace[]
  /** What falls, and how much of it is there. While the rain changes, there is more than one. */
  falling: { drops: Falling; shown: number }[]
  lines: TextLine[]
}

export const placesOf = ({ clouds }: Sky, cloudSeconds: number): CloudPlace[] =>
  clouds.flatMap((cloud, index) =>
    cloud.shown > 0 ? [{ index, x: cloudX(cloud, cloudSeconds), y: cloud.y, cloud }] : [],
  )

/** Lets clouds drift on for some seconds. */
export const drifted = (places: CloudPlace[], seconds: number) =>
  places.map((place) => ({ ...place, x: place.x + seconds * place.cloud.speed }))

/**
 * Something that both skies have changes from one to the other. If only one of them has it, it keeps
 * its look, because it only appears or disappears.
 */
function blended<Part>(from: Part, to: Part, was: number, is: number, amount: number) {
  if (was <= 0) return to
  return is <= 0 ? from : mixed(from, to, amount)
}

/** Stars and rain leave first and come last, so that they are never in front of the wrong sky. */
const late = (from: number, to: number, progress: number) =>
  mix(from, to, to > from ? between(progress, 0.35, 1) : easeOut(between(progress, 0, 0.35)))

type Disc = Pick<Sky["sun"], "x" | "y" | "shown">

/**
 * The sun or moon rises from the left or sets to the right. One that comes waits until the other one has
 * almost gone, or not at all if `other`, how much of that one is there at the start, is 0. One that
 * is already partly gone or there only has the rest of its way and time left.
 */
function discChange<Shown extends Disc>(
  from: Shown,
  to: Shown,
  other: number,
  progress: number,
): Shown {
  if (from.shown === to.shown) return { ...mixed(from, to, easeOut(progress)), shown: to.shown }
  const comes = to.shown > from.shown
  const left = Math.abs(to.shown - from.shown)
  // Only this far down, so that one behind a cloud doesn't show below it.
  const away = (disc: Shown) => ({
    ...disc,
    x: disc.x + (comes ? -32 : 32) * left,
    y: disc.y + 44 * left,
  })
  const start = from.shown > 0 ? from : away(to)
  const end = to.shown > 0 ? to : away(from)
  const wait = comes ? 0.3 * other : 0
  const moved = easeOut(between(progress, wait, comes ? 1 : 0.7 * left))
  const visible = between(progress, wait, wait + 0.4 * left)
  return { ...mixed(start, end, moved), shown: mix(from.shown, to.shown, visible) }
}

/** The moon's phase goes on from the end of one month to the start of the next. */
function phaseChange(from: number, to: number, amount: number) {
  const way = ((to - from + 1.5) % 1) - 0.5
  return (from + way * amount + 1) % 1
}

function skyChange(from: Sky, to: Sky, progress: number): Sky {
  const amount = easeOut(progress)
  const moon = discChange(from.moon, to.moon, from.sun.shown, progress)
  return {
    ...mixed(from, to, amount),
    sheet: blended(from.sheet, to.sheet, from.covered, to.covered, amount),
    calm: blended(from.calm, to.calm, from.covered, to.covered, amount),
    glow: {
      ...blended(from.glow, to.glow, from.glow.strength, to.glow.strength, amount),
      strength: mix(from.glow.strength, to.glow.strength, amount),
    },
    // Only the clouds of an open sky are lit by it.
    light: blended(from.light, to.light, 1 - from.covered, 1 - to.covered, amount),
    sun: discChange(from.sun, to.sun, from.moon.shown, progress),
    moon:
      from.moon.shown > 0 && to.moon.shown > 0
        ? { ...moon, phase: phaseChange(from.moon.phase, to.moon.phase, amount) }
        : moon,
    stars: late(from.stars, to.stars, progress),
    mist: {
      ...blended(from.mist, to.mist, from.mist.strength, to.mist.strength, amount),
      strength: mix(from.mist.strength, to.mist.strength, amount),
    },
    clouds: to.clouds,
  }
}

// A cloud that would have to rush further than this appears at its new place instead.
const longestWay = 120
// How far clouds that appear or disappear move, to the side that they are on.
const awayBy = 60
const middle = 190

/** A cloud that comes or goes, which is fully there at an `amount` of 1. */
const passing = (place: CloudPlace, amount: number): CloudPlace => ({
  ...place,
  x: place.x + (place.x < middle ? -1 : 1) * awayBy * (1 - amount),
  cloud: { ...place.cloud, shown: place.cloud.shown * amount },
})

function cloudChange(from: CloudPlace, to: CloudPlace, amount: number): CloudPlace {
  const [before, after] = [from.cloud, to.cloud]
  const colors = ({ top, low, melt }: Cloud) => ({ top, low, melt })
  return {
    index: to.index,
    x: mix(from.x, to.x, amount),
    y: mix(from.y, to.y, amount),
    cloud: {
      ...mixed(before, after, amount),
      // Clouds that are lit by the sun or moon don't use these colours.
      ...blended(colors(before), colors(after), 1 - before.fair, 1 - after.fair, amount),
    },
  }
}

/** The clouds of both skies, where every cloud that both have turns into the new one. */
function cloudChanges(from: CloudPlace[], to: CloudPlace[], amount: number) {
  const partners = new Map<CloudPlace, CloudPlace>()
  for (const place of to) {
    const near = from.filter(
      ({ index, x, y }) =>
        index === place.index && Math.hypot(place.x - x, place.y - y) <= longestWay,
    )
    // A change that starts during another one can find the same cloud twice.
    const [partner] = near.sort((a, b) => b.cloud.shown - a.cloud.shown)
    if (partner) partners.set(place, partner)
  }
  const kept = new Set(partners.values())
  return [
    ...from.filter((place) => !kept.has(place)).map((place) => passing(place, 1 - amount)),
    ...to.map((place) => {
      const partner = partners.get(place)
      return partner ? cloudChange(partner, place, amount) : passing(place, amount)
    }),
  ].filter(({ cloud }) => cloud.shown > 0)
}

function fallingChange<Falling>(
  from: SkyMoment<Falling>["falling"],
  to: SkyMoment<Falling>["falling"],
  progress: number,
) {
  // Rain turns directly into other rain.
  const turning = from.length > 0 && to.length > 0
  const shown = (before: number, after: number) =>
    turning ? mix(before, after, progress) : late(before, after, progress)
  const before = (drops: Falling) => from.find((other) => other.drops === drops)?.shown ?? 0
  return [
    ...from
      .filter(({ drops }) => !to.some((other) => other.drops === drops))
      .map(({ drops, shown: was }) => ({ drops, shown: shown(was, 0) })),
    ...to.map(({ drops, shown: is }) => ({ drops, shown: shown(before(drops), is) })),
  ].filter((part) => part.shown > 0)
}

/**
 * The sky on its way from one moment to another, with `progress` from 0 to 1. Any result can be the
 * start of the next change.
 */
export function skyBetween<Falling>(
  from: SkyMoment<Falling>,
  to: SkyMoment<Falling>,
  progress: number,
): SkyMoment<Falling> {
  if (progress >= 1) return to
  const amount = easeOut(progress)
  return {
    sky: skyChange(from.sky, to.sky, progress),
    clouds: cloudChanges(from.clouds, to.clouds, amount),
    falling: fallingChange(from.falling, to.falling, progress),
    lines: to.lines.map((line, index) => mixed(from.lines[index] ?? line, line, amount)),
  }
}
