import app from "ags/gtk4/app"
import { createRoot } from "ags"
import { Astal, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import GdkPixbuf from "gi://GdkPixbuf?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { timeout } from "ags/time"
import { createNotifications } from "../../services/notifications"
import { createNotificationPopups } from "../../notifications/NotificationPopups"
import { NotificationSection } from "../../notifications/NotificationHistory"

export const wait = (ms: number) => new Promise<void>((resolve) => timeout(ms, resolve))
/** Waits until popups that arrive, leave or change have finished doing so. */
export const settle = () => wait(420)
export function check(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}
export function widgets(root: Gtk.Widget): Gtk.Widget[] {
  const result = [root]
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    result.push(...widgets(child))
  return result
}
export function motionController(widget: Gtk.Widget) {
  const controllers = widget.observe_controllers()
  for (let index = 0; index < controllers.get_n_items(); index++) {
    const controller = controllers.get_item(index)
    if (controller instanceof Gtk.EventControllerMotion) return controller
  }
  throw new Error("Popup has no pointer motion controller")
}
export function clickPopup(card: Gtk.Widget, target?: Gtk.Widget) {
  const controllers = card.observe_controllers()
  const [, bounds] = (target ?? card).compute_bounds(card)
  const x = bounds.get_x() + bounds.get_width() / 2
  const y = target ? bounds.get_y() + bounds.get_height() / 2 : bounds.get_y() + 2
  for (let index = 0; index < controllers.get_n_items(); index++) {
    const controller = controllers.get_item(index)
    if (controller instanceof Gtk.GestureClick) {
      controller.emit("released", 1, x, y)
      return
    }
  }
  throw new Error("Popup has no click controller")
}
export function popupCard(window: Gtk.Widget) {
  return widgets(window).find(
    (widget) => widget.has_css_class("NotificationCard") && widget.get_mapped(),
  )!
}
export function popupButton(card: Gtk.Widget, name: string) {
  return widgets(card).find(
    (widget) => widget instanceof Gtk.Button && widget.has_css_class(name),
  ) as Gtk.Button
}
export function descendants(node: Gsk.RenderNode): Gsk.RenderNode[] {
  return [node, ...(node.get_children() ?? []).flatMap(descendants)]
}
export function renderNodes(widget: Gtk.Widget): Gsk.RenderNode[] {
  const snapshot = new Gtk.Snapshot()
  const image = new Gtk.WidgetPaintable({ widget }).get_current_image()
  image.snapshot(snapshot, image.get_intrinsic_width(), image.get_intrinsic_height())
  const root = snapshot.to_node()
  return root ? descendants(root) : []
}
/** How many popups are drawn as a picture of how they last looked, instead of the live card. */
export function stillCount(window: Gtk.Widget) {
  return renderNodes(window).filter(
    (node) =>
      node.get_node_type() === Gsk.RenderNodeType.TEXTURE_NODE &&
      node.get_bounds().get_width() > 300,
  ).length
}
export function notify(
  summary: string,
  replaces = 0,
  duration = 100,
  hints: Record<string, GLib.Variant> = {},
  actions: string[] = ["default", "Open"],
  body = '<b>Hello</b> &amp; <a href="https://example.org">link</a>',
  icon = "dialog-information-symbolic",
) {
  return new Promise<number>((resolve, reject) => {
    Gio.DBus.session.call(
      "org.freedesktop.Notifications",
      "/org/freedesktop/Notifications",
      "org.freedesktop.Notifications",
      "Notify",
      new GLib.Variant("(susssasa{sv}i)", [
        "Notification test",
        replaces,
        icon,
        summary,
        body,
        actions,
        hints,
        duration,
      ]),
      new GLib.VariantType("(u)"),
      Gio.DBusCallFlags.NONE,
      5000,
      null,
      (connection, result) => {
        try {
          resolve((connection!.call_finish(result)!.deep_unpack() as [number])[0])
        } catch (error) {
          reject(error)
        }
      },
    )
  })
}

export function closeNotification(id: number) {
  return new Promise<void>((resolve, reject) => {
    Gio.DBus.session.call(
      "org.freedesktop.Notifications",
      "/org/freedesktop/Notifications",
      "org.freedesktop.Notifications",
      "CloseNotification",
      new GLib.Variant("(u)", [id]),
      null,
      Gio.DBusCallFlags.NONE,
      5000,
      null,
      (connection, result) => {
        try {
          connection!.call_finish(result)
          resolve()
        } catch (error) {
          reject(error)
        }
      },
    )
  })
}

export function createAttachment() {
  const path = GLib.build_filenamev([GLib.get_user_cache_dir(), "app-owned.png"])
  const pixels = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 1600, 1000)!
  pixels.fill(0x336699ff)
  pixels.savev(path, "png", [], [])
  return path
}

export function createFixture() {
  return createRoot((dispose) => {
    const service = createNotifications()
    const popups = createNotificationPopups(service)
    const window = app.get_window("notification-popups") as Astal.Window
    const historyWindow = new Astal.Window({
      name: "notification-history-smoke",
      css_classes: ["SidePanel"],
      keymode: Astal.Keymode.NONE,
      width_request: 400,
      child: NotificationSection({ notifications: service }) as Gtk.Widget,
    })
    app.add_window(historyWindow)
    return {
      service,
      popups,
      window,
      historyWindow,
      dispose() {
        service.clear()
        historyWindow.destroy()
        dispose()
      },
    }
  })
}

export type NotificationFixture = ReturnType<typeof createFixture>
