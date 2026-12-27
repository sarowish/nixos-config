import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { point } from "../side-panel/still"

type Day = {
  /** The height of the sun by the minute of the day. It is above 0 while the sun is up. */
  height: (minute: number) => number
  /** The current minute of the day. */
  now: number
}

const dayLength = 1440
const lineWidth = 3
const baseline = 15
const rise = 13
const dotRadius = 4.5
// The free space on either side of the marker, from its centre.
const sunGap = 11
const dotGap = 8

/** Follows the sun while it's up and runs flat at night, with a smooth turn in between. */
const lift = (height: number) => (Math.log(1 + Math.exp(16 * height)) / 16) * rise

/** The minutes at which the sun rises or sets. */
function crossings(height: Day["height"]) {
  const found: number[] = []
  const step = 10
  for (let start = 0; start < dayLength; start += step) {
    const up = height(start) > 0
    if (height(start + step) > 0 === up) continue
    let low = start
    let high = start + step
    while (high - low > 0.1) {
      const middle = (low + high) / 2
      if (height(middle) > 0 === up) low = middle
      else high = middle
    }
    found.push(low)
  }
  return found
}

function withAlpha(color: Gdk.RGBA, alpha: number) {
  const result = color.copy()
  result.alpha *= alpha
  return result
}

/**
 * A line for one day, from midnight to midnight: flat and dim at night, and rising with the sun by
 * day. A sun or, at night, a dot marks the time. Daylight has the widget's own colour. The rest has
 * the text colour of its parent.
 */
export const DayLine = GObject.registerClass(
  class DayLine extends Gtk.Widget {
    private day: Day | null = null
    private inset = 0

    /** `inset` is the space on either side, in which the line doesn't run. */
    setup(inset: number) {
      this.inset = inset
      this.can_target = false
    }

    show_day(day: Day | null) {
      this.day = day
      this.queue_draw()
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      const size = orientation === Gtk.Orientation.VERTICAL ? 26 : 0
      return [size, size, -1, -1]
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const day = this.day
      const length = this.get_width() - 2 * this.inset
      if (!day || length <= 0) return
      const x = (minute: number) => this.inset + (minute / dayLength) * length
      const y = (minute: number) => baseline - lift(day.height(minute))
      const daylight = this.get_color()
      const text = this.get_parent()?.get_color() ?? daylight
      const up = day.height(day.now) > 0

      const gap = ((up ? sunGap : dotGap) / length) * dayLength
      const before = Math.max(0, day.now - gap)
      const after = Math.min(dayLength, day.now + gap)
      const stops = [0, before, after, ...crossings(day.height), dayLength].sort((a, b) => a - b)
      const stroke = new Gsk.Stroke(lineWidth)
      stroke.set_line_cap(Gsk.LineCap.ROUND)
      stroke.set_line_join(Gsk.LineJoin.ROUND)
      for (let index = 1; index < stops.length; index++) {
        const [start, end] = [stops[index - 1], stops[index]]
        const middle = (start + end) / 2
        if (end - start < 1 || (middle > before && middle < after)) continue
        const path = Gsk.PathBuilder.new()
        path.move_to(x(start), y(start))
        for (let minute = start + 10; minute < end; minute += 10) path.line_to(x(minute), y(minute))
        path.line_to(x(end), y(end))
        const color = day.height(middle) > 0 ? daylight : withAlpha(text, 0.2)
        snapshot.append_stroke(path.to_path(), stroke, color)
      }

      const center = point(x(day.now), y(day.now))
      const disc = Gsk.PathBuilder.new()
      disc.add_circle(center, up ? 3 : dotRadius)
      const color = up ? withAlpha(text, 1) : withAlpha(text, 0.58)
      snapshot.append_fill(disc.to_path(), Gsk.FillRule.WINDING, color)
      if (!up) return
      const rays = Gsk.PathBuilder.new()
      for (let ray = 0; ray < 8; ray++) {
        const angle = (ray * Math.PI) / 4
        const [dx, dy] = [Math.cos(angle), Math.sin(angle)]
        rays.move_to(center.x + dx * 5.3, center.y + dy * 5.3)
        rays.line_to(center.x + dx * 6.5, center.y + dy * 6.5)
      }
      const rayStroke = new Gsk.Stroke(1.6)
      rayStroke.set_line_cap(Gsk.LineCap.ROUND)
      snapshot.append_stroke(rays.to_path(), rayStroke, color)
    }
  },
)
