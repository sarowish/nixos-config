import { createState, onCleanup } from "ags"
import { timeout, type Timer } from "ags/time"
import Notifd from "gi://AstalNotifd?version=0.1"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { NotificationState, type NotificationSnapshot } from "./notification-state"
import { createNotificationImages } from "./notification-images"

export function createNotifications() {
  const daemon = Notifd.get_default()
  const images = createNotificationImages()
  const sources = new Map<number, Notifd.Notification>()
  const [snapshot, setSnapshot] = createState<NotificationSnapshot>({ history: [], popups: [] })
  const [dnd, setDnd] = createState(daemon.dont_disturb)
  let timer: Timer | undefined
  let scheduledDeadline = Infinity
  let disposed = false
  const now = () => GLib.get_monotonic_time() / 1000

  // AGS owns popup deadlines; the protocol objects remain active for history.
  daemon.ignore_timeout = true
  daemon.default_timeout = -1
  const settings = new Gio.Settings({ schema_id: "io.astal.notifd" })
  settings.set_strv("server-capabilites", [
    "actions",
    "body",
    "body-markup",
    "body-hyperlinks",
    "icon-static",
    "persistence",
  ])
  // Restored action IDs may belong to clients that have exited. Start fresh.
  for (const notification of daemon.get_notifications()) notification.dismiss()
  images.update([])

  function schedule() {
    const deadline = state.nextDeadline()
    if (deadline === scheduledDeadline) return
    timer?.cancel()
    timer = undefined
    scheduledDeadline = deadline
    if (!disposed && Number.isFinite(deadline))
      timer = timeout(Math.max(1, Math.ceil(deadline - now())), () => {
        timer = undefined
        scheduledDeadline = Infinity
        state.expire(now())
        schedule()
      })
  }

  const state = new NotificationState(
    (next) => {
      setSnapshot(next)
      images.update([...next.history, ...next.popups].map((entry) => entry.image).filter(Boolean))
      schedule()
    },
    (id, dismissed) => {
      const notification = sources.get(id)
      sources.delete(id)
      if (dismissed) notification?.dismiss()
      else notification?.expire()
    },
  )
  state.setDnd(daemon.dont_disturb)

  const notified = daemon.connect("notified", (_daemon, id: number) => {
    const notification = daemon.get_notification(id)
    if (!notification) return
    sources.set(id, notification)
    state.receive(
      {
        id,
        app: notification.app_name || "Notifications",
        desktopEntry: notification.desktop_entry,
        icon: notification.app_icon,
        image: notification.image,
        summary: notification.summary,
        body: notification.body,
        timestamp: notification.time * 1000,
        critical: notification.urgency === Notifd.Urgency.CRITICAL,
        transient: notification.transient,
        timeout: notification.expire_timeout,
        actions: notification
          .get_actions()
          .map((action) => ({ id: action.id, label: action.label })),
      },
      now(),
    )
  })
  const resolved = daemon.connect("resolved", (_daemon, id: number) => {
    sources.delete(id)
    state.resolved(id)
  })
  const dndChanged = daemon.connect("notify::dont-disturb", () => {
    setDnd(daemon.dont_disturb)
    state.setDnd(daemon.dont_disturb)
  })
  onCleanup(() => {
    disposed = true
    timer?.cancel()
    daemon.disconnect(notified)
    daemon.disconnect(resolved)
    daemon.disconnect(dndChanged)
    images.dispose()
  })

  return {
    snapshot,
    dnd,
    toggleDnd: () => {
      daemon.dont_disturb = !daemon.dont_disturb
    },
    dismiss: (id: number) => state.dismiss(id),
    clear: (app?: string) => state.clear(app),
    hover: (id: number, hovered: boolean) => state.hover(id, hovered, now()),
    setExpanded: (expanded: boolean) => state.setExpanded(expanded),
    invoke: (id: number, action: string) => sources.get(id)?.invoke(action),
    retainImage: images.retain,
  }
}

export type Notifications = ReturnType<typeof createNotifications>
