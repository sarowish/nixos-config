import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import { rect } from "../side-panel/still"

// The radius of `.track` in style.scss.
const radius = 18

/**
 * Shows only the lowest `level` pixels of its child, with round corners at the top. Whatever is
 * around it has to round the corners at the bottom.
 */
export const FillLayer = GObject.registerClass(
  class FillLayer extends Gtk.Widget {
    private child!: Gtk.Widget
    private level = 0

    setup(child: Gtk.Widget) {
      this.child = child
      child.set_parent(this)
    }

    set_level(level: number) {
      if (this.level === level) return
      this.level = level
      this.queue_draw()
    }

    teardown() {
      this.child.unparent()
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number) {
      return this.child.measure(orientation, forSize)
    }

    vfunc_size_allocate(width: number, height: number, baseline: number) {
      this.child.allocate(width, height, baseline, null)
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (this.level <= 0) return
      const width = this.get_width()
      const height = this.get_height()
      // A low level is flat, because the corners at the bottom already narrow it.
      const top = Math.max(0, Math.min(radius, this.level - radius))
      const corner = new Graphene.Size().init(top, top)
      const square = new Graphene.Size().init(0, 0)
      const area = rect(0, height - this.level, width, this.level)
      snapshot.push_rounded_clip(new Gsk.RoundedRect().init(area, corner, corner, square, square))
      this.snapshot_child(this.child, snapshot)
      snapshot.pop()
    }
  },
)
