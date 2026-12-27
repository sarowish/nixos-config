import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { between, easeOut, mix } from "../side-panel/easing"
import { Motion } from "../side-panel/Motion"
import { drawStill, point, type Still } from "../side-panel/still"
import { CardPicture } from "../widgets/PopupFrame"
import { arrivingMs } from "../widgets/popup-motion"
import { changingMs, leavingMs, slotFrame, type SlotFrame } from "./popup-motion"

/** A popup as it was last drawn, to change it into the next one. */
export type Departure = { still: Still; height: number; frame: SlotFrame }

/** One place in the stack of popups. It moves its card in and out, and holds the gap below it. */
export const PopupSlot = GObject.registerClass(
  class PopupSlot extends Gtk.Widget {
    private card!: Gtk.Widget
    private picture!: CardPicture
    private onResize!: () => void
    // The popup that this one takes the place of.
    private previous: Departure | null = null
    private pushing = false
    private gap = 0
    private width = 0
    private started = false
    private departing = false
    private arrived = 0
    private left = 0
    private changed = 0
    private still: Still | null = null
    private arriving = new Motion(this, (ms) => {
      this.arrived = ms
      this.refresh()
    })
    private leaving = new Motion(this, (ms, done) => {
      this.left = ms
      if (done && ms === 0) this.still = null
      this.refresh()
    })
    private changing = new Motion(this, (ms, done) => {
      this.changed = ms
      if (done) this.previous = null
      this.refresh()
    })

    setup(
      card: Gtk.Widget,
      {
        previous,
        pushing,
        onResize,
      }: { previous: Departure | null; pushing: boolean; onResize: () => void },
    ) {
      this.card = card
      this.picture = new CardPicture(card)
      this.previous = previous
      this.pushing = pushing
      this.onResize = onResize
      if (previous) this.arrived = arrivingMs
      card.set_parent(this)
    }

    set_gap(gap: number) {
      if (this.gap === gap) return
      this.gap = gap
      this.queue_resize()
    }

    /** Fades the card out as it was last drawn, whatever happens to it from here on. */
    leave() {
      if (this.departing) return
      this.departing = true
      this.arriving.stop()
      this.still = this.picture.take()
      this.can_target = false
      this.leaving.turn(leavingMs)
    }

    /** Brings a card back that was leaving. */
    revive() {
      if (!this.departing) return
      this.departing = false
      this.can_target = true
      this.leaving.turn(0)
      if (this.started && this.arrived < arrivingMs) this.arriving.turn(arrivingMs)
    }

    depart(): Departure | null {
      const still = this.still ?? this.picture.take()
      return still && { still, height: this.picture.height, frame: this.frame() }
    }

    teardown() {
      for (const motion of [this.arriving, this.leaving, this.changing]) motion.stop()
      this.still = this.previous = null
      this.picture.release()
      this.card.unparent()
    }

    private frame() {
      const frame = slotFrame(this.arrived, this.left, {
        pushing: this.pushing,
        // Only a popup with others below it has a gap. The last one keeps its room, because the
        // window would cut it off as it shrinks.
        closing: this.gap > 0,
      })
      if (!this.previous) return frame
      // The previous popup may already have given up some of its room.
      return { ...frame, room: mix(this.previous.frame.room, frame.room, this.change()) }
    }

    /** How far the previous popup has changed into this one, from 0 to 1. */
    private change() {
      return easeOut(between(this.changed, 0, changingMs))
    }

    private refresh() {
      this.queue_resize()
      this.queue_draw()
      this.onResize()
    }

    private place({ scale }: SlotFrame) {
      // The top right corner stays in place.
      return new Gsk.Transform()
        .translate(point(this.width, 0))!
        .scale(scale, scale)!
        .translate(point(-this.width, 0))
    }

    vfunc_map() {
      super.vfunc_map()
      if (this.started) return
      this.started = true
      if (this.previous) this.changing.run(0, changingMs)
      else this.arriving.run(0, arrivingMs)
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
      const horizontal = orientation === Gtk.Orientation.HORIZONTAL
      // The slot is lower than its card while it takes up its place.
      const [min, natural] = this.card.measure(orientation, horizontal ? -1 : forSize)
      if (horizontal) return [min, natural, -1, -1]
      // A taller popup keeps its room until it has gone.
      const height = Math.max(natural, this.previous?.height ?? 0)
      const size = Math.round((height + this.gap) * this.frame().room)
      return [size, size, -1, -1]
    }

    vfunc_size_allocate(width: number) {
      this.width = width
      const [, height] = this.card.measure(Gtk.Orientation.VERTICAL, width)
      this.picture.width = width
      this.picture.height = height
      this.card.allocate(width, height, -1, this.place(this.frame()))
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const frame = this.frame()
      if (this.still) this.draw(snapshot, this.still, frame, frame.opacity)
      else {
        snapshot.push_opacity(frame.opacity)
        this.snapshot_child(this.card, snapshot)
        snapshot.pop()
      }
      if (!this.previous) return
      const { still, frame: last } = this.previous
      this.draw(snapshot, still, last, last.opacity * (1 - this.change()))
    }

    private draw(snapshot: Gtk.Snapshot, still: Still, frame: SlotFrame, opacity: number) {
      snapshot.save()
      snapshot.transform(this.place(frame))
      drawStill(snapshot, still, opacity)
      snapshot.restore()
    }

    vfunc_focus(direction: Gtk.DirectionType) {
      return this.card.child_focus(direction)
    }
  },
)
