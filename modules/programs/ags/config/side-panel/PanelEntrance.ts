import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { Motion } from "./Motion"
import { arrivingMs, leavingMs, panelFrame, type PanelFrame } from "./panel-arrival"
import type { PanelPage } from "./PanelPages"
import { point } from "./still"

/**
 * Gives the panel its size while it opens and closes. The child always has its full size and stays
 * in the bottom right corner, so nothing in it is laid out again on the way.
 */
export const PanelEntrance = GObject.registerClass(
  class PanelEntrance extends Gtk.Widget {
    private child!: Gtk.Widget
    private onFrame!: (frame: PanelFrame) => void
    private onSettled!: (open: boolean) => void
    private fullWidth = 0
    // The page that decides how the panel moves, from when it opens until it has closed.
    private page: PanelPage = "controls"
    private arrived = 0
    private left = 0
    private frame = panelFrame("controls", 0, 0, 0)
    private arriving = new Motion(this, (ms, done) => {
      this.arrived = ms
      this.show_frame()
      if (done) this.onSettled(true)
    })
    private leaving = new Motion(this, (ms, done) => {
      this.left = ms
      this.show_frame()
      if (!done) return
      if (ms > 0) this.onSettled(false)
      // Opened again while it was closing: go on from what had arrived.
      else this.arriving.run(this.arrived, arrivingMs[this.page])
    })

    setup({
      child,
      onFrame,
      onSettled,
    }: {
      child: Gtk.Widget
      onFrame: (frame: PanelFrame) => void
      /** Called once the panel has fully opened or closed. */
      onSettled: (open: boolean) => void
    }) {
      this.child = child
      this.onFrame = onFrame
      this.onSettled = onSettled
      child.set_parent(this)
    }

    /** Sets the width of the open panel and its page. Call this before the panel is shown. */
    prepare(width: number, page: PanelPage) {
      this.fullWidth = width
      // A panel that is still closing comes back the way it was leaving.
      if (this.arrived === 0) this.page = page
      this.show_frame()
    }

    arrive() {
      if (this.left > 0) this.leaving.turn(0)
      else this.arriving.run(this.arrived, arrivingMs[this.page])
    }

    leave(page: PanelPage) {
      this.arriving.stop()
      if (this.frame.settled) {
        this.page = page
        this.arrived = arrivingMs[page]
      }
      this.leaving.run(this.left, leavingMs)
    }

    private show_frame() {
      this.frame = panelFrame(this.page, this.arrived, this.left, this.fullWidth)
      this.queue_resize()
      this.onFrame(this.frame)
    }

    teardown() {
      this.arriving.stop()
      this.leaving.stop()
      this.child.unparent()
    }

    vfunc_unmap() {
      this.arriving.stop()
      this.leaving.stop()
      this.arrived = this.left = 0
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      const { width, scale } = this.frame
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const scaled = Math.round(width * scale.x)
        return [scaled, scaled, -1, -1]
      }
      const height = Math.round(this.childHeight() * scale.y)
      return [height, height, -1, -1]
    }

    vfunc_size_allocate(width: number, height: number) {
      const { x, y } = this.frame.scale
      const childHeight = y === 1 ? height : this.childHeight()
      const place = new Gsk.Transform()
        .translate(point(width - this.fullWidth * x, height - childHeight * y))!
        .scale(x, y)
      this.child.allocate(this.fullWidth, childHeight, -1, place)
    }

    private childHeight() {
      return this.child.measure(Gtk.Orientation.VERTICAL, this.fullWidth)[1]
    }
  },
)
