import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { Gtk } from "ags/gtk4"
import { createNotificationImages } from "../../services/notification-images"
import {
  wait,
  settle,
  check,
  widgets,
  motionController,
  notify,
  createAttachment,
  type NotificationFixture,
} from "./harness"

export async function images({ service, window, historyWindow }: NotificationFixture) {
  historyWindow.present()
  const attachment = createAttachment()
  const imageId = await notify(
    "Large attachment",
    0,
    0,
    { "image-path": new GLib.Variant("s", Gio.File.new_for_path(attachment).get_uri()) },
    ["default", "Open"],
    "Long attachment description ".repeat(12),
  )
  await settle()
  const image = widgets(window).find(
    (widget) => widget.has_css_class("notification-image") && widget.visible,
  ) as Gtk.Image
  check(
    image && image.get_width() <= 88 && image.get_height() <= 88,
    "Large images must remain bounded thumbnails",
  )
  const texture = image.paintable!
  check(
    Math.abs(texture.get_intrinsic_aspect_ratio() - 1.6) < 0.01,
    "An image that isn't square must be shown whole, in its own shape",
  )
  const imageCard = widgets(window).find((widget) => widget.has_css_class("NotificationCard"))!
  const imageMotion = motionController(imageCard)
  const mapped = [...widgets(window), ...widgets(historyWindow)].filter(
    (widget) =>
      widget.get_mapped() &&
      (widget.has_css_class("NotificationCard") || widget.has_css_class("notification-action")),
  )
  check(mapped.length >= 3, "Hover check needs mapped popup, action and history widgets")
  const detached: Gtk.Widget[] = []
  const unmaps = mapped.map(
    (widget) => [widget, widget.connect("unmap", () => detached.push(widget))] as const,
  )
  imageMotion.emit("enter", 1, 1)
  await wait(30)
  check(image.paintable === texture, "Hover must not reload the image texture")
  imageMotion.emit("leave")
  await wait(30)
  for (const [widget, handler] of unmaps) widget.disconnect(handler)
  check(detached.length === 0, "Hover must leave popup, action and history widgets mapped")
  const toggle = widgets(imageCard).find(
    (widget) => widget instanceof Gtk.Button && widget.has_css_class("notification-content"),
  ) as Gtk.Button
  toggle.emit("clicked")
  await wait(100)
  check(
    image.get_width() <= 88 && image.get_height() <= 88 && image.paintable === texture,
    "Expanding text must keep the attachment as a thumbnail",
  )
  const body = widgets(imageCard).find((widget) =>
    widget.has_css_class("notification-body"),
  ) as Gtk.Label
  check(body.lines === -1, "Expanding content must still reveal the full notification text")
  service.dismiss(imageId)
  await settle()
  check(
    GLib.file_test(attachment, GLib.FileTest.EXISTS),
    "Cleanup must never delete an app-owned image",
  )

  const rawId = await notify("Raw image", 0, 0, {
    "image-data": new GLib.Variant("(iiibiiay)", [
      1,
      1,
      4,
      true,
      8,
      4,
      Uint8Array.of(51, 102, 153, 255),
    ]),
  })
  await wait(100)
  const cached = service.snapshot.peek().history.find((entry) => entry.id === rawId)!.image
  check(GLib.file_test(cached, GLib.FileTest.EXISTS), "A referenced cached image was removed")
  service.dismiss(rawId)
  await settle()
  check(
    !GLib.file_test(cached, GLib.FileTest.EXISTS),
    "Generated images must be released after the fade",
  )
  const root = `${GLib.get_user_cache_dir()}/astal/notifd`
  const owned = Gio.File.new_for_path(`${root}/123.png`)
  owned.replace_contents("image", null, false, Gio.FileCreateFlags.NONE, null)
  const foreign = Gio.File.new_for_path(`${root}/app-owned.png`)
  foreign.replace_contents("image", null, false, Gio.FileCreateFlags.NONE, null)
  const cache = createNotificationImages()
  cache.update([owned.get_uri()])
  await wait(30)
  check(owned.query_exists(null), "URI references must protect cached image files")
  const release = cache.retain(owned.get_path()!)
  cache.update([])
  await wait(30)
  check(owned.query_exists(null), "A fading card must retain its generated image")
  release()
  await wait(30)
  check(
    !owned.query_exists(null) && foreign.query_exists(null),
    "Cleanup must remove only unreferenced generated files",
  )
  cache.dispose()
}
