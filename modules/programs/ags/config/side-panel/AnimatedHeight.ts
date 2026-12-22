import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"

const durationUs = 220_000
// A slow frame, such as the first one of a new page, must not skip most of the animation.
const maxFrameStepUs = 24_000

/**
 * Gives its child the child's natural height, up to a limit, and animates every change while it is
 * on screen. The child is laid out at its final height and stays on the bottom edge, so only the
 * top edge moves.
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
    private elapsedUs = 0
    private lastFrame = 0
    private tick: number | undefined
    // Whether this has been laid out since it was last shown. GTK maps a window before measuring it,
    // so being mapped doesn't mean that there is a height on screen to animate from.
    private settled = false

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

    private aim(goal: number) {
      if (!this.settled) {
        this.current = this.target = goal
        return
      }
      if (goal === this.target) return
      this.from = this.current
      this.target = goal
      this.elapsedUs = 0
      this.lastFrame = 0
      this.tick ??= this.add_tick_callback((_widget, clock) => {
        const now = clock.get_frame_time()
        if (this.lastFrame) this.elapsedUs += Math.min(now - this.lastFrame, maxFrameStepUs)
        this.lastFrame = now
        const progress = Gtk.Settings.get_default()?.gtk_enable_animations
          ? Math.min(1, this.elapsedUs / durationUs)
          : 1
        this.current = Math.round(this.from + (this.target - this.from) * (1 - (1 - progress) ** 3))
        this.queue_resize()
        this.onStep?.(this.current)
        if (progress < 1) return true
        this.tick = undefined
        return false
      })
    }

    private stop() {
      if (this.tick !== undefined) this.remove_tick_callback(this.tick)
      this.tick = undefined
    }

    teardown() {
      this.stop()
      this.childWidget?.unparent()
      this.childWidget = null
    }

    vfunc_unmap() {
      this.stop()
      this.settled = false
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      if (!this.childWidget?.should_layout()) return [0, 0, -1, -1]
      const [minimum, natural] = this.childWidget.measure(Gtk.Orientation.HORIZONTAL, -1)
      if (orientation === Gtk.Orientation.HORIZONTAL) return [minimum, natural, -1, -1]
      // GTK also asks for the height at other widths; only the real one decides where to go.
      const width = Math.max(minimum, this.contentWidth)
      const [, height] = this.childWidget.measure(Gtk.Orientation.VERTICAL, width)
      this.aim(Math.min(this.limit, height))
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
