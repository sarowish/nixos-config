import {
  createBinding,
  createEffect,
  createMemo,
  createState,
  For,
  onCleanup,
  type Accessor,
} from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import Pango from "gi://Pango?version=1.0"
import { sunHeight, type Coordinates } from "../services/sun-height"
import type { createWorldClocks } from "../services/world-clocks"
import {
  dayHint,
  differenceLabel,
  dropTarget,
  utcOffsetLabel,
  zoneName,
} from "../services/world-clocks-state"
import { DayLine } from "./DayLine"
import { tileGap, TileLayout } from "./TileLayout"

type WorldClocks = ReturnType<typeof createWorldClocks>
type Time = Accessor<GLib.DateTime>

const offsetMinutes = (time: GLib.DateTime) => Number(time.get_utc_offset()) / 60_000_000
const clockText = (time: GLib.DateTime) => time.format("%H:%M") ?? ""

/** The part of a day that a clock shows, or null for a time zone without a place. */
function dayAt(time: GLib.DateTime, coordinates: Coordinates | null) {
  if (!coordinates) return null
  const date = { year: time.get_year(), month: time.get_month(), day: time.get_day_of_month() }
  return {
    height: sunHeight(coordinates, date, offsetMinutes(time)),
    now: time.get_hour() * 60 + time.get_minute(),
  }
}

export function LocalClock({ now, clocks }: { now: Time; clocks: WorldClocks }) {
  const id = createMemo(() => now().get_timezone().get_identifier())
  const day = createMemo(() => dayAt(now(), clocks.coordinates(id())))
  return (
    <overlay class={day((value) => (value ? "local" : "local neutral"))}>
      <box class="content" spacing={12}>
        <box orientation={Gtk.Orientation.VERTICAL} spacing={2} hexpand valign={Gtk.Align.CENTER}>
          <label
            class="clock-name"
            xalign={0}
            ellipsize={Pango.EllipsizeMode.END}
            label={id((value) => zoneName(value).city)}
          />
          <label
            class="clock-detail"
            xalign={0}
            label={now((time) => `Local time · ${utcOffsetLabel(offsetMinutes(time))}`)}
          />
        </box>
        <label class="clock-time" label={now(clockText)} />
      </box>
      <DayLine
        $type="overlay"
        class="day-line"
        valign={Gtk.Align.END}
        $={(line) => {
          line.setup(16)
          createEffect(() => line.show_day(day()))
        }}
      />
    </overlay>
  )
}

function ClockTile({ now, id, clocks }: { now: Time; id: string; clocks: WorldClocks }) {
  const zone = GLib.TimeZone.new_identifier(id)
  const { city } = zoneName(id)
  const time = createMemo(() => now().to_timezone(zone)!)
  const day = createMemo(() => dayAt(time(), clocks.coordinates(id)))
  const light = createMemo(() => {
    const current = day()
    if (!current) return "neutral"
    return current.height(current.now) > 0 ? "day" : "night"
  })
  const hover = new Gtk.EventControllerMotion()
  const hovered = createBinding(hover, "containsPointer")
  const [focused, setFocused] = createState(false)
  const pointed = createMemo(() => hovered() || focused())
  return (
    <overlay
      name={id}
      class={light((value) => `tile ${value}`)}
      cursor={Gdk.Cursor.new_from_name("grab", null)}
    >
      {hover}
      <box class="content" orientation={Gtk.Orientation.VERTICAL} spacing={7}>
        <label
          class="clock-name"
          xalign={0}
          ellipsize={Pango.EllipsizeMode.END}
          marginEnd={pointed((value) => (value ? 24 : 0))}
          label={city}
        />
        <box>
          <label class="clock-time" xalign={0} hexpand label={time(clockText)} />
          <box class="clock-detail" orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.END}>
            <label
              xalign={1}
              label={createMemo(() => dayHint(now().format("%F")!, time().format("%F")!))}
              visible={createMemo(() => now().format("%F") !== time().format("%F"))}
            />
            <label
              xalign={1}
              label={createMemo(() =>
                pointed()
                  ? utcOffsetLabel(offsetMinutes(time()))
                  : differenceLabel(offsetMinutes(time()) - offsetMinutes(now())),
              )}
            />
          </box>
        </box>
      </box>
      <DayLine
        $type="overlay"
        class="day-line"
        valign={Gtk.Align.END}
        $={(line) => {
          line.setup(12)
          createEffect(() => line.show_day(day()))
        }}
      />
      <box $type="overlay" class="drop-mark before" halign={Gtk.Align.START} canTarget={false} />
      <box $type="overlay" class="drop-mark after" halign={Gtk.Align.END} canTarget={false} />
      <button
        $type="overlay"
        class="remove"
        halign={Gtk.Align.END}
        valign={Gtk.Align.START}
        tooltipText={`Remove ${city}`}
        cursor={Gdk.Cursor.new_from_name("pointer", null)}
        opacity={pointed((value) => (value ? 1 : 0))}
        canTarget={pointed}
        onStateFlagsChanged={(button: Gtk.Button) =>
          setFocused((button.get_state_flags() & Gtk.StateFlags.FOCUS_VISIBLE) !== 0)
        }
        onClicked={() => clocks.remove(id)}
      >
        <image iconName="window-close-symbolic" pixelSize={12} />
      </button>
    </overlay>
  )
}

