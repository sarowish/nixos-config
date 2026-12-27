import type { Rectangle } from "../widgets/popup-placement"
import type { Coordinates } from "./sun-height"

export function zoneName(id: string) {
  const parts = id.replaceAll("_", " ").split("/")
  return { id, city: parts.at(-1) ?? id, region: parts.slice(0, -1).join(" / ") }
}

export type Zone = ReturnType<typeof zoneName> & {
  /** Where the zone's city is. UTC belongs to no place. */
  coordinates: Coordinates | null
}

// Degrees, minutes and maybe seconds without separators, such as +404251-0740023.
function parseCoordinates(text: string): Coordinates | null {
  const match = /^([+-])(\d{2})(\d{2})(\d{2})?([+-])(\d{3})(\d{2})(\d{2})?$/.exec(text)
  if (!match) return null
  const angle = (sign: string, degrees: string, minutes: string, seconds = "0") =>
    (sign === "-" ? -1 : 1) * (Number(degrees) + Number(minutes) / 60 + Number(seconds) / 3600)
  return {
    latitude: angle(match[1], match[2], match[3], match[4]),
    longitude: angle(match[5], match[6], match[7], match[8]),
  }
}

export function parseZoneTable(text: string): Zone[] {
  const places = new Map<string, Coordinates | null>([["UTC", null]])
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue
    const [, coordinates, id] = line.split("\t")
    if (id) places.set(id, parseCoordinates(coordinates))
  }
  return [...places]
    .map(([id, coordinates]) => ({ ...zoneName(id), coordinates }))
    .sort((a, b) => a.city.localeCompare(b.city) || a.id.localeCompare(b.id))
}

const sign = (minutes: number) => (minutes < 0 ? "−" : "+")

export function utcOffsetLabel(minutes: number) {
  const size = Math.abs(minutes)
  const rest = size % 60 ? `:${String(size % 60).padStart(2, "0")}` : ""
  return `UTC${sign(minutes)}${Math.floor(size / 60)}${rest}`
}

export function differenceLabel(minutes: number) {
  if (minutes === 0) return "Same time"
  const size = Math.abs(minutes)
  if (size < 60) return `${sign(minutes)}${size} min`
  const rest = size % 60 ? ` ${size % 60}` : ""
  return `${sign(minutes)}${Math.floor(size / 60)} h${rest}`
}

/**
 * Which clock something is dropped next to, and on which side. `tiles` are the clocks and, as the
 * last one, the button that adds a clock. Dropping something there puts it after the last clock.
 * `gap` is the space between tiles, which belongs to the nearest one.
 */
export function dropTarget(tiles: Rectangle[], x: number, y: number, gap: number) {
  const reach = gap / 2
  const index = tiles.findIndex(
    (tile) =>
      x >= tile.x - reach &&
      x < tile.x + tile.width + reach &&
      y >= tile.y - reach &&
      y < tile.y + tile.height + reach,
  )
  if (index < 0) return null
  if (index === tiles.length - 1) return { index: index - 1, after: true }
  return { index, after: x >= tiles[index].x + tiles[index].width / 2 }
}

export function matchesZone(id: string, query: string) {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replaceAll(/[_/\s]+/g, " ")
      .trim()
  return normalize(id).includes(normalize(query))
}

export function savedClockIds(value: unknown, available: ReadonlySet<string>) {
  if (!Array.isArray(value)) throw new Error("Saved clocks must be a list of time zones")
  return [
    ...new Set(value.filter((id): id is string => typeof id === "string" && available.has(id))),
  ]
}

export function reorderClocks(ids: string[], id: string, target: string, after: boolean) {
  if (!ids.includes(id) || !ids.includes(target)) return null
  if (id === target) return ids
  const next = ids.filter((savedId) => savedId !== id)
  next.splice(next.indexOf(target) + Number(after), 0, id)
  return next.every((savedId, index) => savedId === ids[index]) ? ids : next
}

export function dayHint(localDate: string, otherDate: string) {
  const days = Math.round((Date.parse(otherDate) - Date.parse(localDate)) / 86_400_000)
  if (days === 0) return ""
  if (days === -1) return "Yesterday"
  if (days === 1) return "Tomorrow"
  return days > 0 ? `${days} days ahead` : `${-days} days behind`
}
