import { createEffect, createMemo, createState, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import PopupWindow, { above } from "../widgets/PopupWindow"
import { monthDates } from "./dates"

function monthTitle(date: Date, format: string) {
  const first = GLib.DateTime.new_utc(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 12, 0, 0)
  return first.format(format) ?? ""
}

export default function CalendarPopover({
  anchor,
  now,
  open,
  onClose,
}: {
  anchor: Gtk.Widget
  now: Accessor<GLib.DateTime>
  open: Accessor<boolean>
  onClose: () => void
}) {
  function currentMonth() {
    const time = now.peek()
    return new Date(Date.UTC(time.get_year(), time.get_month() - 1, 1))
  }
  const [month, setMonth] = createState(currentMonth())
  const today = createMemo(() => now().format("%F") ?? "")
  const away = createMemo(() => !today().startsWith(month().toISOString().slice(0, 7)))
  const resetMonth = () => setMonth(currentMonth())
  createEffect(() => {
    if (open()) resetMonth()
  })
  function moveMonth(offset: number) {
    const current = month.peek()
    setMonth(new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + offset, 1)))
  }

  const grid = new Gtk.Grid({ column_homogeneous: true, row_spacing: 2 })
  // Lies behind the days of the current week.
  const week = new Gtk.Box({ css_classes: ["week"] })
  grid.attach(week, 0, 1, 7, 1)
  const weekPlace = grid.layout_manager!.get_layout_child(week) as Gtk.GridLayoutChild
  for (const [column, name] of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].entries()) {
    grid.attach(
      new Gtk.Label({
        label: name,
        css_classes: column > 4 ? ["day-name", "weekend"] : ["day-name"],
        height_request: 24,
      }),
      column,
      0,
      1,
      1,
    )
  }
  const days = Array.from({ length: 42 }, (_, index) => {
    const label = new Gtk.Label({
      halign: Gtk.Align.CENTER,
      width_request: 34,
      height_request: 34,
    })
    grid.attach(label, index % 7, Math.floor(index / 7) + 1, 1, 1)
    return label
  })

  createEffect(() => {
    const displayed = month()
    const todayKey = today()
    week.visible = false
    monthDates(displayed.getUTCFullYear(), displayed.getUTCMonth()).forEach((date, index) => {
      const localDate = GLib.DateTime.new_utc(
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        date.getUTCDate(),
        12,
        0,
        0,
      )
      const classes = ["day"]
      if (index % 7 > 4) classes.push("weekend")
      if (date.getUTCMonth() !== displayed.getUTCMonth()) classes.push("outside")
      if (localDate.format("%F") === todayKey) {
        classes.push("today")
        weekPlace.row = Math.floor(index / 7) + 1
        week.visible = true
      }
      days[index].label = String(date.getUTCDate())
      days[index].css_classes = classes
      days[index].tooltip_text = localDate.format("%A, %-d %B %Y")
    })
  })

  const card = (
    <box
      class="calendar-card SoftCard"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={11}
      sensitive={open}
    >
      <box class="header" spacing={6}>
        <button
          class="month"
          tooltipText="Return to the current month"
          onClicked={resetMonth}
          halign={Gtk.Align.START}
          hexpand
        >
          <box spacing={5}>
            <label label={month((date) => monthTitle(date, "%B"))} />
            <label class="year" label={month((date) => monthTitle(date, "%Y"))} />
          </box>
        </button>
        <button class="return" visible={away} onClicked={resetMonth} label="Today" />
        <box class="nav" overflow={Gtk.Overflow.HIDDEN}>
          <button tooltipText="Previous month" onClicked={() => moveMonth(-1)}>
            <image iconName="pan-start-symbolic" pixelSize={16} />
          </button>
          <button tooltipText="Next month" onClicked={() => moveMonth(1)}>
            <image iconName="pan-end-symbolic" pixelSize={16} />
          </button>
        </box>
      </box>
      {grid}
    </box>
  ) as Gtk.Box
  return PopupWindow({
    place: above(anchor),
    child: card,
    open,
    motion: "grow",
    onClose,
    name: "calendar",
    className: "CalendarPopover",
  })
}
