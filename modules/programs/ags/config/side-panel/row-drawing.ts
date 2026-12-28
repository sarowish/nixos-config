import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Gsk from "gi://Gsk?version=4.0"
import { rowHeight, rowSky, rowWidth, type RowSky } from "./row-sky"
import type { Rgb, Sky } from "./sky"
import { disc, drawCloud, drawMoon, drawSun, faded, rgba } from "./sky-drawing"
import { point, rect } from "./still"

const starColor: Rgb = [223, 227, 255]
const waterColor: Rgb = [156, 198, 238]
const mistColor: Rgb = [201, 210, 219]
const boltColor: Rgb = [241, 244, 255]

const bolt = Gsk.Path.parse("M42 34L33 47L39.500 47L34 60L49 43.500L41.500 43.500L47 34Z")!
const strokes = new Map<number, Gsk.Stroke>()

function line(snapshot: Gtk.Snapshot, x: number, y: number, long: number, width: number) {
  let stroke = strokes.get(width)
  if (!stroke) {
    stroke = Gsk.Stroke.new(width)
    stroke.set_line_cap(Gsk.LineCap.ROUND)
    strokes.set(width, stroke)
  }
  const path = Gsk.PathBuilder.new()
  path.move_to(x, y)
  path.line_to(x + long / 4, y + long)
  snapshot.append_stroke(path.to_path(), stroke, rgba(waterColor))
}

/** Everything in the picture that isn't on the page in the same way: stars, drops, a bolt, mist. */
export function drawRowDetails(
  snapshot: Gtk.Snapshot,
  { stars, falling, shape, bolt: struck }: RowSky,
) {
  for (const { x, y, radius } of stars) disc(snapshot, x, y, radius, rgba(starColor, 0.8))
  falling.forEach(({ x, y }, index) => {
    if (shape === "snow")
      disc(snapshot, x + 1, y + 5, index % 2 ? 1.7 : 2.2, rgba([255, 255, 255], 0.95))
    // The bolt takes the place of the drops around it.
    else if (!struck || x < 30) line(snapshot, x, y, shape === "drizzle" ? 6 : 10, 1.9)
  })
  if (struck) snapshot.append_fill(bolt, Gsk.FillRule.WINDING, rgba(boltColor))
}

/** Bands of mist in front of the clouds. */
export function drawRowMist(snapshot: Gtk.Snapshot) {
  for (const [x, y, width, alpha] of [
    [4, 40, 52, 0.75],
    [18, 48, 54, 0.6],
    [8, 56, 44, 0.45],
  ]) {
    const bounds = rect(x, y, width, 4)
    snapshot.push_rounded_clip(new Gsk.RoundedRect().init_from_rect(bounds, 2))
    snapshot.append_color(rgba(mistColor, alpha), bounds)
    snapshot.pop()
  }
}

/** The sky's sun, moon and clouds in the weather row. They don't move. */
export const SkyPicture = GObject.registerClass(
  class SkyPicture extends Gtk.Widget {
    private row: RowSky | null = null

    set_sky(sky: Sky | null) {
      this.row = sky && rowSky(sky)
      this.visible = sky !== null
      this.queue_draw()
    }

    /** Where the picture starts, seen from another widget. */
    origin(ancestor: Gtk.Widget) {
      const [placed, corner] = this.compute_point(ancestor, this.corner())
      return placed ? { x: corner.x, y: corner.y } : { x: 0, y: 0 }
    }

    private corner() {
      return point((this.get_width() - rowWidth) / 2, (this.get_height() - rowHeight) / 2)
    }

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      const size = orientation === Gtk.Orientation.HORIZONTAL ? rowWidth : rowHeight
      return [size, size, -1, -1]
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (!this.row) return
      const { sky, mist } = this.row
      snapshot.save()
      snapshot.translate(this.corner())
      faded(snapshot, sky.sun.shown, () => drawSun(snapshot, sky.sun, 0))
      faded(snapshot, sky.moon.shown, () => drawMoon(snapshot, sky.moon, 0))
      const clouds = sky.clouds
        .map((cloud, index) => ({ cloud, index }))
        .filter(({ cloud }) => cloud.shown)
        .sort((a, b) => a.cloud.depth - b.cloud.depth)
      const front = clouds.pop()
      const draw = ({ cloud, index }: (typeof clouds)[number]) =>
        drawCloud(snapshot, sky, cloud, index, cloud.x, cloud.y, [])
      clouds.forEach(draw)
      drawRowDetails(snapshot, this.row)
      if (front) draw(front)
      if (mist) drawRowMist(snapshot)
      snapshot.restore()
    }
  },
)
