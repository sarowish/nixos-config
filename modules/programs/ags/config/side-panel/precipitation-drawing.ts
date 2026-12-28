import { Gtk } from "ags/gtk4"
import Gsk from "gi://Gsk?version=4.0"
import { stripsOf, type Fall, type Strip } from "./precipitation"
import { skyHeight, type Rgb, type Sky } from "./sky"
import { disc, rgba } from "./sky-drawing"
import { drawStill, point, rect, renderStill } from "./still"

const water: Rgb = [195, 220, 245]
const snow: Rgb = [255, 255, 255]

/** A line that is clearest in its middle, with its lower end at 0, 0. */
function drawLine(snapshot: Gtk.Snapshot, depth: number, size: number, tilt: number) {
  const length = (24 + depth * 36) * size
  const width = 0.7 + depth * 0.5
  snapshot.rotate((-Math.atan(tilt) * 180) / Math.PI)
  snapshot.append_linear_gradient(
    rect(-width / 2, -length, width, length),
    point(0, -length),
    point(0, 0),
    [
      new Gsk.ColorStop({ offset: 0, color: rgba(water, 0) }),
      new Gsk.ColorStop({ offset: 0.5, color: rgba(water, 0.32 + depth * 0.36) }),
      new Gsk.ColorStop({ offset: 1, color: rgba(water, 0) }),
    ],
  )
}

/** A drop with a round lower end at 0, 0 and a thin tail. */
function drawDrop(snapshot: Gtk.Snapshot, depth: number, size: number, tilt: number) {
  const length = (12 + depth * 17) * size
  const radius = 0.7 + depth * 0.75
  const outline = Gsk.PathBuilder.new()
  outline.move_to(0, -length)
  outline.line_to(radius, 0)
  outline.svg_arc_to(radius, radius, 0, false, true, -radius, 0)
  outline.close()
  snapshot.rotate((-Math.atan(tilt) * 180) / Math.PI)
  snapshot.push_fill(outline.to_path(), Gsk.FillRule.WINDING)
  snapshot.append_linear_gradient(
    rect(-radius, -length, radius * 2, length + radius),
    point(0, -length),
    point(0, radius),
    [
      new Gsk.ColorStop({ offset: 0, color: rgba(water, 0) }),
      new Gsk.ColorStop({ offset: 0.75, color: rgba(water, 0.45 + depth * 0.45) }),
      new Gsk.ColorStop({ offset: 1, color: rgba(water, 0.45 + depth * 0.45) }),
    ],
  )
  snapshot.pop()
}

/** A picture of one drop with its lower end at 0, 0. Drawing hundreds of them turned is too slow. */
function dropStill(widget: Gtk.Widget, { shape, size, tilt }: Fall, depth: number) {
  const snapshot = new Gtk.Snapshot()
  if (shape === "drops") drawDrop(snapshot, depth, size, tilt)
  else drawLine(snapshot, depth, size, tilt)
  return renderStill(widget, snapshot.to_node(), rect(-100, -200, 200, 220))
}

function stripNode(widget: Gtk.Widget, { items }: Strip, fall: Fall, depth: number) {
  const snapshot = new Gtk.Snapshot()
  const drop = fall.shape === "flakes" ? null : dropStill(widget, fall, depth)
  for (const { x, y, size } of items) {
    const across = x + y * fall.tilt
    if (drop) drawStill(snapshot, drop, 1, Math.round(across), Math.round(y))
    else disc(snapshot, across, y, size, rgba(snow, 0.45 + depth * 0.5))
  }
  return snapshot.to_node()
}

type FallingCloud = {
  top: number
  way: number
  strips: (Pick<Strip, "speed" | "length"> & { node: Gsk.RenderNode | null })[]
}

/**
 * The rain or snow of a sky. Every cloud has its own, which drifts along with it. Each of its strips is
 * drawn only once and then moves, because a sky can have hundreds of drops.
 */
export class Precipitation {
  private clouds: FallingCloud[] = []
  /** The scale of the screen that the strips are drawn for. */
  private scale = 0

  constructor(
    private fall: Fall,
    private sky: Sky,
  ) {}

  /** Draws the strips for the screen that the widget is on. Call this before `draw`. */
  prepare(widget: Gtk.Widget) {
    const scale = widget.get_native()?.get_surface()?.get_scale() ?? 1
    if (scale === this.scale) return
    this.scale = scale
    this.clouds = this.sky.clouds.map((cloud, index) => {
      // It starts inside the cloud, in the lowest part that is solid.
      const top = cloud.scale * 4
      const way = skyHeight - cloud.y - top
      const strips = cloud.shown ? stripsOf(this.fall, cloud, index, way) : []
      return {
        top,
        way,
        strips: strips.map((strip) => ({
          ...strip,
          node: stripNode(widget, strip, this.fall, cloud.depth),
        })),
      }
    })
  }

  /** Draws what falls out of one cloud, whose middle is at `x` and `y`. */
  draw(snapshot: Gtk.Snapshot, index: number, x: number, y: number, seconds: number) {
    const { tilt, shape } = this.fall
    const { top, way, strips } = this.clouds[index]
    // Thin drops get blurry between two pixels. Flakes are too slow to move by whole ones.
    const place = shape === "flakes" ? (value: number) => value : Math.round
    snapshot.save()
    snapshot.translate(point(place(x), place(y + top)))
    snapshot.push_clip(rect(-1000, 0, 2000, way))
    strips.forEach(({ speed, length, node }, part) => {
      if (!node) return
      const fallen = (seconds * speed) % length
      const sway =
        shape === "flakes"
          ? Math.sin(seconds * (2.1 - part * 0.4) + index * 1.3 + part * 2) * 2.5
          : 0
      for (const down of [fallen, fallen - length]) {
        snapshot.save()
        snapshot.translate(point(place(down * tilt + sway), place(down)))
        snapshot.append_node(node)
        snapshot.restore()
      }
    })
    snapshot.pop()
    snapshot.restore()
  }
}
