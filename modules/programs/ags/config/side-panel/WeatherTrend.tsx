import { createComputed, createEffect, createState, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"
import Pango from "gi://Pango?version=1.0"
import GLib from "gi://GLib?version=2.0"
import Cairo from "cairo"
import { color, withAlpha } from "./weather-colors"

/** Width over which columns fade out at an edge that has more to scroll to. */
const fadeWidth = 32

export type TrendColumn = {
  time: number
  heading: string
  subheading?: string
  /** Starts a new day: drawn with a separator and an emphasized heading. */
  boundary?: boolean
  /** A two-tone icon draws its accent part, such as the sun, in `accent`. */
  icon?: { name: string; color: string; accent: string }
  footer?: { text: string; color?: string }
  /** Wind direction in degrees, drawn as an arrow pointing downwind. */
  direction?: number | null
  description: string
}
export type TrendSeries = {
  values: (number | null)[]
  kind: "line" | "bars"
  color: string | ((value: number) => string)
  dashed?: boolean
  label?: "above" | "below"
  /** Label text for a value; an empty string draws no label. */
  format: (value: number) => string
  /** A second value per column drawn as a cap above each bar, such as gusts. */
  caps?: (number | null)[]
}
export type TrendModel = {
  columns: TrendColumn[]
  series: TrendSeries[]
  domain: readonly [number, number]
  /** Faint full-height bars behind the series, such as the chance of precipitation. */
  backdrop?: { values: (number | null)[]; max: number; color: string }
}
export type TrendLayout = {
  column: number
  icon: number
  subheading: boolean
  plot: number
}
export type TrendMetric<T extends { time: number }, C> = {
  id: string
  label: string
  build: (items: T[], context: C) => TrendModel
}

const point = (x: number, y: number) => new Graphene.Point().init(x, y)
const size = (width: number, height: number) => new Graphene.Size().init(width, height)
const rect = (x: number, y: number, width: number, height: number) =>
  new Graphene.Rect().init(x, y, width, height)
const empty: TrendModel = { columns: [], series: [], domain: [0, 1] }

function geometry(layout: TrendLayout) {
  const iconTop = layout.subheading ? 44 : 28
  const plotTop = iconTop + layout.icon + 26
  const plotBottom = plotTop + layout.plot
  const footer = plotBottom + 24
  const height = footer + 22
  return { iconTop, plotTop, plotBottom, footer, columns: height, height }
}

const TrendChart = GObject.registerClass(
  { Implements: [Gtk.AccessibleRange] },
  class TrendChart extends Gtk.Widget {
    model: TrendModel = empty
    layout: TrendLayout = { column: 52, icon: 22, subheading: false, plot: 80 }
    selected = 0
    onSelect?: (index: number) => void
    private icons = new Map<string, Gtk.IconPaintable>()

    vfunc_measure(orientation: Gtk.Orientation): [number, number, number, number] {
      const size =
        orientation === Gtk.Orientation.HORIZONTAL
          ? Math.max(1, this.model.columns.length) * this.layout.column
          : geometry(this.layout).height
      return [size, size, -1, -1]
    }

    vfunc_set_current_value(value: number) {
      if (!this.model.columns.length || !Number.isFinite(value)) return false
      this.onSelect?.(Math.max(0, Math.min(this.model.columns.length - 1, Math.round(value))))
      return true
    }

    private font(size: number, weight = Pango.Weight.NORMAL) {
      const font = this.get_pango_context().get_font_description()!.copy()!
      font.set_absolute_size(size * Pango.SCALE)
      font.set_weight(weight)
      return font
    }

    private text(
      snapshot: Gtk.Snapshot,
      value: string,
      x: number,
      y: number,
      ink: Gdk.RGBA,
      size = 12,
      weight = Pango.Weight.NORMAL,
    ) {
      if (!value) return
      const layout = this.create_pango_layout(value)
      layout.set_font_description(this.font(size, weight))
      const attributes = new Pango.AttrList()
      attributes.insert(Pango.attr_font_features_new("tnum 1"))
      layout.set_attributes(attributes)
      const [width] = layout.get_pixel_size()
      snapshot.save()
      snapshot.translate(point(Math.round(x - width / 2), Math.round(y)))
      snapshot.append_layout(layout, ink)
      snapshot.restore()
    }

    private icon(
      snapshot: Gtk.Snapshot,
      name: string,
      x: number,
      y: number,
      ink: Gdk.RGBA,
      accent: Gdk.RGBA,
    ) {
      const size = this.layout.icon
      const key = `${name}@${this.get_scale_factor()}`
      let paintable = this.icons.get(key)
      if (!paintable) {
        paintable = Gtk.IconTheme.get_for_display(this.get_display()).lookup_icon(
          name,
          null,
          size,
          this.get_scale_factor(),
          this.get_direction(),
          0,
        )
        this.icons.set(key, paintable)
      }
      snapshot.save()
      snapshot.translate(point(x - size / 2, y))
      // Symbolic colours are foreground, error, warning and success; the icons mark their accent
      // part as "warning".
      paintable.snapshot_symbolic(snapshot, size, size, [ink, ink, accent, ink])
      snapshot.restore()
    }

    /** The scrolling view the chart sits in, whose edges fade where there is more to see. */
    view?: Gtk.Adjustment

    vfunc_snapshot(snapshot: Gtk.Snapshot) {
      const view = this.view
      const start = view?.value ?? 0,
        end = start + (view?.page_size ?? this.get_width())
      const before = view ? Math.min(1, start / fadeWidth) : 0
      const after = view ? Math.min(1, (view.upper - end) / fadeWidth) : 0
      if (before <= 0 && after <= 0) return this.paint(snapshot)
      const span = Math.max(1, end - start),
        edge = Math.min(0.5, fadeWidth / span)
      const white = color("#ffffff")
      snapshot.push_mask(Gsk.MaskMode.ALPHA)
      snapshot.append_linear_gradient(
        rect(start, 0, span, this.get_height()),
        point(start, 0),
        point(end, 0),
        [
          new Gsk.ColorStop({ offset: 0, color: withAlpha(white, 1 - before) }),
          new Gsk.ColorStop({ offset: edge, color: white }),
          new Gsk.ColorStop({ offset: 1 - edge, color: white }),
          new Gsk.ColorStop({ offset: 1, color: withAlpha(white, 1 - after) }),
        ],
      )
      snapshot.pop()
      this.paint(snapshot)
      snapshot.pop()
    }

    private paint(snapshot: Gtk.Snapshot) {
      const { columns, series, domain, backdrop } = this.model
      const width = this.get_width()
      const { column } = this.layout
      const {
        iconTop,
        plotTop,
        plotBottom,
        footer,
        columns: bottom,
        height,
      } = geometry(this.layout)
      const fg = this.get_color()
      const center = (index: number) => index * column + column / 2
      const span = domain[1] - domain[0] || 1
      const y = (value: number) =>
        plotBottom - ((value - domain[0]) / span) * (plotBottom - plotTop)
      if (!columns.length) {
        this.text(snapshot, "Forecast unavailable", width / 2, height / 2 - 8, withAlpha(fg, 0.75))
        return
      }
      if (this.selected >= 0 && this.selected < columns.length) {
        const bounds = rect(this.selected * column + 2, 1, column - 4, bottom - 1)
        const shape = new Gsk.RoundedRect().init_from_rect(bounds, 14)
        snapshot.push_rounded_clip(shape)
        snapshot.append_color(withAlpha(fg, 0.07), bounds)
        snapshot.pop()
        // Keyboard focus outlines the selected column rather than the whole scrolling chart.
        if (this.has_focus) {
          const ring = withAlpha(fg, 0.55)
          snapshot.append_border(shape, [1.5, 1.5, 1.5, 1.5], [ring, ring, ring, ring])
        }
      }
      columns.forEach((item, index) => {
        if (item.boundary && index > 0)
          snapshot.append_color(withAlpha(fg, 0.1), rect(index * column, 4, 1, bottom - 8))
        this.text(
          snapshot,
          item.heading,
          center(index),
          6,
          withAlpha(fg, item.boundary || index === this.selected ? 1 : 0.8),
          12,
          item.boundary ? Pango.Weight.SEMIBOLD : Pango.Weight.NORMAL,
        )
        if (item.subheading)
          this.text(snapshot, item.subheading, center(index), 24, withAlpha(fg, 0.75), 11)
        if (item.icon)
          this.icon(
            snapshot,
            item.icon.name,
            center(index),
            iconTop,
            color(item.icon.color),
            color(item.icon.accent),
          )
      })
      if (backdrop) {
        const ink = color(backdrop.color)
        backdrop.values.forEach((value, index) => {
          if (!value) return
          const barHeight = (Math.min(value, backdrop.max) / backdrop.max) * (plotBottom - plotTop)
          const bounds = rect(center(index) - 7, plotBottom - barHeight, 14, barHeight)
          const radius = Math.min(4, barHeight / 2)
          snapshot.push_rounded_clip(
            new Gsk.RoundedRect().init(
              bounds,
              size(radius, radius),
              size(radius, radius),
              size(0, 0),
              size(0, 0),
            ),
          )
          snapshot.append_color(withAlpha(ink, 0.1), bounds)
          snapshot.pop()
        })
      }
      const cr = snapshot.append_cairo(rect(0, 0, width, height))
      const ink = (value: Gdk.RGBA, alpha = 1) =>
        cr.setSourceRGBA(value.red, value.green, value.blue, value.alpha * alpha)
      const paint = (value: string | ((value: number) => string), at: number, alpha = 1) =>
        ink(color(typeof value === "string" ? value : value(at)), alpha)
      for (const line of series) {
        if (line.kind === "bars") {
          const barWidth = Math.min(16, column * 0.32)
          // A baseline keeps all-zero stretches, such as UV at night, readable as zero.
          ink(fg, 0.12)
          cr.setLineWidth(1)
          cr.moveTo(0, plotBottom + 0.5)
          cr.lineTo(width, plotBottom + 0.5)
          cr.stroke()
          line.values.forEach((value, index) => {
            const cap = line.caps?.[index]
            if (cap != null && cap > (value ?? 0)) {
              paint(line.color, value ?? cap, 0.55)
              cr.setLineWidth(2)
              cr.setLineCap(Cairo.LineCap.ROUND)
              cr.moveTo(center(index) - barWidth / 2 - 2, y(cap))
              cr.lineTo(center(index) + barWidth / 2 + 2, y(cap))
              cr.stroke()
            }
            if (!value) return
            const top = Math.min(y(value), plotBottom - 2)
            const radius = Math.min(barWidth / 2, (plotBottom - top) / 2, 5)
            const left = center(index) - barWidth / 2
            paint(line.color, value, index === this.selected ? 1 : 0.82)
            cr.newPath()
            cr.moveTo(left, plotBottom)
            cr.lineTo(left, top + radius)
            cr.arc(left + radius, top + radius, radius, Math.PI, Math.PI * 1.5)
            cr.arc(left + barWidth - radius, top + radius, radius, Math.PI * 1.5, 0)
            cr.lineTo(left + barWidth, plotBottom)
            cr.closePath()
            cr.fill()
          })
          continue
        }
        cr.setLineWidth(2.5)
        cr.setLineCap(Cairo.LineCap.ROUND)
        cr.setLineJoin(Cairo.LineJoin.ROUND)
        cr.setDash(line.dashed ? [5, 5] : [], 0)
        let previous: { x: number; y: number } | undefined
        line.values.forEach((value, index) => {
          if (value === null) {
            previous = undefined
            return
          }
          const next = { x: center(index), y: y(value) }
          if (previous) {
            paint(line.color, value)
            cr.moveTo(previous.x, previous.y)
            const middle = (previous.x + next.x) / 2
            cr.curveTo(middle, previous.y, middle, next.y, next.x, next.y)
            cr.stroke()
          }
          previous = next
        })
        cr.setDash([], 0)
        line.values.forEach((value, index) => {
          if (value === null) return
          paint(line.color, value)
          cr.arc(center(index), y(value), index === this.selected ? 4.5 : 2.5, 0, Math.PI * 2)
          cr.fill()
        })
      }
      for (const [index, item] of columns.entries())
        if (item.direction != null) {
          cr.save()
          cr.translate(center(index), footer + 8)
          cr.rotate(((item.direction + 180) * Math.PI) / 180)
          cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.75)
          cr.moveTo(0, -7)
          cr.lineTo(5, 5)
          cr.lineTo(0, 2.5)
          cr.lineTo(-5, 5)
          cr.closePath()
          cr.fill()
          cr.restore()
        }
      cr.$dispose()
      for (const line of series)
        line.values.forEach((value, index) => {
          if (value === null || !line.label) return
          // Bar labels clear the cap as well as the bar.
          const at =
            line.kind === "bars"
              ? Math.min(
                  y(Math.max(value, line.caps?.[index] ?? value)) -
                    (line.caps?.[index] != null ? 4 : 0),
                  plotBottom,
                )
              : y(value)
          const ink = color(typeof line.color === "string" ? line.color : line.color(value))
          this.text(
            snapshot,
            line.format(value),
            center(index),
            line.label === "above" ? at - 21 : at + 5,
            index === this.selected ? fg : withAlpha(blendTowards(ink, fg), 0.95),
            12,
            index === this.selected ? Pango.Weight.SEMIBOLD : Pango.Weight.NORMAL,
          )
        })
      columns.forEach((item, index) => {
        if (item.footer)
          this.text(
            snapshot,
            item.footer.text,
            center(index),
            footer,
            item.footer.color ? color(item.footer.color) : withAlpha(fg, 0.75),
            11,
          )
      })
    }
  },
)
type TrendChart = InstanceType<typeof TrendChart>

