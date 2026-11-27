import GLib from "gi://GLib?version=2.0"
import Notifd from "gi://AstalNotifd?version=0.1"
import Gsk from "gi://Gsk?version=4.0"
import {
  wait,
  check,
  widgets,
  motionController,
  popupButton,
  descendants,
  renderNodes,
  blurCount,
  notify,
  type NotificationFixture,
} from "./harness"

export async function lifecycle({ service, popups, window, historyWindow }: NotificationFixture) {
  // Let the renderer initialize before starting the timed hover scenario.
  const id = await notify("First message", 0, 0)
  await wait(250)
  check(service.snapshot.peek().popups.length === 1, "D-Bus notification did not reach the popup")
  const firstCard = widgets(window).find((widget) => widget.has_css_class("NotificationCard"))!
  check(
    renderNodes(firstCard).some(
      (node) =>
        node.get_node_type() === Gsk.RenderNodeType.ROUNDED_CLIP_NODE &&
        descendants(node).some((child) => child.get_node_type() === Gsk.RenderNodeType.BLUR_NODE),
    ),
    "Live cards must request their own shaped blur instead of blurring the whole stack",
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
  const fading = renderNodes(window)
  check(
    fading.some((node) => node.get_node_type() === Gsk.RenderNodeType.TEXTURE_NODE) &&
      !fading.some((node) => node.get_node_type() === Gsk.RenderNodeType.BLUR_NODE),
    "A closing card must still paint during its fade without requesting compositor blur",
  )

  const replacement = await notify("A very long replacement title ".repeat(8), id, 0)
  check(replacement === id, "Updating an active handle must retain its notification ID")
  check(service.snapshot.peek().history.length === 1, "Replacement duplicated history")
  await wait(250)
  check(
    firstCard.get_mapped() && blurCount(window) === 1,
    "A replacement during fade must restore the live card and its blur",
  )
  const actionMore = popupButton(firstCard, "notification-expand")
  const actionView = widgets(firstCard).find((widget) =>
    widget.has_css_class("notification-actions"),
  )!
  const [, actionMoreBounds] = actionMore.compute_bounds(firstCard)
  const [, actionBounds] = actionView.compute_bounds(firstCard)
  check(
    actionMore.get_mapped() &&
      Math.abs(actionMoreBounds.get_y() - actionBounds.get_y()) <= 1 &&
      actionMoreBounds.get_x() >= actionBounds.get_x() + actionBounds.get_width(),
    "Expand must share the action row, positioned to its right without overlapping",
  )
  check(
    window.visible && window.get_width() <= 320,
    `Popup width overflowed: ${window.get_width()}`,
  )
  const monitor = window.gdkmonitor
  check(monitor, "Popup has no monitor")
  popups.setPanelGeometry(monitor, 200)
  await wait(30)
  check(window.margin_right === 212, "Popup must track the panel's visible animated width")
  popups.setPanelGeometry(monitor, 400)
  await wait(30)
  check(window.margin_right === 412, "Popup must remain beside the open panel")
  popups.setPanelGeometry(null, 0)
  await wait(30)
  check(window.margin_right === 12, "Popup must return to the normal screen margin")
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
}
