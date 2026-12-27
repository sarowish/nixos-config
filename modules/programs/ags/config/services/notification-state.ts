export type NotificationData = {
  id: number
  app: string
  desktopEntry: string
  icon: string
  image: string
  summary: string
  body: string
  timestamp: number
  critical: boolean
  transient: boolean
  timeout: number
  actions: { id: string; label: string }[]
}

export type NotificationEntry = NotificationData & {
  sequence: number
  deadline: number
  hovered: boolean
  popup: boolean
  history: boolean
}

export type NotificationSnapshot = {
  history: NotificationEntry[]
  popups: NotificationEntry[]
}

// The protocol object can outlive its popup so history actions remain usable.
export class NotificationState {
  private entries = new Map<number, NotificationEntry>()
  private sequence = 0
  private dnd = false
  private expanded = false
  private changed: (snapshot: NotificationSnapshot) => void
  private close: (id: number, dismissed: boolean) => void

  constructor(
    changed: (snapshot: NotificationSnapshot) => void,
    close: (id: number, dismissed: boolean) => void,
  ) {
    this.changed = changed
    this.close = close
  }

  receive(data: NotificationData, now: number) {
    const duration = data.timeout < 0 ? (data.critical ? 0 : 5000) : data.timeout
    const onScreen = this.entries.get(data.id)?.popup ?? false
    const entry: NotificationEntry = {
      ...data,
      sequence: ++this.sequence,
      deadline: duration > 0 ? now + duration : Infinity,
      hovered: this.entries.get(data.id)?.hovered ?? false,
      popup: data.critical || (!this.dnd && (!this.expanded || onScreen)),
      history: !data.transient,
    }
    this.entries.set(entry.id, entry)
    const ordered = this.sorted()
    const ordinary = ordered.filter((item) => item.popup && !item.critical)
    // Keep a popup being read under the pointer, using the remaining slots
    // for the newest arrivals. Hover never increases the ordinary count.
    const hovered = ordinary.filter((item) => item.hovered)
    const newest = ordinary.filter((item) => !item.hovered).slice(0, 3 - hovered.length)
    const keep = new Set([...hovered, ...newest].map((item) => item.id))
    for (const older of ordinary) if (!keep.has(older.id)) this.hide(older)
    const history = ordered.filter((item) => item.history)
    for (const older of history.slice(100)) {
      older.history = false
      this.release(older)
    }
    this.release(entry)
    this.publish()
  }

  private sorted() {
    return [...this.entries.values()].sort((a, b) => b.sequence - a.sequence)
  }

  private release(entry: NotificationEntry) {
    if (entry.popup || entry.history || this.entries.get(entry.id) !== entry) return
    this.entries.delete(entry.id)
    this.close(entry.id, false)
  }

  private hide(entry: NotificationEntry) {
    entry.popup = false
    entry.hovered = false
    this.release(entry)
  }

  private publish() {
    const entries = this.sorted().map((entry) => ({ ...entry }))
    this.changed({
      history: entries.filter((entry) => entry.history),
      popups: entries.filter((entry) => entry.popup),
    })
  }

  dismiss(id: number) {
    if (!this.entries.delete(id)) return
    this.close(id, true)
    this.publish()
  }

  resolved(id: number) {
    if (this.entries.delete(id)) this.publish()
  }

  clear(app?: string) {
    const entries = this.sorted().filter(
      (entry) => app === undefined || notificationAppKey(entry) === app,
    )
    if (!entries.length) return
    // Remove the batch before closing protocol objects: their resolved signals
    // may run synchronously and must not publish partially cleared groups.
    for (const entry of entries) this.entries.delete(entry.id)
    for (const entry of entries) this.close(entry.id, true)
    this.publish()
  }

  hover(id: number, hovered: boolean, now: number) {
    const entry = this.entries.get(id)
    if (!entry || !entry.popup) return
    if (entry.hovered === hovered && (hovered || now < entry.deadline)) return
    entry.hovered = hovered
    if (!hovered && now >= entry.deadline) this.hide(entry)
    this.publish()
  }

  expire(now: number) {
    let changed = false
    for (const entry of this.entries.values())
      if (entry.popup && !entry.hovered && now >= entry.deadline) {
        this.hide(entry)
        changed = true
      }
    if (changed) this.publish()
  }

  nextDeadline() {
    return Math.min(
      Infinity,
      ...[...this.entries.values()]
        .filter((entry) => entry.popup && !entry.hovered)
        .map((entry) => entry.deadline),
    )
  }

  setDnd(value: boolean) {
    if (this.dnd === value) return
    this.dnd = value
    if (value) for (const entry of this.entries.values()) if (!entry.critical) this.hide(entry)
    this.publish()
  }

  /**
   * Sets whether the panel lists the notifications. New ordinary ones don't pop up as well then,
   * but those already on screen stay for the rest of their time.
   */
  setExpanded(value: boolean) {
    this.expanded = value
  }
}

export function notificationAppKey(entry: NotificationData) {
  return entry.desktopEntry || entry.app || "Notifications"
}

export function notificationGroups(entries: NotificationEntry[]) {
  const groups = new Map<string, NotificationEntry[]>()
  for (const entry of entries) {
    const key = notificationAppKey(entry)
    const group = groups.get(key)
    if (group) group.push(entry)
    else groups.set(key, [entry])
  }
  return [...groups].map(([key, entries]) => ({ key, entries }))
}
