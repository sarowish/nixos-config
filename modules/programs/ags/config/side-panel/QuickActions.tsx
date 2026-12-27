import { createComputed, createEffect, createState, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import bell from "inline:./icons/panel-bell-symbolic.svg"
import bellDisabled from "inline:./icons/panel-bell-disabled-symbolic.svg"
import type { Notifications } from "../services/notifications"
import type { createPower } from "../services/power"
import { formatDuration, isRestart, localDate, minutesUntil } from "../services/power-state"
import { bundledIcons } from "./bundled-icons"
import { GlidingSwap } from "./GlidingSwap"
import { createPowerBar } from "./PowerBar"
import { clockTime, createShutdownEditor } from "./ShutdownEditor"

// The icon theme only has a sheet of paper for notifications.
const registerPanelIcons = bundledIcons("panel-icons", {
  "panel-bell-symbolic": bell,
  "panel-bell-disabled-symbolic": bellDisabled,
})

function Tile({
  name,
  icon,
  state,
  active,
  tooltip,
  sensitive = true,
  onClicked,
  $,
}: {
  name: string | Accessor<string>
  icon: string | Accessor<string>
  // Without a state, an arrow says that the tile leads somewhere else.
  state?: Accessor<string>
  active?: Accessor<boolean>
  tooltip: string | Accessor<string>
  sensitive?: boolean | Accessor<boolean>
  onClicked: () => void
  $?: (button: Gtk.Button) => void
}) {
  return (
    <button
      class={active ? active((value) => (value ? "tile active" : "tile")) : "tile"}
      tooltipText={tooltip}
      sensitive={sensitive}
      onClicked={onClicked}
      $={$}
    >
      <box orientation={Gtk.Orientation.VERTICAL} spacing={5}>
        <box spacing={6}>
          <image iconName={icon} pixelSize={16} />
          {state ? (
            <label class="tile-state" xalign={0} label={state} />
          ) : (
            <image
              class="row-arrow"
              iconName="go-next-symbolic"
              pixelSize={11}
              hexpand
              halign={Gtk.Align.END}
            />
          )}
        </box>
        <label class="tile-name" xalign={0} label={name} />
      </box>
    </button>
  )
}

/** The tiles and the power bar, or the shutdown editor in their place. */
export function createQuickActions({
  power,
  notifications,
  now,
  open,
  onOpenWallpapers,
  onClose,
}: {
  power: ReturnType<typeof createPower>
  notifications: Notifications
  now: Accessor<number>
  open: Accessor<boolean>
  onOpenWallpapers: () => void
  onClose: () => void
}) {
  registerPanelIcons()
  const [editing, setEditing] = createState(false)
  createEffect(() => {
    if (!open()) setEditing(false)
  })
  let timer!: Gtk.Button
  function closeEditor() {
    if (!editing.peek()) return false
    setEditing(false)
    timer.grab_focus()
    return true
  }
  const powerBar = createPowerBar({ power, open, onClose })

  let tileRow!: Gtk.Box
  const errorLabel = (
    <label class="error" wrap xalign={0} visible={power.error(Boolean)} label={power.error} />
  ) as Gtk.Label
  const tiles = (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={8} valign={Gtk.Align.END}>
      <box homogeneous spacing={8} $={(box: Gtk.Box) => (tileRow = box)}>
        <Tile
          name="Do not disturb"
          icon={notifications.dnd((value) =>
            value ? "panel-bell-disabled-symbolic" : "panel-bell-symbolic",
          )}
          state={notifications.dnd((value) => (value ? "On" : "Off"))}
          active={notifications.dnd}
          tooltip="Critical notifications still appear"
          onClicked={() => notifications.toggleDnd()}
          $={(button) =>
            createEffect(() =>
              button.update_state([Gtk.AccessibleState.PRESSED], [notifications.dnd() ? 1 : 0]),
            )
          }
        />
        <Tile
          name={power.schedule((value) => (isRestart(value) ? "Restart timer" : "Shutdown timer"))}
          icon="alarm-symbolic"
          state={createComputed(() => {
            const schedule = power.schedule()
            if (!schedule) return "Not set"
            const today = localDate(schedule.when) === localDate(now())
            return clockTime(schedule.when, today ? "%H:%M" : "%a %H:%M")
          })}
          active={power.schedule((value) => value !== null)}
          tooltip={createComputed(() => {
            const schedule = power.schedule()
            if (!power.available()) return "Power management is unavailable"
            if (!schedule) return "Shut down at a later time"
            const minutes = minutesUntil(schedule.when, now())
            const day = clockTime(schedule.when, "%A, %-d %B at %H:%M")
            return minutes > 0 ? `In ${formatDuration(minutes)} · ${day}` : "Due now"
          })}
          sensitive={createComputed(() => power.available() && !power.busy())}
          onClicked={() => setEditing(true)}
          $={(button) => (timer = button)}
        />
        <Tile
          name="Wallpapers"
          icon="preferences-desktop-wallpaper-symbolic"
          tooltip="Choose a background and accent"
          onClicked={onOpenWallpapers}
        />
      </box>
      {errorLabel}
      {powerBar.widget}
    </box>
  ) as Gtk.Box
  const editor = createShutdownEditor({ power, open: editing, onClose: () => void closeEditor() })
  const views = new GlidingSwap()
  views.setup(tiles, editor.widget)
  createEffect(() => {
    views.show_second(editing())
    if (editing()) editor.focus()
  })
  onCleanup(() => views.teardown())

  return {
    widget: views,
    /** What is in it now, from top to bottom. */
    rows: () => (editing.peek() ? [editor.widget] : [tileRow, errorLabel, powerBar.widget]),
    /** Leaves the shutdown editor or an unanswered power question. */
    cancel: () => closeEditor() || powerBar.cancel(),
  }
}
