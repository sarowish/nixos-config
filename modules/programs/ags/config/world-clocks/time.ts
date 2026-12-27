import GLib from "gi://GLib?version=2.0"

export const offsetMinutes = (time: GLib.DateTime) => Number(time.get_utc_offset()) / 60_000_000
export const clockText = (time: GLib.DateTime) => time.format("%H:%M") ?? ""
