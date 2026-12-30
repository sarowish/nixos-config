import { Gdk, Gtk } from "ags/gtk4"
import GdkPixbuf from "gi://GdkPixbuf?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import { coverColors, strongestColor } from "./strongest-color"
import type { PixelImage } from "./wallpaper-colors"

// A small copy has the same colours without their noise. Its proportions don't matter.
const size = 64

function smallCopy(pixbuf: GdkPixbuf.Pixbuf): PixelImage {
  const small = pixbuf.scale_simple(size, size, GdkPixbuf.InterpType.BILINEAR)!
  return {
    width: size,
    height: size,
    rowstride: small.get_rowstride(),
    channels: small.get_n_channels(),
    pixels: small.get_pixels(),
  }
}

/** The colour that stands out the most in a picture, as hex. */
export const pixbufColor = (pixbuf: GdkPixbuf.Pixbuf) => strongestColor(smallCopy(pixbuf))

/** The colour that stands out the most in a cover and the one of its dark parts, as hex. */
export const pixbufCoverColors = (pixbuf: GdkPixbuf.Pixbuf) => coverColors(smallCopy(pixbuf))

const grey = new Gdk.RGBA({ red: 0.5, green: 0.5, blue: 0.5, alpha: 1 })

/**
 * The colour that stands out the most in an icon, as hex, or null for an empty one. A symbolic icon
 * gives a grey, since it has no colours of its own.
 */
export function iconColor(icon: Gtk.IconPaintable) {
  const snapshot = new Gtk.Snapshot()
  // Only symbolic icons use these colours, for their main colour and the ones for states.
  icon.snapshot_symbolic(snapshot, size, size, [grey, grey, grey, grey, grey])
  const node = snapshot.to_node()
  if (!node) return null
  // Draws without a window, since the icon may belong to one that isn't there yet.
  const renderer = new Gsk.CairoRenderer()
  renderer.realize_for_display(Gdk.Display.get_default()!)
  const texture = renderer.render_texture(node, new Graphene.Rect().init(0, 0, size, size))
  renderer.unrealize()
  const downloader = Gdk.TextureDownloader.new(texture)
  downloader.set_format(Gdk.MemoryFormat.R8G8B8A8)
  const [bytes, rowstride] = downloader.download_bytes()
  return strongestColor({
    width: size,
    height: size,
    rowstride,
    channels: 4,
    pixels: bytes.get_data()!,
  })
}