// Takes the place of a time zone in the list of tiles.
const addClock = "add-clock"

function clearDropMark(tile: Gtk.Widget) {
  tile.remove_css_class("drop-before")
  tile.remove_css_class("drop-after")
}

/** The saved clocks, which can be dragged into another order, and a last tile that adds one. */
export function ClockTiles({
  now,
  clocks,
  onAdd,
}: {
  now: Time
  clocks: WorldClocks
  onAdd: () => void
}) {
  const list = (
    <box class="tiles" layoutManager={new TileLayout()}>
      {/* When the list changes, `For` puts its widgets behind any others, so the button is one too. */}
      <For each={clocks.saved((ids) => [...ids, addClock])}>
        {(id: string) =>
          id === addClock ? (
            <button class="add-clock" sensitive={clocks.catalog.length > 0} onClicked={onAdd}>
              <label label="Add clock" />
            </button>
          ) : (
            <ClockTile now={now} clocks={clocks} id={id} />
          )
        }
      </For>
    </box>
  ) as Gtk.Box
  let drag: { tile: Gtk.Widget; x: number; y: number; active: boolean } | undefined
  let target: { tile: Gtk.Widget; after: boolean } | undefined
  let tick: number | undefined

  function clearTarget() {
    if (target) clearDropMark(target.tile)
    target = undefined
  }
  function cancel() {
    drag?.tile.remove_css_class("dragging")
    drag?.tile.set_cursor_from_name("grab")
    drag = undefined
    clearTarget()
    if (tick !== undefined) scroller.remove_tick_callback(tick)
    tick = undefined
  }
  const inside = (x: number, y: number) =>
    x >= 0 && x < scroller.get_width() && y >= 0 && y < scroller.get_height()
  function updateTarget(x: number, y: number) {
    clearTarget()
    if (!inside(x, y)) return
    const tiles: Gtk.Widget[] = []
    for (let tile = list.get_first_child(); tile; tile = tile.get_next_sibling()) tiles.push(tile)
    const bounds = tiles.map((tile) => {
      const [, area] = tile.compute_bounds(scroller)
      return {
        x: area.get_x(),
        y: area.get_y(),
        width: area.get_width(),
        height: area.get_height(),
      }
    })
    const drop = dropTarget(bounds, x, y, tileGap)
    if (!drop) return
    target = { tile: tiles[drop.index], after: drop.after }
    target.tile.add_css_class(drop.after ? "drop-after" : "drop-before")
  }
  const gesture = (
    <Gtk.GestureDrag
      button={1}
      propagationPhase={Gtk.PropagationPhase.CAPTURE}
      onDragBegin={(gesture, x, y) => {
        cancel()
        let tile = scroller.pick(x, y, Gtk.PickFlags.DEFAULT)
        while (tile && tile.get_parent() !== list && !(tile instanceof Gtk.Button))
          tile = tile.get_parent()
        if (!tile || tile instanceof Gtk.Button) {
          gesture.set_state(Gtk.EventSequenceState.DENIED)
          return
        }
        drag = { tile, x, y, active: false }
      }}
      onDragUpdate={(gesture, dx, dy) => {
        if (!drag) return
        if (!drag.active) {
          if (!scroller.drag_check_threshold(drag.x, drag.y, drag.x + dx, drag.y + dy)) return
          drag.active = true
          drag.tile.add_css_class("dragging")
          drag.tile.set_cursor_from_name("grabbing")
          gesture.set_state(Gtk.EventSequenceState.CLAIMED)
          let lastFrame = 0
          tick = scroller.add_tick_callback((_widget, clock) => {
            const frame = clock.get_frame_time()
            const elapsed = lastFrame ? Math.min((frame - lastFrame) / 1_000_000, 0.05) : 0
            lastFrame = frame
            const [, dx, dy] = gesture.get_offset()
            const x = drag!.x + dx
            const y = drag!.y + dy
            if (inside(x, y)) {
              const edge = 24
              const speed = y < edge ? y - edge : Math.max(0, y - scroller.get_height() + edge)
              const adjustment = scroller.vadjustment
              adjustment.value = Math.max(
                adjustment.lower,
                Math.min(
                  adjustment.upper - adjustment.page_size,
                  adjustment.value + speed * 20 * elapsed,
                ),
              )
            }
            updateTarget(x, y)
            return true
          })
        }
        updateTarget(drag.x + dx, drag.y + dy)
      }}
      onDragEnd={(gesture, dx, dy) => {
        const source = drag
        const event = gesture.get_current_event()?.get_event_type()
        const released = event === Gdk.EventType.BUTTON_RELEASE || event === Gdk.EventType.TOUCH_END
        if (source?.active && released) updateTarget(source.x + dx, source.y + dy)
        const drop = target
        cancel()
        if (source?.active && released && drop)
          clocks.move(source.tile.name, drop.tile.name, drop.after)
      }}
      onCancel={cancel}
    />
  ) as Gtk.GestureDrag
  // A local gesture works inside the popover's grab without starting a Wayland data transfer.
  const scroller = (
    <scrolledwindow
      hscrollbarPolicy={Gtk.PolicyType.NEVER}
      vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
      propagateNaturalHeight
      onUnmap={cancel}
    >
      {gesture}
      {list}
    </scrolledwindow>
  ) as Gtk.ScrolledWindow
  onCleanup(cancel)
  return scroller
}
