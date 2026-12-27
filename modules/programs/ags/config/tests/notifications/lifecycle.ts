import GLib from "gi://GLib?version=2.0"
import Notifd from "gi://AstalNotifd?version=0.1"
import { Gtk } from "ags/gtk4"
import {
  wait,
  settle,
  check,
  widgets,
  motionController,
  popupButton,
  stillCount,
  notify,
  type NotificationFixture,
} from "./harness"

export async function lifecycle({ service, popups, window, historyWindow }: NotificationFixture) {
  // Let the renderer initialize before starting the timed hover scenario.
  const arrivals: { left: number; right: number; top: number }[] = []
  let disconnectArrival: (() => void) | undefined
  const id = await notify("First message", 0, 0)
  await wait(30)
  const list = widgets(window).find((widget) => widget.has_css_class("notification-popup-list"))!
  const slot = list.get_first_child()
  const arrivingCard = slot
    ? widgets(slot).find((widget) => widget.has_css_class("NotificationCard"))
    : undefined
  const clock = window.get_frame_clock()
  if (window.visible && slot && arrivingCard && clock) {
    const painted = clock.connect_after("after-paint", () => {
      const [placed, bounds] = arrivingCard.compute_bounds(slot)
      if (placed)
        arrivals.push({
          left: bounds.get_x(),
          right: bounds.get_x() + bounds.get_width(),
          top: bounds.get_y(),
        })
    })
    disconnectArrival = () => clock.disconnect(painted)
  }
  await wait(300)
  disconnectArrival?.()
  check(service.snapshot.peek().popups.length === 1, "D-Bus notification did not reach the popup")
  const firstCard = widgets(window).find((widget) => widget.has_css_class("NotificationCard"))!
  const settledSlot = list.get_first_child()!
  const [, settledBounds] = firstCard.compute_bounds(settledSlot)
  check(
    arrivals.some(({ left }) => left > 1) &&
      arrivals.every(({ right, top }) => Math.abs(right - 320) < 0.1 && Math.abs(top) < 0.1) &&
      settledBounds.get_x() === 0 &&
      settledBounds.get_width() === 320,
    `A new popup must grow from its top right corner: ${JSON.stringify(arrivals)}`,
  )
  const motion = motionController(firstCard)
  await notify("First message", id, 1000)
  let popupUnmaps = 0
  const unmapped = firstCard.connect("unmap", () => popupUnmaps++)
  motion.emit("enter", 1, 1)
  await wait(30)
  check(popupUnmaps === 0, "Pointer entry must not detach the popup being hovered")
  await wait(1100)
  check(service.snapshot.peek().popups.length === 1, "Overdue hovered notification disappeared")
  motion.emit("leave")
  firstCard.disconnect(unmapped)
  check(service.snapshot.peek().popups.length === 0, "Overdue popup must hide on pointer leave")
  check(service.snapshot.peek().history.length === 1, "Timeout must retain active history")
  check(Notifd.get_default().get_notification(id), "History's protocol object was closed early")
  await wait(40)
  check(stillCount(window) === 1, "A closing card must still paint during its fade")

  const replacement = await notify("A very long replacement title ".repeat(8), id, 0)
  check(replacement === id, "Updating an active handle must retain its notification ID")
  check(service.snapshot.peek().history.length === 1, "Replacement duplicated history")
  await settle()
  check(
    firstCard.get_mapped() && stillCount(window) === 0,
    "A replacement during fade must restore the live card",
  )
  const actionMore = popupButton(firstCard, "notification-expand")
  const actionView = widgets(firstCard).find((widget) =>
    widget.has_css_class("notification-actions"),
  )!
  const [, actionMoreBounds] = actionMore.compute_bounds(firstCard)
  const [, actionBounds] = actionView.compute_bounds(firstCard)
  check(
    actionMore.get_mapped() &&
      actionMoreBounds.get_y() + actionMoreBounds.get_height() <= actionBounds.get_y(),
    "Show more belongs to the text, so it must be above the actions",
  )
  const [, cardBounds] = firstCard.compute_bounds(window)
  check(
    window.visible && cardBounds.get_width() <= 320,
    `Popup width overflowed: ${cardBounds.get_width()}`,
  )
  const monitor = window.gdkmonitor
  check(monitor, "Popup has no monitor")
  const screenWidth = monitor.get_geometry().width
  const rightGap = () => {
    const rect = popups.bounds.peek()
    return rect ? screenWidth - (rect.x + rect.width) : -1
  }
  // Where a panel starts to come closer to the popup than the space between two popups.
  const popupEnd = popups.bounds.peek()!.y + popups.bounds.peek()!.height + 10
  popups.setPanelGeometry({ monitor, width: 0, top: popupEnd - 1 })
  popups.setPanelGeometry({ monitor, width: 200, top: popupEnd - 1 })
  await wait(30)
  check(rightGap() === 212, "Popup must track the panel's visible animated width")
  popups.setPanelGeometry({ monitor, width: 400, top: popupEnd - 1 })
  await wait(30)
  check(rightGap() === 412, "Popup must remain beside the open panel")
  popups.setPanelGeometry(null)
  await wait(30)
  check(rightGap() === 12, "Popup must return to the normal screen margin")
  popups.setPanelGeometry({ monitor, width: 0, top: popupEnd })
  popups.setPanelGeometry({ monitor, width: 400, top: popupEnd })
  await wait(30)
  check(rightGap() === 12, "Popup must stay in place above a panel that doesn't reach it")
  const gaps = new Set<number>()
  const observeAside = window.add_tick_callback(() => {
    gaps.add(rightGap())
    return GLib.SOURCE_CONTINUE
  })
  popups.setPanelGeometry({ monitor, width: 400, top: 8 })
  await wait(400)
  window.remove_tick_callback(observeAside)
  check(
    rightGap() === 412 && [...gaps].some((gap) => gap > 12 && gap < 412),
    "Popup must slide aside when an open panel grows up to it",
  )
  popups.setPanelGeometry({ monitor, width: 400, top: popupEnd })
  await wait(400)
  check(rightGap() === 12, "Popup must come back when the panel no longer reaches it")
  popups.setPanelGeometry(null)
  historyWindow.present()
  await wait(100)
  check(historyWindow.get_width() <= 440, "History content overflowed the panel")
  service.invoke(id, "default")
  check(
    service.snapshot.peek().history.length === 0,
    "Invoking a non-resident notification should close it",
  )
  await notify("Transient", 0, 40, { transient: new GLib.Variant("b", true) })
  await wait(80)
  check(service.snapshot.peek().history.length === 0, "Transient notification entered history")
  check(
    Notifd.get_default().get_notifications().length === 0,
    "Transient notification leaked in the daemon",
  )
  // A popup that is still leaving would give its place to the next one.
  await settle()
  // Dismissing a notification mid-entrance must stop its growth and hide cleanly.
  const aborted = await notify("Dismissed mid-entrance", 0, 0)
  await wait(50)
  const abortedSlot = list.get_first_child()!
  const abortedChild = abortedSlot.get_first_child()!
  const [, dismissBounds] = abortedChild.compute_bounds(abortedSlot)
  const widthAtDismiss = dismissBounds.get_width()
  let grewAfterDismiss = false
  const observeDismiss = window.add_tick_callback(() => {
    const [placed, bounds] = abortedChild.compute_bounds(abortedSlot)
    if (placed && bounds.get_width() > widthAtDismiss) grewAfterDismiss = true
    return GLib.SOURCE_CONTINUE
  })
  service.dismiss(aborted)
  await settle()
  window.remove_tick_callback(observeDismiss)
  check(
    widthAtDismiss < 320 && !grewAfterDismiss,
    "Dismissing a popup mid-entrance must stop its growth",
  )
  check(!window.visible, "A popup dismissed mid-entrance must still hide after fading out")

  // Respect gtk-enable-animations = false on arrival.
  const settings = Gtk.Settings.get_default()!
  const previousAnimations = settings.gtk_enable_animations
  settings.gtk_enable_animations = false
  try {
    const instant = await notify("Instant arrival", 0, 0)
    await wait(60)
    const instantSlot = list.get_first_child()!
    const instantCard = widgets(instantSlot).find((widget) =>
      widget.has_css_class("NotificationCard"),
    )!
    const [, instantBounds] = instantCard.compute_bounds(instantSlot)
    check(
      window.visible && instantBounds.get_x() === 0 && instantBounds.get_width() === 320,
      "Disabling gtk-enable-animations must skip the popup arrival animation",
    )
    service.dismiss(instant)
    await settle()
  } finally {
    settings.gtk_enable_animations = previousAnimations
  }
}
