import GLib from "gi://GLib?version=2.0"

export function weatherTime(seconds: number, timezone: string, format: string) {
  return (
    GLib.DateTime.new_from_unix_utc(Math.floor(seconds))
      .to_timezone(GLib.TimeZone.new_identifier(timezone))!
      .format(format) ?? ""
  )
}

export function weatherUpdated(updatedAt: number, now: number) {
  if (!updatedAt) return ""
  const minutes = Math.max(0, Math.floor((now - updatedAt) / 60_000))
  return minutes < 1
    ? "Updated just now"
    : minutes < 60
      ? `Updated ${minutes}m ago`
      : `Updated ${Math.floor(minutes / 60)}h ago`
}

export const measurement = (value: number | null | undefined, unit: string, decimals = 0) =>
  value == null ? "—" : `${value.toFixed(decimals)}${unit}`

export function daylightDuration(seconds: number | null | undefined) {
  if (seconds == null) return "—"
  const minutes = Math.round(seconds / 60)
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
