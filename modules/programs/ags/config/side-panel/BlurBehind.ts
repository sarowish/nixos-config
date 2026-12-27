import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { rect } from "./still"

// GTK asks the compositor for blur when a window blurs what is behind it by at least this much.
const radius = 20

/**
 * Asks the compositor to blur what is behind the child, in the shape of a rounded rectangle.
 *
 * GTK takes the request back while the window's opacity is below 1. A window that fades therefore
 * leaves nothing behind, unlike with a blur from the compositor's own rules, which stays until the
 * window is gone. The style property `backdrop-filter` does the same for a widget, but then GTK
 * searches everything in that widget for more blur in every frame, which takes longer than
 * drawing the panel itself.
 */
export const BlurBehind = GObject.registerClass(
  class BlurBehind extends Gtk.Widget {
    private child!: Gtk.Widget
    private cornerRadius = 0

    setup(child: Gtk.Widget, cornerRadius: number) {
      this.child = child
      this.cornerRadius = cornerRadius
      this.layout_manager = new Gtk.BinLayout()
      child.set_parent(this)
    }

    teardown() {
      this.child.unparent()
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const area = rect(0, 0, this.get_width(), this.get_height())
      snapshot.push_copy()
      snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(area, this.cornerRadius))
      snapshot.push_blur(radius)
      snapshot.append_paste(area, 0)
      for (let pushed = 0; pushed < 3; pushed++) snapshot.pop()
      this.snapshot_child(this.child, snapshot)
    }
  },
)
