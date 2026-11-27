import {
  createBinding,
  createComputed,
  createEffect,
  createMemo,
  onCleanup,
  type Accessor,
} from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GioUnix from "gi://GioUnix?version=2.0"
import GdkPixbuf from "gi://GdkPixbuf?version=2.0"
import type { Notifications } from "../services/notifications"
import type { NotificationEntry } from "../services/notification-state"

export function AppIcon({
  entry,
  size = 24,
}: {
  entry: Accessor<NotificationEntry>
  size?: number
}) {
  const image = new Gtk.Image({ pixel_size: size })
  const iconName = createMemo(() => entry().icon)
  const desktopEntry = createMemo(() => entry().desktopEntry)
  createEffect(() => {
    const name = iconName()
    const desktop = desktopEntry()
    let icon: Gio.Icon | null = null
    if (name) {
      try {
        icon = Gio.Icon.new_for_string(name)
      } catch {
        /* Try the desktop entry when the sender supplies an invalid icon. */
      }
    }
    if (!icon && desktop) {
      const id = desktop.endsWith(".desktop") ? desktop : `${desktop}.desktop`
      icon = GioUnix.DesktopAppInfo.new(id)?.get_icon() ?? null
    }
    image.gicon = icon
    image.visible = icon !== null
  })
  return image
}

export function PopupArtwork({
  entry,
  picture,
  size,
}: {
  entry: Accessor<NotificationEntry>
  picture: Gtk.Image
  size: number
}) {
  const icon = AppIcon({ entry, size })
  const hasPicture = createBinding(picture, "visible")
  const hasIcon = createBinding(icon, "visible")
  return (
    <box
      class="notification-artwork"
      valign={Gtk.Align.CENTER}
      visible={createComputed(() => hasPicture() || hasIcon())}
      tooltipText={entry((value) => value.app)}
    >
      <box visible={hasPicture((visible) => !visible)}>{icon}</box>
      {picture}
    </box>
  )
}

export function NotificationImage({
  entry,
  notifications,
  size,
}: {
  entry: Accessor<NotificationEntry>
  notifications: Notifications
  size: number
}) {
  const imagePath = createMemo(() => entry().image)
  const version = createMemo(() => entry().sequence)
  const picture = new Gtk.Image({
    pixel_size: size,
    css_classes: ["notification-image"],
    valign: Gtk.Align.START,
  })
  createEffect(() => {
    const path = imagePath()
    // A replacement can change an app-owned image in place. Hover and other
    // presentation updates must not reload the texture or churn its cache hold.
    version()
    if (!path) {
      picture.visible = false
      picture.paintable = null
      return
    }
    const release = notifications.retainImage(path)
    onCleanup(release)
    try {
      const file = path.startsWith("file:")
        ? Gio.File.new_for_uri(path)
        : Gio.File.new_for_path(path)
      const local = file.get_path()
      if (!local) throw new Error("Notification images must be local files")
      const scaledSize = size * picture.get_scale_factor()
      const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(local, scaledSize, scaledSize, true)
      picture.paintable = Gdk.Texture.new_for_pixbuf(pixbuf)
      picture.visible = true
    } catch {
      picture.paintable = null
      picture.visible = false
    }
  })
  return picture
}
