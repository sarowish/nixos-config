import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { Gtk } from "ags/gtk4"
import {
  wait,
  settle,
  check,
  widgets,
  popupButton,
  notify,
  createAttachment,
  type NotificationFixture,
} from "./harness"

export async function stack({ service, window }: NotificationFixture) {
  const attachment = createAttachment()
  const remaining = await notify(
    "Many actions",
    0,
    0,
    {},
    Array.from({ length: 8 }, (_, index) => [`action-${index}`, `Action ${index + 1}`]).flat(),
    "Long notification content ".repeat(12),
  )
  await settle()
  const remainingCard = widgets(window).find(
    (widget) => widget.has_css_class("NotificationCard") && widget.get_mapped(),
  )!
  const [, remainingWidthBounds] = remainingCard.compute_bounds(window)
  check(remainingWidthBounds.get_width() <= 320, "Action buttons must wrap within the popup width")
  check(
    widgets(window).filter(
      (widget) => widget.has_css_class("notification-action") && widget.get_mapped(),
    ).length === 8,
    "Every supplied action must remain reachable",
  )
  check(
    popupButton(remainingCard, "notification-expand").get_mapped(),
    "Wrapped actions must leave room for Show more",
  )
  const artwork = widgets(remainingCard).find((widget) =>
    widget.has_css_class("notification-artwork"),
  )!
  const actions = widgets(remainingCard).find((widget) =>
    widget.has_css_class("notification-actions"),
  )!
  const [, textBounds] = popupButton(remainingCard, "notification-content").compute_bounds(
    remainingCard,
  )
  const [, actionsBounds] = actions.compute_bounds(remainingCard)
  check(
    Math.abs(actionsBounds.get_x() - textBounds.get_x()) <= 1,
    "Wrapped actions must align with the text column instead of starting under the artwork",
  )
  const siblingPositions: number[] = []
  const incomingEdges: { left: number; right: number }[] = []
  let regressed = false
  const observePrepend = window.add_tick_callback(() => {
    const [ok, bounds] = remainingCard.compute_bounds(window)
    if (ok) {
      const y = bounds.get_y()
      if (siblingPositions.length > 0 && y < siblingPositions[siblingPositions.length - 1])
        regressed = true
      siblingPositions.push(y)
    }
    const arriving = widgets(window).find(
      (widget) =>
        widget.has_css_class("NotificationCard") && widget !== remainingCard && widget.get_mapped(),
    )
    // A new card has no place yet before its first frame.
    if (arriving && arriving.get_width() > 0) {
      const [placed, arrivingBounds] = arriving.compute_bounds(window)
      if (placed)
        incomingEdges.push({
          left: arrivingBounds.get_x(),
          right: arrivingBounds.get_x() + arrivingBounds.get_width(),
        })
    }
    return GLib.SOURCE_CONTINUE
  })
  const leaving = await notify("Closing above another popup", 0, 0)
  await wait(320)
  window.remove_tick_callback(observePrepend)
  const [placed, before] = remainingCard.compute_bounds(window)
  check(placed, "The remaining card has no popup position")
  const leavingCard = widgets(window).find(
    (widget) =>
      widget.has_css_class("NotificationCard") && widget !== remainingCard && widget.get_mapped(),
  )!
  const [, leavingBounds] = leavingCard.compute_bounds(window)
  check(
    !regressed &&
      siblingPositions.some((y) => y > siblingPositions[0] && y < before.get_y()) &&
      incomingEdges.some(({ left }) => left > before.get_x() + 1) &&
      incomingEdges.every(
        ({ right }) => Math.abs(right - before.get_x() - before.get_width()) < 0.1,
      ) &&
      leavingBounds.get_x() === before.get_x() &&
      Math.abs(before.get_y() - leavingBounds.get_y() - leavingBounds.get_height() - 10) <= 1,
    `A new popup must grow from its right edge while lower cards smoothly glide down (edges: ${JSON.stringify(incomingEdges.slice(0, 10))}, ys: ${siblingPositions.slice(0, 12).join(",")}, final: ${before.get_y()}, topHeight: ${leavingBounds.get_height()})`,
  )
  await notify("Many actions", remaining, 0, {}, ["default", "Open"], "Updated action status")
  await settle()
  const [, updated] = remainingCard.compute_bounds(window)
  check(
    updated.get_y() === before.get_y(),
    "Updating an older handle must retain its popup position below newer notifications",
  )
  check(
    widgets(remainingCard).some(
      (widget) => widget instanceof Gtk.Label && widget.label === "Updated action status",
    ),
    "Keeping a popup in place must still update its content",
  )
  const rising: number[] = []
  const observeGap = window.add_tick_callback(() => {
    const [ok, bounds] = remainingCard.compute_bounds(window)
    if (ok) rising.push(bounds.get_y())
    return GLib.SOURCE_CONTINUE
  })
  service.dismiss(leaving)
  await wait(40)
  const [, during] = remainingCard.compute_bounds(window)
  check(
    during.get_y() === before.get_y(),
    `The gap must wait for a notification that replaces the closed one: ${before.get_y()} -> ${during.get_y()}`,
  )
  await settle()
  window.remove_tick_callback(observeGap)
  const goal = leavingBounds.get_y()
  check(
    rising.at(-1) === goal &&
      rising.every((y, index) => index === 0 || y <= rising[index - 1]) &&
      rising.filter((y) => y > goal && y < before.get_y()).length >= 3,
    `Lower cards must glide up into the closed card's place: ${rising.join(",")}`,
  )
  const appName = widgets(remainingCard).find((widget) => widget.has_css_class("notification-app"))!
  check(!appName.get_mapped(), "An app's icon must take the place of its name")
  const title = widgets(remainingCard).find((widget) => widget.has_css_class("notification-title"))!
  const [, withIcon] = title.compute_bounds(remainingCard)
  await notify("Text only", remaining, 0, {}, ["default", "Open"], "No artwork supplied", "")
  await settle()
  const [, withoutIcon] = title.compute_bounds(remainingCard)
  check(
    !artwork.get_mapped() && withoutIcon.get_x() < withIcon.get_x(),
    "Missing artwork must leave no generic icon or reserved icon column",
  )
  check(appName.get_mapped(), "A popup without artwork must name its app")
  const [, plainActions] = actions.compute_bounds(remainingCard)
  check(
    actions.get_mapped() && Math.abs(plainActions.get_x() - withoutIcon.get_x()) <= 1,
    "Removing artwork must move the actions and text together without leaving a footer indent",
  )
  await notify("Real app icon", remaining, 0, {}, [], "An app-supplied icon")
  await settle()
  check(artwork.get_mapped(), "An app-supplied icon must still appear")
  await notify(
    "Album artwork",
    remaining,
    0,
    { "image-path": new GLib.Variant("s", Gio.File.new_for_path(attachment).get_uri()) },
    [],
    "An image without an app icon",
    "",
  )
  await settle()
  check(
    artwork.get_mapped() &&
      widgets(artwork).some(
        (widget) => widget.has_css_class("notification-image") && widget.get_mapped(),
      ),
    "An attachment must still appear without an app icon",
  )
  await notify("Text only again", remaining, 0, {}, [], "Artwork removed by replacement", "")
  await settle()
  check(!artwork.get_mapped(), "Removing artwork on replacement must hide the icon column again")
  check(
    !popupButton(remainingCard, "notification-dismiss").get_mapped(),
    "Popups without actions must hide the dismiss button",
  )
  popupButton(remainingCard, "notification-content").emit("clicked")
  check(
    !service.snapshot.peek().history.some((entry) => entry.id === remaining),
    "Clicking actionless popup text must dismiss it from history",
  )
  await settle()
}
