import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import type { PopupFrame as Frame } from "./popup-motion"
import { drawStill, point, rect, renderStill, type Still } from "../side-panel/still"

/**
 * The empty space around a popup's card, which holds its shadow. It has to fit the shadow in
 * `styles/_soft.scss`.
 */
export const shadowRoom = { x: 40, top: 30, bottom: 50 }

/** Surrounds a card with room for its shadow, and grows or shrinks it from its bottom edge. */
export const PopupFrame = GObject.registerClass(
  class PopupFrame extends Gtk.Widget {
    private card!: Gtk.Widget
    // The card's size with its padding, which its own width and height leave out.
    private size = { width: 0, height: 0 }
    private frame: Frame = { scale: 1, drop: 0, opacity: 1, reach: 1 }
    private still: Still | null = null
    // Follows the card all the time, so that its last picture is still there after a change that
    // hasn't been drawn yet.
    private picture = new Gtk.WidgetPaintable()

    setup(card: Gtk.Widget) {
      this.card = card
      this.picture.widget = card
      card.set_parent(this)
    }

    show_frame(frame: Frame) {
      const { scale, drop, opacity } = this.frame
      if (frame.scale === scale && frame.drop === drop && frame.opacity === opacity) return
      this.frame = frame
      this.opacity = frame.opacity
      this.queue_allocate()
    }

    /** Keeps showing the card as it was last drawn, whatever happens to it from here on. */
    freeze() {
      const { width, height } = this.size
      const { x, top, bottom } = shadowRoom
      const snapshot = new Gtk.Snapshot()
      this.picture.get_current_image().snapshot(snapshot, width, height)
      const node = snapshot.to_node()
      this.still = renderStill(
        this.card,
        // The paintable's clip around the card would cut the shadow off.
        node instanceof Gsk.ClipNode ? node.get_child() : node,
        rect(-x, -top, width + 2 * x, height + top + bottom),
      )
    }

    thaw() {
      this.still = null
      this.queue_draw()
    }

    teardown() {
      this.still = null
      this.picture.widget = null
      this.card.unparent()
    }

    private place() {
      const { scale, drop } = this.frame
      const { width, height } = this.size
      return new Gsk.Transform()
        .translate(point(shadowRoom.x + width / 2, shadowRoom.top + height + drop))!
        .scale(scale, scale)!
        .translate(point(-width / 2, -height))
    }

    vfunc_get_request_mode() {
      return this.card.get_request_mode()
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
      const { x, top, bottom } = shadowRoom
      const horizontal = orientation === Gtk.Orientation.HORIZONTAL
      const room = horizontal ? 2 * x : top + bottom
      const across = horizontal ? top + bottom : 2 * x
      const [min, natural] = this.card.measure(orientation, forSize < 0 ? -1 : forSize - across)
      return [min + room, natural + room, -1, -1]
    }

    vfunc_size_allocate(width: number, height: number) {
      const { x, top, bottom } = shadowRoom
      this.size = {
        width: Math.max(0, width - 2 * x),
        height: Math.max(0, height - top - bottom),
      }
      this.card.allocate(this.size.width, this.size.height, -1, this.place())
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (!this.still) {
        this.snapshot_child(this.card, snapshot)
        return
      }
      snapshot.save()
      snapshot.transform(this.place())
      drawStill(snapshot, this.still)
      snapshot.restore()
    }

    vfunc_focus(direction: Gtk.DirectionType) {
      return this.card.child_focus(direction)
    }
  },
)
