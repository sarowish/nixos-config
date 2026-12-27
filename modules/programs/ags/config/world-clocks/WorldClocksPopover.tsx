import { createBinding, createEffect, createMemo, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import type { createWorldClocks } from "../services/world-clocks"
import { matchesZone, zoneName } from "../services/world-clocks-state"
import PopupWindow, { above, barBounds } from "../widgets/PopupWindow"
import { ClockTiles, LocalClock } from "./ClockTiles"
import { tileGap } from "./TileLayout"

type WorldClocks = ReturnType<typeof createWorldClocks>

// The space that the popup keeps from the bar and from the top of the screen.
const screenGap = 8

function clockDetail(time: GLib.DateTime, detail: string) {
  const offset = time.format("UTC%:z") ?? ""
  return detail ? `${offset} · ${detail}` : offset
}

export default function WorldClocksPopover({
  anchor,
  now,
  clocks,
  open,
  onClose,
}: {
  anchor: Gtk.Widget
  now: Accessor<GLib.DateTime>
  clocks: WorldClocks
  open: Accessor<boolean>
  onClose: () => void
}) {
  const minute = createMemo(() => {
    const time = now()
    return `${time.format("%F %H:%M %z")} ${time.get_timezone().get_identifier()}`
  })
  const current = createMemo(() => {
    minute()
    return now.peek()
  })
  const stack = new Gtk.Stack({ hhomogeneous: true, vhomogeneous: false })
  const search = new Gtk.SearchEntry({
    placeholder_text: "Search cities or time zones",
    hexpand: true,
    search_delay: 0,
  })
  const filter = new Gtk.CustomFilter()
  filter.set_filter_func((item) => {
    const id = (item as Gtk.StringObject).string
    return !clocks.saved.peek().includes(id) && matchesZone(id, search.text)
  })
  const results = new Gtk.FilterListModel({
    model: Gtk.StringList.new(clocks.catalog.map((zone) => zone.id)),
    filter,
  })
  const factory = new Gtk.SignalListItemFactory()
  const boundRows = new Map<Gtk.ListItem, () => void>()
  const setup = factory.connect("setup", (_factory, object) => {
    const item = object as Gtk.ListItem
    const labels = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 3, hexpand: true })
    labels.append(new Gtk.Label({ css_classes: ["clock-name"], xalign: 0 }))
    labels.append(new Gtk.Label({ css_classes: ["clock-detail"], xalign: 0 }))
    const row = new Gtk.Box({ spacing: 12 })
    row.append(labels)
    row.append(
      new Gtk.Image({ icon_name: "list-add-symbolic", pixel_size: 14, css_classes: ["add-icon"] }),
    )
    item.child = row
  })
  const bind = factory.connect("bind", (_factory, object) => {
    const item = object as Gtk.ListItem
    const zone = zoneName((item.item as Gtk.StringObject).string)
    const labels = item.child!.get_first_child()!
    const city = labels.get_first_child() as Gtk.Label
    const region = labels.get_last_child() as Gtk.Label
    city.label = zone.city
    const timezone = GLib.TimeZone.new_identifier(zone.id)
    const update = () => {
      region.label = clockDetail(current.peek().to_timezone(timezone)!, zone.region)
    }
    boundRows.set(item, update)
    update()
    item.child!.tooltip_text = `Add ${zone.city}`
  })
  const unbind = factory.connect("unbind", (_factory, object) => {
    boundRows.delete(object as Gtk.ListItem)
  })
  createEffect(() => {
    current()
    for (const update of boundRows.values()) update()
  })
  function add(position: number) {
    const item = results.get_item(position) as Gtk.StringObject | null
    if (item && clocks.add(item.string)) stack.visible_child_name = "clocks"
  }
  const list = new Gtk.ListView({
    model: new Gtk.NoSelection({ model: results }),
    factory,
    single_click_activate: true,
  })
  const activate = list.connect("activate", (_list, position) => add(position))
  const changed = search.connect("search-changed", () => filter.changed(Gtk.FilterChange.DIFFERENT))
  const entered = search.connect("activate", () => {
    filter.changed(Gtk.FilterChange.DIFFERENT)
    add(0)
  })
  const count = createBinding(results, "nItems")
  createEffect(() => {
    clocks.saved()
    filter.changed(Gtk.FilterChange.DIFFERENT)
  })
  onCleanup(() => {
    search.disconnect(changed)
    search.disconnect(entered)
    list.disconnect(activate)
    factory.disconnect(setup)
    factory.disconnect(bind)
    factory.disconnect(unbind)
    boundRows.clear()
    filter.set_filter_func(null)
  })

  const tiles = ClockTiles({
    now: current,
    clocks,
    onAdd: () => {
      search.text = ""
      filter.changed(Gtk.FilterChange.DIFFERENT)
      stack.visible_child_name = "picker"
      search.grab_focus()
    },
  })
  stack.add_named(
    (
      <box orientation={Gtk.Orientation.VERTICAL} spacing={tileGap}>
        <LocalClock now={current} clocks={clocks} />
        {tiles}
      </box>
    ) as Gtk.Widget,
    "clocks",
  )
  stack.add_named(
    (
      <box class="picker" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
        <box spacing={8}>
          <button
            class="back"
            tooltipText="Back to clocks"
            onClicked={() => {
              stack.visible_child_name = "clocks"
            }}
          >
            <image iconName="go-previous-symbolic" pixelSize={16} />
          </button>
          <label class="heading" label="Add clock" />
        </box>
        {search}
        <label
          class="empty"
          label="No time zones found"
          heightRequest={240}
          visible={count((n) => n === 0)}
        />
        <scrolledwindow
          hscrollbarPolicy={Gtk.PolicyType.NEVER}
          vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
          overlayScrolling={false}
          minContentHeight={240}
          maxContentHeight={240}
          visible={count((n) => n > 0)}
        >
          {list}
        </scrolledwindow>
      </box>
    ) as Gtk.Widget,
    "picker",
  )

  const card = (
    <box
      class="world-clocks-card SoftCard"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      sensitive={open}
    >
      {stack}
      <label
        class="error"
        label={clocks.error}
        visible={clocks.error((message) => !!message)}
        wrap
        xalign={0}
      />
    </box>
  ) as Gtk.Box
  // The tiles scroll when there are more than fit between the bar and the top of the screen.
  function limitHeight() {
    const bar = barBounds(anchor)
    if (!bar) return
    const height = (widget: Gtk.Widget) => widget.measure(Gtk.Orientation.VERTICAL, -1)[1]
    tiles.max_content_height = -1
    const others = height(card) - height(tiles)
    tiles.max_content_height = Math.max(120, Math.floor(bar.y) - 2 * screenGap - others)
  }
  createEffect(() => {
    if (!open()) return
    stack.visible_child_name = "clocks"
    limitHeight()
  })
  const stopped = search.connect("stop-search", onClose)
  onCleanup(() => search.disconnect(stopped))
  const popup = PopupWindow({
    place: above(anchor),
    child: card,
    open,
    motion: "grow",
    onClose,
    name: "world-clocks",
    className: "WorldClocksPopover",
  })
  // GTK focuses the first button of a new window, which removes a clock.
  const shown = popup.window.connect_after("show", () => popup.window.set_focus(null))
  onCleanup(() => popup.window.disconnect(shown))
  return popup
}
