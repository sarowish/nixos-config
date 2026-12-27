import { Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import { heightAround } from "./AnimatedHeight"
import { between, mix } from "./easing"
import { Motion } from "./Motion"
import { controlsArrival, weatherArrival, weatherDeparture, type PageArrival } from "./page-arrival"
import type { PanelFrame } from "./panel-arrival"
import { drawStill, point, rect, widgetStill, type Still } from "./still"
import { color, withAlpha } from "./weather-colors"
import {
  closingFrame,
  closingMs,
  openingFrame,
  openingMs,
  type WeatherFrame,
} from "./weather-transition"
import type { WeatherSummary } from "./WeatherSummary"
import type { WeatherView } from "./WeatherPage"

export type PanelPage = "controls" | "weather"

// The colour fades out over this distance while it runs along the weather row.
const spreadEdge = 140
// How deep the sky reaches when the panel is fully open, and how much of that is solid before it
// fades out: at first about half, so that the row's colour ends with the row, and at the end
// enough to cover the whole scene.
const openDepth = 640
const rowSolid = 0.55
const openSolid = 0.7

/** A temperature label, held by the start of its baseline while it changes size. */
type Temperature = { still: Still; x: number; baseline: number; size: number }

/** Pictures of the parts of both pages, so that no frame has to draw a whole page again. */
type Parts = {
  controlsHeight: number
  /** Everything below the weather row; stays on the bottom edge. */
  controls: Still | null
  /** The weather row stays on the top edge. */
  row: Still | null
  icon: Still | null
  /** Where the colour ends while it is only behind the row. */
  rowDepth: number
  small: Temperature | null
  header: (Still | null)[]
  details: (Still | null)[]
  cards: (Still | null)[]
  large: Temperature | null
}

function temperatureOf(
  label: Gtk.Label,
  ancestor: Gtk.Widget,
  area: Graphene.Rect,
): Temperature | null {
  const still = widgetStill(label, ancestor, area)
  const [x, y] = label.get_layout_offsets()
  const baseline = y + label.get_layout().get_baseline() / Pango.SCALE
  const [placed, anchor] = label.compute_point(ancestor, point(x, baseline))
  if (!still || !placed) return null
  const size = label.get_pango_context().get_font_description()!.get_size()
  return { still, x: anchor.x, baseline: anchor.y, size }
}

/** Shows what is drawn next only up to a line, fading out before it. Needs a closing `pop`. */
function pushFade(
  snapshot: Gtk.Snapshot,
  width: number,
  height: number,
  end: Graphene.Point,
  solid: number,
) {
  const white = color("#ffffff")
  snapshot.push_mask(Gsk.MaskMode.ALPHA)
  snapshot.append_linear_gradient(rect(0, 0, width, height), point(0, 0), end, [
    new Gsk.ColorStop({ offset: solid, color: white }),
    new Gsk.ColorStop({ offset: 1, color: withAlpha(white, 0) }),
  ])
  snapshot.pop()
}

/**
 * Shows the controls or the weather page. Going from one to the other turns the weather row into
 * the page's sky, or back. Its height moves with that, inside an AnimatedHeight.
 */
export const PanelPages = GObject.registerClass(
  class PanelPages extends Gtk.Widget {
    private controls!: Gtk.Widget
    private summary!: WeatherSummary
    private weather!: WeatherView
    private onWeatherShown!: (shown: boolean) => void
    private page: PanelPage = "controls"
    // While the pages change: which way it was started, how far it is, and the pictures of the
    // parts once both pages have been laid out.
    private change: { opening: boolean; frame: WeatherFrame } | null = null
    private parts: Parts | null = null
    private laidOut = false
    // While the panel opens or closes: how far it is, and what draws the page once it has a size.
    private arrival: { frame: PanelFrame; page: PageArrival | null } | null = null
    // Another page was opened before this one had arrived, which leaves nothing more to arrive.
    private skipping = false
    private rows!: () => Gtk.Widget[]
    private motion = new Motion(this, (ms, done) => this.step(ms, done))

    setup({
      controls,
      rows,
      summary,
      weather,
      onWeatherShown,
    }: {
      controls: Gtk.Widget
      /** The rows of the controls, from top to bottom. */
      rows: () => Gtk.Widget[]
      /** The weather row at the top of the controls. */
      summary: WeatherSummary
      weather: WeatherView
      /** The weather page counts as shown from the first until the last moment it is visible. */
      onWeatherShown: (shown: boolean) => void
    }) {
      this.controls = controls
      this.rows = rows
      this.summary = summary
      this.weather = weather
      this.onWeatherShown = onWeatherShown
      weather.widget.set_child_visible(false)
      controls.set_parent(this)
      weather.widget.set_parent(this)
    }

    show_page(page: PanelPage, animate: boolean) {
      if (page === this.page) return
      this.page = page
      const opening = page === "weather"
      if (opening) this.onWeatherShown(true)
      if (this.arrival) {
        this.endArrival()
        this.skipping = true
      }
      if (!animate || !this.get_mapped()) return this.settle()
      if (this.change) {
        if (!this.parts) return this.settle()
        // Going back halfway retraces the same steps.
        const { opening: started } = this.change
        this.motion.turn(opening === started ? (started ? openingMs : closingMs) : 0)
        return
      }
      this.change = { opening, frame: opening ? openingFrame(0) : closingFrame(0) }
      this.laidOut = false
      for (const child of [this.controls, this.weather.widget]) {
        child.set_child_visible(true)
        child.can_target = false
      }
      heightAround(this)?.hold()
      this.queue_resize()
      this.motion.run(0, opening ? openingMs : closingMs)
    }

    /** Shows how the page comes in or leaves while the panel opens or closes. */
    show_arrival(frame: PanelFrame) {
      if (frame.settled) {
        this.skipping = false
        this.endArrival()
        return
      }
      const leaving = frame.contents < 1
      if (this.change || (this.skipping && !leaving)) return
      if (!this.arrival) {
        this.laidOut = leaving
        // Otherwise GTK skips the layout when the page has the same size as the last time.
        if (!leaving) this.queue_allocate()
      }
      this.arrival = { frame, page: this.arrival?.page ?? null }
      if (this.laidOut) this.arrival.page ??= this.startArrival(leaving)
      this.queue_draw()
    }

    private startArrival(leaving: boolean) {
      const drawChild = (child: Gtk.Widget, snapshot: Gtk.Snapshot) =>
        this.snapshot_child(child, snapshot)
      if (this.page === "controls")
        return controlsArrival(this, this.controls, this.rows, drawChild)
      return (leaving ? weatherDeparture : weatherArrival)(this, this.weather, drawChild)
    }

    private endArrival() {
      if (!this.arrival) return
      this.arrival.page?.release?.()
      this.arrival = null
      this.queue_draw()
    }

    private step(ms: number, done: boolean) {
      if (!this.change) return
      if (done) return this.settle()
      const { opening } = this.change
      if (!this.parts) {
        if (this.laidOut) this.parts = this.takeParts()
        // The time starts once the pictures are there, or starts over until both pages have a size.
        this.motion.run(0, opening ? openingMs : closingMs)
        return
      }
      this.change.frame = opening ? openingFrame(ms) : closingFrame(ms)
      this.queue_resize()
      this.queue_draw()
      heightAround(this)?.follow()
    }

    /** Shows the current page alone. */
    private settle() {
      const weatherShown = this.page === "weather"
      const [shown, hidden] = weatherShown
        ? [this.weather.widget, this.controls]
        : [this.controls, this.weather.widget]
      this.motion.stop()
      const height = heightAround(this)
      const changing = this.change !== null
      this.change = null
      this.parts = null
      this.weather.scene.releaseClouds()
      shown.set_child_visible(true)
      const root = this.get_root()
      const focus = root?.get_focus()
      if (focus?.is_ancestor(hidden)) shown.child_focus(Gtk.DirectionType.TAB_FORWARD)
      hidden.set_child_visible(false)
      for (const child of [shown, hidden]) child.can_target = true
      if (!weatherShown) this.onWeatherShown(false)
      this.queue_resize()
      this.queue_draw()
      if (changing) {
        height?.follow()
        height?.release()
      }
    }

    private takeParts(): Parts {
      const { controls, summary, weather } = this
      const drawnAgain = (page: Gtk.Widget) => this.snapshot_child(page, new Gtk.Snapshot())
      const width = this.get_width()
      const controlsHeight = controls.get_height()
      const controlsArea = rect(0, 0, width, controlsHeight)
      const page = rect(0, 0, width, weather.widget.get_height())
      const [, view] = weather.scroll.compute_bounds(this)
      const visible = view.intersection(page)[1] ?? rect(0, 0, 0, 0)
      drawnAgain(controls)
      drawnAgain(weather.widget)
      weather.scene.holdClouds()

      const large = temperatureOf(weather.temperature, this, visible)
      const small = temperatureOf(summary.temperature, controls, controlsArea)
      const icon = widgetStill(summary.icon, controls, controlsArea)
      const stills = (widgets: Gtk.Widget[], area: Graphene.Rect) =>
        widgets.map((widget) => widgetStill(widget, this, area))
      const [, row] = summary.widget.compute_bounds(controls)
      const rowEnd = Math.max(0, row.get_y() + row.get_height())
      const below = rect(0, rowEnd, width, controlsHeight - rowEnd)
      const parts = {
        controlsHeight,
        controls: widgetStill(controls, controls, below),
        icon,
        small,
        rowDepth: rowEnd + 16,
        header: stills(weather.header, page),
        details: stills(weather.details, visible),
        cards: stills(weather.cards(), visible),
        large,
      }
      // The row's picture has its text and its fill, without the icon and number that move away.
      const moving = [summary.icon, summary.temperature]
      for (const widget of moving) widget.opacity = 0
      drawnAgain(controls)
      const rowStill = widgetStill(summary.widget, controls, controlsArea)
      for (const widget of moving) widget.opacity = 1
      return { ...parts, row: rowStill }
    }

    vfunc_unmap() {
      if (this.change) this.settle()
      this.skipping = false
      this.endArrival()
      super.vfunc_unmap()
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(orientation: Gtk.Orientation, forSize: number): [number, number, number, number] {
      const measure = (page: Gtk.Widget) => page.measure(orientation, forSize)
      if (!this.change) {
        const [minimum, natural] = measure(
          this.page === "weather" ? this.weather.widget : this.controls,
        )
        return [minimum, natural, -1, -1]
      }
      const controls = measure(this.controls)
      const weather = measure(this.weather.widget)
      if (orientation === Gtk.Orientation.HORIZONTAL)
        return [Math.max(controls[0], weather[0]), Math.max(controls[1], weather[1]), -1, -1]
      // The weather page always asks for all the space that the panel may take.
      const height = Math.round(
        mix(Math.min(controls[1], weather[1]), weather[1], this.change.frame.growth),
      )
      return [height, height, -1, -1]
    }

    vfunc_size_allocate(width: number, height: number) {
      if (!this.change) {
        const page = this.page === "weather" ? this.weather.widget : this.controls
        page.allocate(width, height, -1, null)
        this.laidOut = true
        return
      }
      const natural = (page: Gtk.Widget) => page.measure(Gtk.Orientation.VERTICAL, width)[1]
      const weatherHeight = Math.max(height, natural(this.weather.widget))
      const controlsHeight = Math.min(natural(this.controls), weatherHeight)
      this.weather.widget.allocate(width, weatherHeight, -1, null)
      this.controls.allocate(
        width,
        controlsHeight,
        -1,
        new Gsk.Transform().translate(point(0, height - controlsHeight)),
      )
      this.laidOut = true
    }

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      if (this.arrival) {
        const { frame, page } = this.arrival
        snapshot.push_clip(rect(0, 0, this.get_width(), this.get_height()))
        page?.draw(snapshot, frame)
        snapshot.pop()
        return
      }
      if (!this.change || !this.parts) {
        // Until the pictures are ready, the page that is about to leave stays as it was.
        const weatherShown = this.change ? !this.change.opening : this.page === "weather"
        this.snapshot_child(weatherShown ? this.weather.widget : this.controls, snapshot)
        return
      }
      this.snapshotChange(snapshot, this.change.frame, this.parts)
    }

    private snapshotChange(snapshot: Gtk.Snapshot, frame: WeatherFrame, parts: Parts) {
      const width = this.get_width()
      const height = this.get_height()
      snapshot.push_clip(rect(0, 0, width, height))
      drawStill(snapshot, parts.controls, frame.controls, 0, height - parts.controlsHeight)

      if (frame.sky > 0) {
        const depth = mix(parts.rowDepth, openDepth, frame.growth)
        const solid = mix(rowSolid, openSolid, frame.growth)
        const spreading = frame.spread < 1
        snapshot.push_opacity(frame.sky)
        pushFade(snapshot, width, depth, point(0, depth), solid)
        if (spreading) {
          const end = mix(20, width, frame.spread) + spreadEdge
          pushFade(snapshot, width, depth, point(end, 0), 1 - spreadEdge / end)
        }
        this.weather.scene.paint(snapshot, frame.entrance)
        if (spreading) snapshot.pop()
        snapshot.pop()
        snapshot.pop()
      }

      parts.cards.forEach((card, index) => {
        const shown = frame.cards[Math.min(index, frame.cards.length - 1)]
        drawStill(snapshot, card, shown, 0, (1 - shown) * frame.cardDrop)
      })
      for (const still of parts.details) drawStill(snapshot, still, frame.details)
      for (const still of parts.header) drawStill(snapshot, still, frame.header)
      drawStill(snapshot, parts.row, frame.rowText)
      this.snapshotIcon(snapshot, parts.icon, frame.rowIcon)
      this.snapshotTemperature(snapshot, frame, parts)
      snapshot.pop()
    }

    /** The icon grows a little as it dissolves into the sky. */
    private snapshotIcon(snapshot: Gtk.Snapshot, icon: Still | null, shown: number) {
      if (!icon) return
      const centre = icon.bounds.get_center()
      const scale = 1 + (1 - shown) * 0.25
      snapshot.save()
      snapshot.translate(centre)
      snapshot.scale(scale, scale)
      drawStill(snapshot, icon, shown, -centre.x, -centre.y)
      snapshot.restore()
    }

    /** The row's number moves to the page's large one and turns into it on the way. */
    private snapshotTemperature(snapshot: Gtk.Snapshot, frame: WeatherFrame, parts: Parts) {
      const { small, large } = parts
      if (!small || !large) {
        // The page is scrolled past its number, or there is none yet.
        drawStill(snapshot, small?.still ?? null, frame.rowIcon)
        drawStill(snapshot, large?.still ?? null, frame.details)
        return
      }
      const size = mix(small.size, large.size, frame.growth)
      const draw = ({ still, x, baseline, size: original }: Temperature) => {
        snapshot.save()
        snapshot.scale(size / original, size / original)
        drawStill(snapshot, still, 1, -x, -baseline)
        snapshot.restore()
      }
      snapshot.save()
      snapshot.translate(
        point(
          // Down first and then to the side, around the icon.
          mix(small.x, large.x, frame.growth ** 2),
          mix(small.baseline, large.baseline, frame.growth),
        ),
      )
      snapshot.push_cross_fade(between(frame.growth, 0.2, 0.7))
      draw(small)
      snapshot.pop()
      draw(large)
      snapshot.pop()
      snapshot.restore()
    }

    teardown() {
      this.motion.stop()
      for (const child of [this.controls, this.weather.widget]) child.unparent()
    }
  },
)
