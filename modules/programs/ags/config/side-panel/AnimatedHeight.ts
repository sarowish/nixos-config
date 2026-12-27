import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import { easeOut, mix } from "./easing"
import { Motion } from "./Motion"

const durationMs = 220

/**
 * Gives its child the child's natural height, up to a limit, and animates every change while it is
 * on screen. The child is laid out at its final height and stays on the bottom edge, so only the
 * top edge moves.
 *
 * A widget inside that animates its own height calls `hold` first, `follow` after every step and
 * `release` at the end. This then takes over the child's height as it is.
 */
export const AnimatedHeight = GObject.registerClass(
  class AnimatedHeight extends Gtk.Widget {
    private childWidget: Gtk.Widget | null = null
    private onStep?: (height: number) => void
    private contentWidth = 0
    private limit = 0
    private current = 0
    private target = 0
    private from = 0
    private holds = 0
    // Whether this has been laid out since it was last shown. GTK maps a window before measuring it,
    // so being mapped doesn't mean that there is a height on screen to animate from.
    private settled = false
    private motion = new Motion(this, (ms) => {
      this.current = Math.round(mix(this.from, this.target, easeOut(ms / durationMs)))
      this.queue_resize()
      this.onStep?.(this.current)
    })

    setup(child: Gtk.Widget, onStep: (height: number) => void) {
      this.childWidget = child
      this.onStep = onStep
      child.set_parent(this)
    }

    setBounds(width: number, limit: number) {
      this.contentWidth = width
      this.limit = limit
      this.queue_resize()
    }

    hold() {
      this.holds++
    }

    release() {
      this.holds--
    }

    follow() {
      if (!this.childWidget || !this.settled) return
      this.motion.stop()
      this.current = this.target = this.childHeight()
      this.queue_resize()
      this.onStep?.(this.current)
    }

    /** The greatest height this has until the current change is over. */
    tallest() {
      return this.settled ? Math.max(this.current, this.target) : this.childHeight()
    }

    private childHeight() {
      const [minimum] = this.childWidget!.measure(Gtk.Orientation.HORIZONTAL, -1)
      // GTK also asks for the height at other widths; only the real one decides where to go.
      const width = Math.max(minimum, this.contentWidth)
      const [, height] = this.childWidget!.measure(Gtk.Orientation.VERTICAL, width)
      return Math.min(this.limit, height)
    }

    private aim(goal: number) {
      if (!this.settled || this.holds > 0) {
        this.current = this.target = goal
        return
      }
      if (goal === this.target) return
      this.from = this.current
      this.target = goal
      this.motion.run(0, durationMs)
    }

    teardown() {
      this.motion.stop()
      this.childWidget?.unparent()
      this.childWidget = null
    }

    vfunc_unmap() {
      this.motion.stop()
      this.settled = false
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      if (!this.childWidget?.should_layout()) return [0, 0, -1, -1]
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const [minimum, natural] = this.childWidget.measure(Gtk.Orientation.HORIZONTAL, -1)
        return [minimum, natural, -1, -1]
      }
      this.aim(this.childHeight())
      return [this.current, this.current, -1, -1]
    }

    vfunc_size_allocate(width: number, height: number) {
      if (!this.childWidget?.should_layout()) return
      this.settled = true
      const childHeight = Math.max(height, this.target)
      this.childWidget.allocate(
        width,
        childHeight,
        -1,
        new Gsk.Transform().translate(new Graphene.Point().init(0, height - childHeight)),
      )
    }
  },
)

/** The panel's height, for a widget inside it that animates its own. */
export const heightAround = (widget: Gtk.Widget) =>
  widget.get_ancestor(AnimatedHeight.$gtype) as InstanceType<typeof AnimatedHeight> | null
