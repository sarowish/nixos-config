import GdkPixbuf from "gi://GdkPixbuf?version=2.0"
import { strongestColor } from "./strongest-color"

/** The colour that stands out the most in a picture, as hex. */
export function pixbufColor(pixbuf: GdkPixbuf.Pixbuf) {
  // A small copy has the same colours without their noise. Its proportions don't matter.
  const small = pixbuf.scale_simple(64, 64, GdkPixbuf.InterpType.BILINEAR)!
  return strongestColor({
    width: small.get_width(),
    height: small.get_height(),
    rowstride: small.get_rowstride(),
    channels: small.get_n_channels(),
    pixels: small.get_pixels(),
  })
}
