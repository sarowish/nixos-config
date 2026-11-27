import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import Notifd from "gi://AstalNotifd?version=0.1"
import { check, wait, type NotificationFixture } from "./harness"

export function prepareStartup() {
  const settings = new Gio.Settings({ schema_id: "io.astal.notifd" })
  settings.set_boolean("dont-disturb", true)
  const saved = new GLib.Variant("a{sv}", {
    id: new GLib.Variant("u", 500),
    time: new GLib.Variant("x", 1),
    "app-name": new GLib.Variant("s", "Old app"),
    "app-icon": new GLib.Variant("s", ""),
    summary: new GLib.Variant("s", "Previous session"),
    body: new GLib.Variant("s", "Old message"),
    hints: new GLib.Variant("a{sv}", {}),
    "expire-timeout": new GLib.Variant("i", -1),
    actions: new GLib.Variant("a{ss}", {}),
  })
  settings.set_value("notifications", new GLib.Variant("av", [saved]))
}

export async function startup({ service }: NotificationFixture) {
  check(service.snapshot.peek().history.length === 0, "Startup must discard restored history")
  check(
    Notifd.get_default().get_notifications().length === 0,
    "Restored protocol objects must close",
  )
  check(service.dnd.peek(), "DND must retain the saved preference")
  service.toggleDnd()
  await wait(30)
  check(!service.dnd.peek(), "DND toggle did not update the service")
}
