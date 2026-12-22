export type ShutdownSchedule = { type: string; when: number }

export function shutdownSchedule(value: unknown): ShutdownSchedule | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const [type, usec] = value
  if (typeof type !== "string" || !type || !Number.isSafeInteger(usec) || usec <= 0) return null
  return { type, when: usec / 1000 }
}

export function isRestart(schedule: ShutdownSchedule | null) {
  return schedule?.type.includes("reboot") ?? false
}

/**
 * The deadline being edited. The value edited last stays fixed while time passes: a duration moves
 * its clock time along, and a clock time counts its duration down.
 */
export type ShutdownDraft = { kind: "duration"; minutes: number } | { kind: "time"; when: number }

export function draftDeadline(draft: ShutdownDraft, now: number) {
  return draft.kind === "time" ? draft.when : now + draft.minutes * 60_000
}

/** Whole minutes until a deadline, counting a started minute as a full one. */
export function minutesUntil(when: number, now: number) {
  return Math.ceil((when - now) / 60_000)
}

/** Moves the draft by some minutes, or returns it unchanged if it would no longer be ahead. */
export function shiftDraft(draft: ShutdownDraft, minutes: number, now: number): ShutdownDraft {
  const next: ShutdownDraft =
    draft.kind === "duration"
      ? { kind: "duration", minutes: draft.minutes + minutes }
      : { kind: "time", when: draft.when + minutes * 60_000 }
  return minutes < 0 && draftDeadline(next, now) <= now ? draft : next
}

/** Reads a duration such as "90", "45 min", "2 hours" or "1 d 3 h 20 min" as minutes. */
export function parseDuration(text: string): number {
  const match = text
    .trim()
    .match(
      /^(?:(\d+) *d(?:ays?)?)? *(?:(\d+) *h(?:ours?)?)? *(?:(\d+) *(?:m(?:in(?:ute)?s?)?)?)?$/i,
    )
  const [days, hours, minutes] = (match ?? []).slice(1).map((part) => Number(part ?? 0))
  const total = days * 1440 + hours * 60 + minutes
  if (!match || !(total > 0)) throw new Error("Enter a duration such as 45 min or 1 h 30 min.")
  // logind takes microseconds, which must stay exact as a number.
  if (!Number.isSafeInteger((Date.now() + total * 60_000) * 1000))
    throw new Error("Choose a shorter duration.")
  return total
}

export function formatDuration(minutes: number): string {
  const parts = [
    { value: Math.floor(minutes / 1440), short: "d", long: "day" },
    { value: Math.floor(minutes / 60) % 24, short: "h", long: "hour" },
    { value: minutes % 60, short: "min", long: "" },
  ].filter(({ value }) => value > 0)
  if (parts.length === 1 && parts[0].long)
    return `${parts[0].value} ${parts[0].long}${parts[0].value === 1 ? "" : "s"}`
  return parts.map(({ value, short }) => `${value} ${short}`).join(" ")
}

/** The local calendar date, as YYYY-MM-DD. */
export function localDate(when: number, addDays = 0): string {
  const date = new Date(when)
  date.setDate(date.getDate() + addDays)
  const pad = (value: number, length = 2) => String(value).padStart(length, "0")
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Reject calendar rollover and nonexistent local times rather than scheduling unexpectedly.
export function localDeadline(date: string, time: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Enter a date such as 2027-01-31.")
  if (!/^\d{1,2}:\d{2}$/.test(time)) throw new Error("Enter a time such as 23:30.")
  const [year, month, day] = date.split("-").map(Number)
  const [hour, minute] = time.split(":").map(Number)
  if (hour > 23 || minute > 59) throw new Error("Enter a time such as 23:30.")
  const deadline = new Date(year, month - 1, day, hour, minute)
  if (
    deadline.getFullYear() !== year ||
    deadline.getMonth() !== month - 1 ||
    deadline.getDate() !== day
  )
    throw new Error("Enter a date such as 2027-01-31.")
  if (deadline.getHours() !== hour || deadline.getMinutes() !== minute)
    throw new Error("The clocks skip this time on that day.")
  return deadline.getTime()
}

/** Reads a clock time on the chosen day or, with none chosen, the next time the clock shows it. */
export function typedDeadline(time: string, day: string | null, now: number): number {
  const deadline = localDeadline(day ?? localDate(now), time)
  return day === null && deadline <= now ? localDeadline(localDate(now, 1), time) : deadline
}
