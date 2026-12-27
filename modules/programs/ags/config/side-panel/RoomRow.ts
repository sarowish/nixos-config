import { onCleanup, createEffect, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import GObject from "gi://GObject?version=2.0"
import { heightAround } from "./AnimatedHeight"
import { between, glide } from "./easing"
import { Motion } from "./Motion"
import { point, rect } from "./still"

const arrivingMs = 190
const leavingMs = 170

/** How a row looks at one moment: how much of its height it takes, and where its child is. */
type RowFrame = { room: number; shown: number; x: number; y: number }

function arrivingFrame(ms: number): RowFrame {
  const shown = between(ms, 50, 170)
  return { room: glide(between(ms, 0, arrivingMs)), shown, x: 0, y: (shown - 1) * 6 }
}

function leavingFrame(ms: number, slide: number): RowFrame {
  const shown = 1 - between(ms, 0, 75)
  return { room: 1 - glide(between(ms, 25, leavingMs)), shown, x: (1 - shown) * slide, y: 0 }
}

/**
 * A row that opens and closes the space it takes, inside an AnimatedHeight: the rows above it move
 * with the panel's top edge and the rows below stay where they are. The space includes the gap to
 * the next row, so the box around it must not have any spacing.
 */
const RoomRow = GObject.registerClass(
  class RoomRow extends Gtk.Widget {
    private child!: Gtk.Widget
    private gap = 0
    private slide = 0
    private onSettled?: (present: boolean) => void
    private isPresent = true
    // An arrival that waits until the row is on screen.
    private waiting = false
    private change: { arriving: boolean; frame: RowFrame } | null = null
    private motion = new Motion(this, (ms, done) => this.step(ms, done))
    private held: ReturnType<typeof heightAround> = null
    // The child's height when the row was last fully open. A scrolling list can be lower than its
    // natural height, and closing must start from what is on screen.
    private openHeight: number | null = null

    setup({
      child,
      gap,
      slide,
      state,
      onSettled,
    }: {
      child: Gtk.Widget
      gap: number
      slide: number
      state: "present" | "absent" | "arriving"
      /** Called once the row has fully opened or closed. */
      onSettled?: (present: boolean) => void
    }) {
      this.child = child
      this.gap = gap
      this.slide = slide
      this.onSettled = onSettled
      this.isPresent = state !== "absent"
      this.waiting = state === "arriving"
      child.set_child_visible(this.isPresent)
      child.set_parent(this)
    }

    set_present(isPresent: boolean) {
      if (isPresent === this.isPresent) return
      this.isPresent = isPresent
      this.waiting = false
      this.child.set_child_visible(true)
      this.child.can_target = isPresent
      const end = (arriving: boolean) => (arriving ? arrivingMs : leavingMs)
      if (this.change) {
        // Changing its mind halfway retraces the same steps.
        const { arriving } = this.change
        this.motion.turn(arriving === isPresent ? end(arriving) : 0)
      } else this.start(isPresent)
    }

    private start(arriving: boolean) {
      this.change = { arriving, frame: arriving ? arrivingFrame(0) : leavingFrame(0, this.slide) }
      this.held = heightAround(this)
      this.held?.hold()
      this.motion.run(0, arriving ? arrivingMs : leavingMs)
    }

    private step(ms: number, done: boolean) {
      if (!this.change) return
      const { arriving } = this.change
      this.change.frame = arriving ? arrivingFrame(ms) : leavingFrame(ms, this.slide)
      if (done) {
        this.change = null
        this.child.set_child_visible(this.isPresent)
      }
      this.queue_resize()
      this.queue_draw()
      this.held?.follow()
      if (!done) return
      this.release()
      // The owner may take the row out of its list, which GTK doesn't allow while hiding it.
      const settled = this.isPresent
      GLib.idle_add(GLib.PRIORITY_HIGH, () => {
        if (settled === this.isPresent && !this.change) this.onSettled?.(settled)
        return GLib.SOURCE_REMOVE
      })
    }

    private release() {
      this.held?.release()
      this.held = null
    }

    teardown() {
      this.motion.stop()
      this.onSettled = undefined
      this.change = null
      this.release()
      this.child.unparent()
    }

    vfunc_map() {
      super.vfunc_map()
      if (!this.waiting) return
      this.waiting = false
      this.start(true)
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
      const vertical = orientation === Gtk.Orientation.VERTICAL
      if (vertical && !this.change && (!this.isPresent || this.waiting)) return [0, 0, -1, -1]
      const [minimum, natural] = this.child.measure(orientation, forSize)
      if (!vertical) return [minimum, natural, -1, -1]
      if (this.change) {
        const room = Math.round((this.movingHeight(natural) + this.gap) * this.change.frame.room)
        return [Math.min(room, minimum), room, -1, -1]
      }
      return [minimum + this.gap, natural + this.gap, -1, -1]
    }

    private movingHeight(natural: number) {
      return this.change?.arriving ? natural : (this.openHeight ?? natural)
    }

    vfunc_size_allocate(width: number, height: number) {
      if (!this.change && !this.isPresent) return
      const [minimum, natural] = this.child.measure(Gtk.Orientation.VERTICAL, width)
      // While the row opens or closes, the child keeps its height and the row shows a part of it.
      if (!this.change) this.openHeight = Math.max(minimum, height - this.gap)
      const childHeight = this.change ? this.movingHeight(natural) : this.openHeight!
      this.child.allocate(width, Math.max(minimum, childHeight), -1, null)
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (!this.change) {
        if (this.isPresent) this.snapshot_child(this.child, snapshot)
        return
      }
      const { frame } = this.change
      if (frame.shown <= 0) return
      snapshot.push_clip(rect(0, 0, this.get_width() + frame.x, this.get_height()))
      snapshot.translate(point(frame.x, frame.y))
      snapshot.push_opacity(frame.shown)
      this.snapshot_child(this.child, snapshot)
      snapshot.pop()
      snapshot.pop()
    }
  },
)

/** Puts a widget in a row that opens when it becomes present and closes when it no longer is. */
export function createRoomRow(
  child: Gtk.Widget,
  {
    gap,
    present,
    arriving = false,
    slide = 14,
    onSettled,
  }: {
    /** The space to the next row. */
    gap: number
    present: Accessor<boolean>
    /** Whether a row that starts out present opens on screen instead of being there at once. */
    arriving?: boolean
    /** How far the child slides to the right while the row closes. */
    slide?: number
    onSettled?: (present: boolean) => void
  },
) {
  const row = new RoomRow()
  const state = !present.peek() ? "absent" : arriving ? "arriving" : "present"
  row.setup({ child, gap, slide, state, onSettled })
  createEffect(() => row.set_present(present()))
  onCleanup(() => row.teardown())
  return row
}
