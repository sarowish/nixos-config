import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { Gtk } from "ags/gtk4"
import {
  wait,
  check,
  widgets,
  popupButton,
  blurCount,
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
  await wait(250)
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
    "Wrapped actions must leave room for Expand",
  )
  const artwork = widgets(remainingCard).find((widget) =>
    widget.has_css_class("notification-artwork"),
  )!
  const actions = widgets(remainingCard).find((widget) =>
    widget.has_css_class("notification-actions"),
  )!
  const [, artworkBounds] = artwork.compute_bounds(remainingCard)
  const [, textBounds] = popupButton(remainingCard, "notification-content").compute_bounds(
    remainingCard,
  )
  const [, actionsBounds] = actions.compute_bounds(remainingCard)
  check(
    Math.abs(actionsBounds.get_x() - textBounds.get_x()) <= 1,
    "Wrapped actions must align with the text column instead of starting under the artwork",
  )
  const rowBottom = Math.max(
    artworkBounds.get_y() + artworkBounds.get_height(),
    textBounds.get_y() + textBounds.get_height(),
  )
  check(
    Math.abs(actionsBounds.get_y() - rowBottom - 6) <= 1,
    "The action footer must leave a six-pixel gap below the artwork/text row",
  )
  const more = popupButton(remainingCard, "notification-expand")
  const [, moreBounds] = more.compute_bounds(remainingCard)
  check(
    Math.abs(moreBounds.get_y() - actionsBounds.get_y()) <= 1 &&
      Math.abs(
        moreBounds.get_x() + moreBounds.get_width() - textBounds.get_x() - textBounds.get_width(),
      ) <= 1,
    "Expand must stay at the right edge beside the first row of wrapped actions",
  )
  const siblingPositions: number[] = []
  const incomingOffsets: number[] = []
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
    if (arriving) {
      const [placed, arrivingBounds] = arriving.compute_bounds(window)
      if (placed) incomingOffsets.push(arrivingBounds.get_x())
    }
    return GLib.SOURCE_CONTINUE
  })
  const leaving = await notify("Closing above another popup", 0, 0)
  await wait(260)
  window.remove_tick_callback(observePrepend)
  check(blurCount(window) === 2, "Each visible card must supply its own blur")
  const [placed, before] = remainingCard.compute_bounds(window)
  check(placed, "The remaining card has no popup position")
  const leavingCard = widgets(window).find(
    (widget) =>
      widget.has_css_class("NotificationCard") && widget !== remainingCard && widget.get_mapped(),
  )!
  const [, leavingBounds] = leavingCard.compute_bounds(window)
  check(
    !regressed &&
      siblingPositions.some((y) => y > 0 && y < before.get_y()) &&
      incomingOffsets.some((x) => x > 0) &&
      leavingBounds.get_x() === 0 &&
      Math.abs(before.get_y() - (leavingBounds.get_height() + 10)) <= 1,
    `Prepending a popup must slide in from the right while smoothly gliding lower cards down (xs: ${incomingOffsets.slice(0, 10).join(",")}, ys: ${siblingPositions.slice(0, 12).join(",")}, final: ${before.get_y()}, topHeight: ${leavingBounds.get_height()})`,
  )
  await notify("Many actions", remaining, 0, {}, ["default", "Open"], "Updated action status")
  await wait(250)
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
  service.dismiss(leaving)
  await wait(40)
  const [, during] = remainingCard.compute_bounds(window)
  check(blurCount(window) === 1, "Closing one popup must keep blur only behind the remaining card")
  check(
    during.get_y() === before.get_y(),
    `A closing card must keep its stack position throughout its fade: ${before.get_y()} -> ${during.get_y()}`,
  )
  await wait(220)
  const [, after] = remainingCard.compute_bounds(window)
  check(
    after.get_y() < before.get_y(),
    "The stack must reclaim the closed card's space after fading",
  )
  const title = widgets(remainingCard).find((widget) => widget.has_css_class("notification-title"))!
  const [, withIcon] = title.compute_bounds(remainingCard)
  await notify("Text only", remaining, 0, {}, ["default", "Open"], "No artwork supplied", "")
  await wait(250)
  const [, withoutIcon] = title.compute_bounds(remainingCard)
  check(
    !artwork.get_mapped() && withoutIcon.get_x() < withIcon.get_x(),
    "Missing artwork must leave no generic icon or reserved icon column",
  )
  const [, plainActions] = actions.compute_bounds(remainingCard)
  check(
    actions.get_mapped() && Math.abs(plainActions.get_x() - withoutIcon.get_x()) <= 1,
    "Removing artwork must move the actions and text together without leaving a footer indent",
  )
  await notify("Real app icon", remaining, 0, {}, [], "An app-supplied icon")
  await wait(250)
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
  await wait(250)
  check(
    artwork.get_mapped() &&
      widgets(artwork).some(
        (widget) => widget.has_css_class("notification-image") && widget.get_mapped(),
      ),
    "An attachment must still appear without an app icon",
  )
  await notify("Text only again", remaining, 0, {}, [], "Artwork removed by replacement", "")
  await wait(250)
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
  await wait(250)
}
