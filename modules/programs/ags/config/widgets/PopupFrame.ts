import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import type { Growth, PopupFrame as Frame } from "./popup-motion"
import { drawStill, point, rect, renderStill, type Still } from "../side-panel/still"

/**
 * The empty space around a popup's card, which holds its shadow. It has to fit the shadow in
 * `styles/_soft.scss`.
 */
export const shadowRoom = { x: 40, top: 30, bottom: 50 }

/**
 * Follows a card all the time, so that a picture of it as it was last drawn is still there after a
 * change that hasn't been drawn yet.
 */
export class CardPicture {
  // The card's size with its padding, which its own width and height leave out.
  width = 0
  height = 0
  private paintable: Gtk.WidgetPaintable

  constructor(private card: Gtk.Widget) {
    this.paintable = new Gtk.WidgetPaintable({ widget: card })
  }

  /** The card with its shadow. The card's corner is at 0, 0. */
  take() {
    const { x, top, bottom } = shadowRoom
    const snapshot = new Gtk.Snapshot()
    this.paintable.get_current_image().snapshot(snapshot, this.width, this.height)
    const node = snapshot.to_node()
    return renderStill(
      this.card,
      // The paintable's clip around the card would cut the shadow off.
      node instanceof Gsk.ClipNode ? node.get_child() : node,
      rect(-x, -top, this.width + 2 * x, this.height + top + bottom),
    )
  }

  release() {
    this.paintable.widget = null
  }
}

/** Surrounds a card with room for its shadow, and grows or shrinks it from an edge, a corner
 * or its centre. */
export const PopupFrame = GObject.registerClass(
  class PopupFrame extends Gtk.Widget {
    private card!: Gtk.Widget
    private picture!: CardPicture
    private origin: Growth["origin"] = "bottom"
    private frame: Frame = { scale: 1, drop: 0, opacity: 1, reach: 1 }
    private still: Still | null = null

    setup(card: Gtk.Widget) {
      this.card = card
      this.picture = new CardPicture(card)
      card.set_parent(this)
    }

    show_frame(frame: Frame, origin: Growth["origin"]) {
      const { scale, drop, opacity } = this.frame
      const same = frame.scale === scale && frame.drop === drop && frame.opacity === opacity
      if (same && origin === this.origin) return
      this.frame = frame
      this.origin = origin
      this.opacity = frame.opacity
      this.queue_allocate()
    }

    /** Keeps showing the card as it was last drawn, whatever happens to it from here on. */
    freeze() {
      this.still = this.picture.take()
    }

    thaw() {
      this.still = null
      this.queue_draw()
    }

    teardown() {
      this.still = null
      this.picture.release()
      this.card.unparent()
    }

    private place() {
      const { scale, drop } = this.frame
      const { width, height } = this.picture
      const { x, y } = {
        top: { x: width / 2, y: 0 },
        center: { x: width / 2, y: height / 2 },
        bottom: { x: width / 2, y: height },
        "bottom right": { x: width, y: height },
      }[this.origin]
      return new Gsk.Transform()
        .translate(point(shadowRoom.x + x, shadowRoom.top + y + drop))!
        .scale(scale, scale)!
        .translate(point(-x, -y))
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
      this.picture.width = Math.max(0, width - 2 * x)
      this.picture.height = Math.max(0, height - top - bottom)
      this.card.allocate(this.picture.width, this.picture.height, -1, this.place())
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
