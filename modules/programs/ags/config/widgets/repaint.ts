import { onCleanup } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import type Cairo from "cairo"

// Hinted glyph ink can extend beyond GTK's partial repaint bounds. Enlarge the
// next render for this widget's surface before GtkNative handles the signal.
export function repaintOnChange(widget: Gtk.Widget) {
  let pending = false
  const signal = GObject.signal_lookup("render", Gdk.Surface.$gtype)
  const hook = GObject.signal_add_emission_hook(signal, 0, (_hint, values) => {
    const [surface, region] = values as [Gdk.Surface, Cairo.Region]
    if (pending && surface === widget.get_native()?.get_surface()) {
      region.unionRectangle({
        x: 0,
        y: 0,
        width: surface.get_width(),
        height: surface.get_height(),
      })
      pending = false
    }
    return true
  })
  onCleanup(() => GObject.signal_remove_emission_hook(signal, hook))
  return () => {
    if (!widget.get_mapped() || pending) return
    pending = true
    widget.queue_draw()
  }
}
