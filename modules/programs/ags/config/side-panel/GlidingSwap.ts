import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { heightAround } from "./AnimatedHeight"
import { between, glide, mix } from "./easing"
import { Motion } from "./Motion"
import { point, rect } from "./still"

const openingMs = 200
const closingMs = 170

/**
 * How the swap looks at one moment. The height grows from the first child's to the second's, and
 * the second child starts `rise` pixels below its place.
 */
type SwapFrame = { growth: number; first: number; second: number; rise: number }

const openingFrame = (ms: number): SwapFrame => ({
  growth: glide(between(ms, 0, openingMs)),
  first: 1 - between(ms, 0, 75),
  second: between(ms, 55, 190),
  rise: 8,
})
const closingFrame = (ms: number): SwapFrame => ({
  growth: 1 - glide(between(ms, 0, closingMs)),
  first: between(ms, 50, closingMs),
  second: 1 - between(ms, 0, 65),
  rise: 0,
})

/**
 * Shows one of two children at the bottom of the panel. Swapping them changes this widget's own
 * height bit by bit, inside an AnimatedHeight, so whatever is above it moves along smoothly.
 */
export const GlidingSwap = GObject.registerClass(
  class GlidingSwap extends Gtk.Widget {
    private first!: Gtk.Widget
    private second!: Gtk.Widget
    private secondShown = false
    private change: { opening: boolean; frame: SwapFrame } | null = null
    private motion = new Motion(this, (ms, done) => this.step(ms, done))

    setup(first: Gtk.Widget, second: Gtk.Widget) {
      this.first = first
      this.second = second
      second.set_child_visible(false)
      first.set_parent(this)
      second.set_parent(this)
    }

    private get shown() {
      return this.secondShown ? this.second : this.first
    }

    private get hidden() {
      return this.secondShown ? this.first : this.second
    }

    show_second(secondShown: boolean) {
      if (secondShown === this.secondShown) return
      this.secondShown = secondShown
      this.shown.set_child_visible(true)
      this.shown.can_target = true
      this.hidden.can_target = false
      const end = (opening: boolean) => (opening ? openingMs : closingMs)
      if (this.change) {
        // Going back halfway retraces the same steps.
        const { opening } = this.change
        this.motion.turn(opening === secondShown ? end(opening) : 0)
        return
      }
      this.change = {
        opening: secondShown,
        frame: secondShown ? openingFrame(0) : closingFrame(0),
      }
      heightAround(this)?.hold()
      this.motion.run(0, end(secondShown))
    }

    private step(ms: number, done: boolean) {
      if (!this.change) return
      const { opening } = this.change
      this.change.frame = opening ? openingFrame(ms) : closingFrame(ms)
      if (done) {
        this.change = null
        this.hidden.set_child_visible(false)
      }
      this.queue_resize()
      this.queue_draw()
      const height = heightAround(this)
      height?.follow()
      if (done) height?.release()
    }

    teardown() {
      this.motion.stop()
      for (const child of [this.first, this.second]) child.unparent()
    }

    vfunc_unmap() {
      if (this.change) {
        this.motion.stop()
        this.step(0, true)
      }
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
      const first = this.first.measure(orientation, forSize)
      const second = this.second.measure(orientation, forSize)
      // The wider of the two decides the width, so swapping them never changes it.
      if (orientation === Gtk.Orientation.HORIZONTAL)
        return [Math.max(first[0], second[0]), Math.max(first[1], second[1]), -1, -1]
      if (!this.change) {
        const [minimum, natural] = this.secondShown ? second : first
        return [minimum, natural, -1, -1]
      }
      const height = Math.round(mix(first[1], second[1], this.change.frame.growth))
      return [height, height, -1, -1]
    }

    vfunc_size_allocate(width: number, height: number) {
      if (!this.change) {
        this.shown.allocate(width, height, -1, null)
        return
      }
      const natural = (child: Gtk.Widget) => child.measure(Gtk.Orientation.VERTICAL, width)[1]
      const firstHeight = natural(this.first)
      // The first child stays on the bottom edge; the second one comes up with the top edge.
      this.first.allocate(
        width,
        firstHeight,
        -1,
        new Gsk.Transform().translate(point(0, height - firstHeight)),
      )
      this.second.allocate(width, natural(this.second), -1, null)
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (!this.change) {
        this.snapshot_child(this.shown, snapshot)
        return
      }
      const { frame } = this.change
      const draw = (child: Gtk.Widget, opacity: number, drop: number) => {
        if (opacity <= 0) return
        snapshot.save()
        snapshot.translate(point(0, drop))
        snapshot.push_opacity(opacity)
        this.snapshot_child(child, snapshot)
        snapshot.pop()
        snapshot.restore()
      }
      snapshot.push_clip(rect(0, 0, this.get_width(), this.get_height()))
      draw(this.first, frame.first, (1 - frame.first) * 6)
      draw(this.second, frame.second, (1 - frame.second) * frame.rise)
      snapshot.pop()
    }
  },
)