/** Labels stay readable on the panel: lighten series colours slightly towards the text colour. */
function blendTowards(ink: Gdk.RGBA, fg: Gdk.RGBA) {
  return new Gdk.RGBA({
    red: ink.red + (fg.red - ink.red) * 0.35,
    green: ink.green + (fg.green - ink.green) * 0.35,
    blue: ink.blue + (fg.blue - ink.blue) * 0.35,
    alpha: 1,
  })
}

export function TrendCard<T extends { time: number }, C>({
  title,
  subtitle,
  label,
  items,
  context,
  metrics,
  primary,
  layout,
  className,
  reset,
  onOpen,
}: {
  title: string
  subtitle: Accessor<string>
  /** Accessible name of the chart. */
  label: string
  items: Accessor<T[]>
  context: Accessor<C>
  metrics: TrendMetric<T, C>[]
  /** How many metrics get their own button before the rest move to a menu. */
  primary: number
  layout: TrendLayout
  className: string
  /** Selection and scrolling return to the start whenever this changes. */
  reset: Accessor<unknown>
  /** Opens the details of a column, by its time. */
  onOpen: (time: number) => void
}) {
  const [metricId, setMetricId] = createState(metrics[0].id)
  const [selectedTime, setSelectedTime] = createState<number | null>(null)
  const metric = createComputed(
    () => metrics.find((candidate) => candidate.id === metricId()) ?? metrics[0],
  )
  const model = createComputed(() => {
    const values = items()
    return values.length ? metric().build(values, context()) : empty
  })
  const selected = createComputed(() =>
    Math.max(
      0,
      model().columns.findIndex((column) => column.time === selectedTime()),
    ),
  )
  const chart = new TrendChart({
    css_classes: ["trend-chart", className],
    focusable: true,
    accessible_role: Gtk.AccessibleRole.SLIDER,
  })
  chart.layout = layout
  // Scrolls without a scrollbar: drag, swipe, Shift+wheel or the keyboard move through it, and
  // its edges fade where there is more to see.
  const scroll = new Gtk.ScrolledWindow({
    css_classes: ["trend-scroll"],
    hscrollbar_policy: Gtk.PolicyType.EXTERNAL,
    vscrollbar_policy: Gtk.PolicyType.NEVER,
    propagate_natural_height: true,
    child: chart,
  })
  const view = scroll.hadjustment
  chart.view = view
  const scrollable = () => view.upper > view.page_size + 1
  const moved = view.connect("value-changed", () => chart.queue_draw())
  const resized = view.connect("changed", () => {
    if (!panning) scroll.set_cursor_from_name(scrollable() ? "grab" : null)
    chart.queue_draw()
  })

  // Dragging pans the chart. The gesture is on the scrolled window, which stays put while the
  // chart moves under the pointer; a few pixels of travel tell a drag from a click.
  const drag = new Gtk.GestureDrag({ button: 1 })
  let origin = 0,
    panning = false,
    samples: [number, number][] = [],
    glide: number | undefined
  const stopGlide = () => {
    if (glide !== undefined) scroll.remove_tick_callback(glide)
    glide = undefined
  }
  drag.connect("drag-begin", () => {
    stopGlide()
    origin = view.value
    panning = false
    samples = []
  })
  drag.connect("drag-update", (gesture, dx) => {
    if (!scrollable() || (!panning && Math.abs(dx) < 4)) return
    if (!panning) {
      panning = true
      gesture.set_state(Gtk.EventSequenceState.CLAIMED)
      scroll.set_cursor_from_name("grabbing")
    }
    view.value = origin - dx
    samples = [
      ...samples.filter(([time]) => GLib.get_monotonic_time() - time < 100_000),
      [GLib.get_monotonic_time(), view.value],
    ]
  })
  drag.connect("drag-end", () => {
    if (!panning) return
    panning = false
    scroll.set_cursor_from_name(scrollable() ? "grab" : null)
    // A quick flick carries on and slows down, unless the desktop asks for less motion.
    const settings = Gtk.Settings.get_default()!
    const reduced =
      "gtk_interface_reduced_motion" in settings &&
      settings.gtk_interface_reduced_motion === Gtk.ReducedMotion.REDUCE
    const recent = samples.filter(([time]) => GLib.get_monotonic_time() - time < 100_000)
    if (!settings.gtk_enable_animations || reduced || recent.length < 2) return
    const [[firstTime, firstValue], [lastTime, lastValue]] = [recent[0], recent.at(-1)!]
    let velocity = ((lastValue - firstValue) / Math.max(1, lastTime - firstTime)) * 1_000_000
    if (Math.abs(velocity) < 150) return
    let previous = 0
    glide = scroll.add_tick_callback((_widget, clock) => {
      const frame = clock.get_frame_time()
      const elapsed = previous ? (frame - previous) / 1_000_000 : 0
      previous = frame
      const before = view.value
      view.value = before + velocity * elapsed
      velocity *= Math.exp(-elapsed * 4)
      if (Math.abs(velocity) < 20 || (elapsed > 0 && view.value === before)) {
        glide = undefined
        return GLib.SOURCE_REMOVE
      }
      return GLib.SOURCE_CONTINUE
    })
  })
  scroll.add_controller(drag)

  function reveal(index: number) {
    const adjustment = scroll.hadjustment
    const left = index * layout.column,
      right = left + layout.column
    if (left < adjustment.value) adjustment.value = Math.max(0, left - layout.column / 2)
    else if (right > adjustment.value + adjustment.page_size)
      adjustment.value = right - adjustment.page_size + layout.column / 2
  }
  function select(index: number, scrollIntoView = false) {
    const columns = model.peek().columns
    if (!columns[index]) return
    setSelectedTime(columns[index].time)
    if (scrollIntoView) {
      stopGlide()
      reveal(index)
    }
  }
  chart.onSelect = (index) => select(index, true)
  const motion = new Gtk.EventControllerMotion()
  motion.connect("motion", (_controller, x) => select(Math.floor(x / layout.column)))
  chart.add_controller(motion)
  const open = (index: number) => {
    const column = model.peek().columns[index]
    if (column) onOpen(column.time)
  }
  // A click opens the column; a drag claims the press instead, so panning never opens one.
  const click = new Gtk.GestureClick({ button: 1 })
  click.connect("pressed", (_gesture, _count, x) => {
    chart.grab_focus()
    select(Math.floor(x / layout.column))
  })
  click.connect("released", (_gesture, _count, x) => open(Math.floor(x / layout.column)))
  chart.add_controller(click)
  const keys = new Gtk.EventControllerKey()
  keys.connect("key-pressed", (_controller, key) => {
    const count = model.peek().columns.length,
      index = selected.peek()
    let next: number
    if (key === Gdk.KEY_Left) next = index - 1
    else if (key === Gdk.KEY_Right) next = index + 1
    else if (key === Gdk.KEY_Home) next = 0
    else if (key === Gdk.KEY_End) next = count - 1
    else if (key === Gdk.KEY_Page_Up) next = index - 6
    else if (key === Gdk.KEY_Page_Down) next = index + 6
    else if (key === Gdk.KEY_Return || key === Gdk.KEY_KP_Enter || key === Gdk.KEY_space) {
      open(index)
      return true
    } else return false
    select(Math.max(0, Math.min(count - 1, next)), true)
    return true
  })
  chart.add_controller(keys)
  const focus = new Gtk.EventControllerFocus()
  focus.connect("enter", () => chart.queue_draw())
  focus.connect("leave", () => chart.queue_draw())
  chart.add_controller(focus)
  // Only a different number of columns changes the chart's size; hovering redraws it.
  createEffect(() => {
    const value = model()
    const resize = value.columns.length !== chart.model.columns.length
    chart.model = value
    chart.sensitive = value.columns.length > 0
    if (resize) chart.queue_resize()
  })
  createEffect(() => {
    const value = model(),
      index = selected()
    chart.selected = index
    chart.update_property(
      [
        Gtk.AccessibleProperty.LABEL,
        Gtk.AccessibleProperty.VALUE_MIN,
        Gtk.AccessibleProperty.VALUE_MAX,
        Gtk.AccessibleProperty.VALUE_NOW,
        Gtk.AccessibleProperty.VALUE_TEXT,
      ],
      [
        `${label}: ${metric().label}`,
        0,
        Math.max(0, value.columns.length - 1),
        index,
        value.columns[index]?.description ?? "Forecast unavailable",
      ],
    )
    chart.queue_draw()
  })
  // Start again from the first column for another city or a fresh visit, but keep the reader's
  // place while the clock and refreshes update the same forecast.
  createEffect(() => {
    reset()
    setSelectedTime(null)
    stopGlide()
    view.value = 0
  })
  onCleanup(() => {
    stopGlide()
    view.disconnect(moved)
    view.disconnect(resized)
    chart.view = undefined
    chart.onSelect = undefined
  })

  const choices = metrics.slice(0, primary)
  const overflow = metrics.slice(primary)
  const popover = new Gtk.Popover({ css_classes: ["trend-metric-menu"], has_arrow: false })
  const more = (
    <menubutton
      class={metricId((id) =>
        overflow.some((candidate) => candidate.id === id)
          ? "trend-metric more active"
          : "trend-metric more",
      )}
      tooltipText={metricId(
        (id) =>
          overflow.find((candidate) => candidate.id === id)?.label ?? "More forecast measurements",
      )}
      popover={popover}
    >
      {/* A fixed label keeps the row within the panel; the menu marks the chosen measurement. */}
      <box spacing={4}>
        <label label="More" />
        <image iconName="pan-down-symbolic" pixelSize={12} />
      </box>
    </menubutton>
  ) as Gtk.MenuButton
  popover.set_child(
    (
      <box orientation={Gtk.Orientation.VERTICAL} spacing={2}>
        {overflow.map((candidate) => (
          <button
            class={metricId((id) =>
              id === candidate.id ? "trend-metric-option active" : "trend-metric-option",
            )}
            onClicked={() => {
              setMetricId(candidate.id)
              popover.popdown()
            }}
          >
            <box spacing={10}>
              <label xalign={0} hexpand label={candidate.label} />
              <image
                iconName="object-select-symbolic"
                pixelSize={14}
                opacity={metricId((id) => (id === candidate.id ? 1 : 0))}
              />
            </box>
          </button>
        ))}
      </box>
    ) as Gtk.Widget,
  )
  return (
    <box
      class={`weather-section trend-card ${className}-card`}
      orientation={Gtk.Orientation.VERTICAL}
    >
      <box class="trend-header" spacing={8}>
        <label class="section-title" xalign={0} label={title} />
        <label class="muted" xalign={1} hexpand wrap label={subtitle} />
      </box>
      <box class="trend-metrics" spacing={6}>
        {choices.map((candidate) => (
          <togglebutton
            class="trend-metric"
            active={metricId((id) => id === candidate.id)}
            onClicked={(button: Gtk.ToggleButton) => {
              if (button.active) setMetricId(candidate.id)
              else if (metricId.peek() === candidate.id) button.active = true
            }}
          >
            <label label={candidate.label} />
          </togglebutton>
        ))}
        {overflow.length ? more : <box />}
      </box>
      {scroll}
    </box>
  )
}
