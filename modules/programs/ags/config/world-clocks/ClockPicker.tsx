import {
  createBinding,
  createEffect,
  createMemo,
  createRoot,
  createState,
  onCleanup,
  type Accessor,
} from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import Pango from "gi://Pango?version=1.0"
import type { createWorldClocks } from "../services/world-clocks"
import {
  differenceLabel,
  matchesZone,
  utcOffsetLabel,
  zoneName,
} from "../services/world-clocks-state"
import { tileGap } from "./TileLayout"
import { clockText, offsetMinutes } from "./time"

function ResultRow({
  id,
  now,
  position,
}: {
  id: Accessor<string>
  now: Accessor<GLib.DateTime>
  position: Accessor<number>
}) {
  const zone = createMemo(() => GLib.TimeZone.new_identifier(id()))
  const time = createMemo(() => now().to_timezone(zone())!)
  const hover = new Gtk.EventControllerMotion()
  const hovered = createBinding(hover, "containsPointer")
  return (
    <box class={position((value) => (value === 0 ? "result first" : "result"))} spacing={10}>
      {hover}
      <box orientation={Gtk.Orientation.VERTICAL} spacing={1} hexpand valign={Gtk.Align.CENTER}>
        <label
          class="clock-name"
          xalign={0}
          ellipsize={Pango.EllipsizeMode.END}
          label={id((value) => zoneName(value).city)}
        />
        <label
          class="clock-detail"
          xalign={0}
          ellipsize={Pango.EllipsizeMode.END}
          label={id((value) => zoneName(value).region)}
          visible={id((value) => zoneName(value).region !== "")}
        />
      </box>
      <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER}>
        <label class="clock-time" xalign={1} label={time(clockText)} />
        <label
          class="clock-detail"
          xalign={1}
          label={createMemo(() =>
            hovered()
              ? utcOffsetLabel(offsetMinutes(time()))
              : differenceLabel(offsetMinutes(time()) - offsetMinutes(now())),
          )}
        />
      </box>
    </box>
  ) as Gtk.Widget
}

/**
 * A search for the time zones that have no clock yet. Enter adds the first result, which is
 * highlighted. `onDone` runs after a clock was added and when the search is left without one.
 */
export function ClockPicker({
  now,
  clocks,
  onDone,
}: {
  now: Accessor<GLib.DateTime>
  clocks: ReturnType<typeof createWorldClocks>
  onDone: () => void
}) {
  const entry = new Gtk.Entry({
    placeholder_text: "Search cities or time zones",
    has_frame: false,
    hexpand: true,
  })
  const filter = new Gtk.CustomFilter()
  filter.set_filter_func((item) => {
    const id = (item as Gtk.StringObject).string
    return !clocks.saved.peek().includes(id) && matchesZone(id, entry.text)
  })
  const results = new Gtk.FilterListModel({
    model: Gtk.StringList.new(clocks.catalog.map((zone) => zone.id)),
    filter,
  })
  const refilter = () => filter.changed(Gtk.FilterChange.DIFFERENT)
  createEffect(() => {
    clocks.saved()
    refilter()
  })

  const rows = new Map<Gtk.ListItem, { show: (id: string) => void; dispose: () => void }>()
  const factory = new Gtk.SignalListItemFactory()
  const signals = [
    factory.connect("setup", (_factory, object) => {
      const item = object as Gtk.ListItem
      createRoot((dispose) => {
        const [id, show] = createState("UTC")
        item.child = ResultRow({ id, now, position: createBinding(item, "position") }) as Gtk.Widget
        rows.set(item, { show, dispose })
      })
    }),
    factory.connect("bind", (_factory, object) => {
      const item = object as Gtk.ListItem
      rows.get(item)?.show((item.item as Gtk.StringObject).string)
    }),
    factory.connect("teardown", (_factory, object) => {
      const item = object as Gtk.ListItem
      rows.get(item)?.dispose()
      rows.delete(item)
    }),
  ]

  function add(position: number) {
    const item = results.get_item(position) as Gtk.StringObject | null
    if (item && clocks.add(item.string)) onDone()
  }
  const list = new Gtk.ListView({
    model: new Gtk.NoSelection({ model: results }),
    factory,
    single_click_activate: true,
  })
  const activated = list.connect("activate", (_list, position) => add(position))
  const changed = entry.connect("changed", () => {
    refilter()
    scroller.vadjustment.value = 0
  })
  const entered = entry.connect("activate", () => add(0))
  onCleanup(() => {
    entry.disconnect(changed)
    entry.disconnect(entered)
    list.disconnect(activated)
    for (const signal of signals) factory.disconnect(signal)
    for (const { dispose } of rows.values()) dispose()
    rows.clear()
    filter.set_filter_func(null)
  })

  const scroller = (
    <scrolledwindow
      hscrollbarPolicy={Gtk.PolicyType.NEVER}
      vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
      minContentHeight={260}
      vexpand
    >
      {list}
    </scrolledwindow>
  ) as Gtk.ScrolledWindow
  const page = (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={tileGap}>
      <box class="search-field" spacing={9}>
        <button
          class="back"
          valign={Gtk.Align.CENTER}
          tooltipText="Back to clocks"
          onClicked={onDone}
        >
          <image iconName="go-previous-symbolic" pixelSize={16} />
        </button>
        {entry}
      </box>
      <overlay>
        {scroller}
        <label
          $type="overlay"
          class="empty"
          label="No time zones found"
          canTarget={false}
          visible={createBinding(results, "nItems").as((count) => count === 0)}
        />
      </overlay>
    </box>
  ) as Gtk.Widget
  return {
    page,
    /** Clears the search and moves the focus to it. Call it when the page is visible. */
    start() {
      entry.text = ""
      scroller.vadjustment.value = 0
      entry.grab_focus()
    },
  }
}
