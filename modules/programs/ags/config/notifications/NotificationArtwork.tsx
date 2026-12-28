import {
  createComputed,
  createEffect,
  createMemo,
  createState,
  onCleanup,
  type Accessor,
} from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GioUnix from "gi://GioUnix?version=2.0"
import GdkPixbuf from "gi://GdkPixbuf?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import type { Notifications } from "../services/notifications"
import type { NotificationEntry } from "../services/notification-state"
import { iconColor, pixbufColor } from "../services/image-color"
import { rect } from "../side-panel/still"
import { cardColor } from "./card-color"

const iconTheme = () => Gtk.IconTheme.get_for_display(Gdk.Display.get_default()!)

function parseIcon(name: string) {
  try {
    return name ? Gio.Icon.new_for_string(name) : null
  } catch {
    return null
  }
}

function desktopIcon(desktop: string) {
  if (!desktop) return null
  const id = desktop.endsWith(".desktop") ? desktop : `${desktop}.desktop`
  return GioUnix.DesktopAppInfo.new(id)?.get_icon() ?? null
}

function exists(icon: Gio.Icon) {
  return icon instanceof Gio.FileIcon
    ? icon.get_file().query_exists(null)
    : iconTheme().has_gicon(icon)
}

/** The icon that the sender supplies, or else the one of its desktop entry. */
export function appIcon(entry: Accessor<NotificationEntry>) {
  const name = createMemo(() => entry().icon)
  const desktop = createMemo(() => entry().desktopEntry)
  return createMemo(
    () => [parseIcon(name()), desktopIcon(desktop())].find((icon) => icon && exists(icon)) ?? null,
  )
}

/** The app's icon on a tile, for the history. There is no tile for an app without an icon. */
export function AppIcon({ entry }: { entry: Accessor<NotificationEntry> }) {
  const icon = appIcon(entry)
  return (
    <box
      class="notification-group-icon"
      hexpand={false}
      valign={Gtk.Align.START}
      visible={icon((value) => value !== null)}
    >
      <Gtk.Image
        gicon={icon((value) => value!)}
        pixelSize={24}
        hexpand
        halign={Gtk.Align.CENTER}
        valign={Gtk.Align.CENTER}
      />
    </box>
  ) as Gtk.Widget
}

/** The picture that comes with a notification, or null. `size` is the length of its longer side. */
export function createPicture({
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
  const [picture, setPicture] = createState<GdkPixbuf.Pixbuf | null>(null)
  createEffect(() => {
    const path = imagePath()
    // A replacement can change an app-owned image in place. Hover and other
    // presentation updates must not reload the texture or churn its cache hold.
    version()
    if (!path) {
      setPicture(null)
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
      const monitors = Gdk.Display.get_default()!.get_monitors()
      let scale = 1
      for (let index = 0; index < monitors.get_n_items(); index++)
        scale = Math.max(scale, (monitors.get_item(index) as Gdk.Monitor).get_scale())
      const pixels = Math.ceil(size * scale)
      setPicture(GdkPixbuf.Pixbuf.new_from_file_at_scale(local, pixels, pixels, true))
    } catch {
      setPicture(null)
    }
  })
  return picture
}

/** A picture with round corners that follow its own shape. */
function roundedPicture(pixbuf: GdkPixbuf.Pixbuf, size: number) {
  const scale = size / Math.max(pixbuf.width, pixbuf.height)
  const width = pixbuf.width * scale
  const height = pixbuf.height * scale
  const radius = Math.min(16, Math.min(width, height) * 0.24)
  const bounds = rect(0, 0, width, height)
  const snapshot = new Gtk.Snapshot()
  snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, radius))
  snapshot.append_texture(Gdk.Texture.new_for_pixbuf(pixbuf), bounds)
  snapshot.pop()
  return snapshot.to_paintable(new Graphene.Size().init(width, height))
}

export function NotificationImage({
  picture,
  size,
  rounded = false,
}: {
  picture: Accessor<GdkPixbuf.Pixbuf | null>
  size: number
  rounded?: boolean
}) {
  const image = new Gtk.Image({
    pixel_size: size,
    css_classes: ["notification-image"],
    valign: Gtk.Align.START,
  })
  createEffect(() => {
    const pixbuf = picture()
    image.paintable =
      pixbuf && (rounded ? roundedPicture(pixbuf, size) : Gdk.Texture.new_for_pixbuf(pixbuf))
    image.visible = pixbuf !== null
  })
  return image
}

/** The colour of a notification's card, as hex, or null for the accent. */
export function createCardColor(
  icon: Accessor<Gio.Icon | null>,
  picture: Accessor<GdkPixbuf.Pixbuf | null>,
) {
  const fromIcon = createMemo(() => {
    const gicon = icon()
    if (!gicon) return undefined
    return iconColor(
      iconTheme().lookup_by_gicon(gicon, 64, 1, Gtk.TextDirection.NONE, 0 as Gtk.IconLookupFlags),
    )
  })
  const fromPicture = createMemo(() => {
    const pixbuf = picture()
    return pixbuf && pixbufColor(pixbuf)
  })
  return createMemo(() => cardColor(fromIcon(), fromPicture()))
}

const pictureSize = 88
const badgeInset = 4

/** The picture of a popup with the app's icon on its corner, or the icon alone on a tinted tile. */
export function PopupArtwork({
  entry,
  icon,
  picture,
}: {
  entry: Accessor<NotificationEntry>
  icon: Accessor<Gio.Icon | null>
  picture: Accessor<GdkPixbuf.Pixbuf | null>
}) {
  // The badge stays on the corner of a picture that doesn't fill the square.
  const inset = (side: "width" | "height") =>
    picture((pixbuf) => {
      if (!pixbuf) return badgeInset
      const length = (pixbuf[side] / Math.max(pixbuf.width, pixbuf.height)) * pictureSize
      return Math.max(badgeInset, Math.round((pictureSize - length) / 2) - badgeInset)
    })
  return (
    <box
      class="notification-artwork"
      hexpand={false}
      valign={Gtk.Align.START}
      visible={createComputed(() => picture() !== null || icon() !== null)}
      tooltipText={entry((value) => value.app)}
    >
      <box class="notification-icon" visible={picture((pixbuf) => pixbuf === null)}>
        <Gtk.Image
          gicon={icon((value) => value!)}
          pixelSize={40}
          hexpand
          halign={Gtk.Align.CENTER}
          valign={Gtk.Align.CENTER}
        />
      </box>
      <overlay visible={picture((pixbuf) => pixbuf !== null)}>
        {NotificationImage({ picture, size: pictureSize, rounded: true })}
        <box
          $type="overlay"
          class="notification-badge"
          visible={icon((value) => value !== null)}
          halign={Gtk.Align.END}
          valign={Gtk.Align.END}
          marginEnd={inset("width")}
          marginBottom={inset("height")}
        >
          <Gtk.Image gicon={icon((value) => value!)} pixelSize={16} />
        </box>
      </overlay>
    </box>
  ) as Gtk.Widget
}
