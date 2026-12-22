import { createComputed, createEffect, createState, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import type { createPower, PowerAction } from "../services/power"
import { formatDuration, isRestart, minutesUntil } from "../services/power-state"
import ShutdownEditor, { clockTime } from "./ShutdownEditor"

const actions: { action: PowerAction; label: string; icon: string; confirm: string }[] = [
  {
    action: "logout",
    label: "Log out",
    icon: "system-log-out-symbolic",
    confirm: "Quit niri and end this session?",
  },
  { action: "suspend", label: "Suspend", icon: "media-playback-pause-symbolic", confirm: "" },
  {
    action: "reboot",
    label: "Restart",
    icon: "view-refresh-symbolic",
    confirm: "Restart this computer?",
  },
  {
    action: "poweroff",
    label: "Shut down",
    icon: "system-shutdown-symbolic",
    confirm: "Shut down this computer?",
  },
]

export function createPowerControls({
  power,
  now,
  open,
  onClose,
}: {
  power: ReturnType<typeof createPower>
  now: Accessor<number>
  open: Accessor<boolean>
  onClose: () => void
}) {
  const [editing, setEditing] = createState(false)
  const [confirm, setConfirm] = createState<PowerAction | null>(null)
  createEffect(() => {
    if (!open()) {
      setConfirm(null)
      setEditing(false)
    }
  })
  const enabled = createComputed(() => power.available() && !power.busy())
  async function act(action: PowerAction) {
    if (await power.act(action)) {
      setConfirm(null)
      onClose()
    }
  }

  const widget = (
    <box class="power-section" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
      <box spacing={8}>
        <label class="section-title" xalign={0} hexpand label="Power & session" />
        <label class="muted" visible={power.busy} label="Working…" />
      </box>
      <button
        class="schedule-shortcut"
        visible={editing((value) => !value)}
        sensitive={enabled}
        tooltipText={createComputed(() => {
          const schedule = power.schedule()
          if (!schedule) return "Shut down at a later time"
          const minutes = minutesUntil(schedule.when, now())
          return minutes > 0 ? `In ${formatDuration(minutes)}` : "Due now"
        })}
        onClicked={() => {
          setConfirm(null)
          setEditing(true)
        }}
      >
        <box spacing={10}>
          <image iconName="alarm-symbolic" pixelSize={18} />
          <label
            xalign={0}
            hexpand
            label={power.schedule((value) =>
              value
                ? `${isRestart(value) ? "Restart" : "Shutdown"} · ${clockTime(value.when, "%a %-d %b, %H:%M")}`
                : "Schedule shutdown",
            )}
          />
          <image class="row-arrow" iconName="go-next-symbolic" pixelSize={14} />
        </box>
      </button>
      <box visible={editing}>
        <ShutdownEditor power={power} open={editing} onClose={() => setEditing(false)} />
      </box>
      <label
        class="error"
        wrap
        xalign={0}
        visible={createComputed(() => Boolean(power.error()) && !editing())}
        label={power.error}
      />
      <label
        class="muted"
        wrap
        xalign={0}
        visible={power.available((value) => !value)}
        label="Power management is unavailable."
      />
      <box class="power-actions" homogeneous spacing={6}>
        {actions.map(({ action, label, icon, confirm: message }) => (
          <button
            tooltipText={label}
            sensitive={createComputed(
              () => !power.busy() && (action === "logout" || power.available()),
            )}
            onClicked={() => {
              setEditing(false)
              if (message) setConfirm(confirm.peek() === action ? null : action)
              else void act(action)
            }}
          >
            <box orientation={Gtk.Orientation.VERTICAL} spacing={7}>
              <image iconName={icon} pixelSize={20} />
              <label label={label} />
            </box>
          </button>
        ))}
      </box>
      <revealer
        revealChild={confirm((value) => value !== null)}
        transitionType={Gtk.RevealerTransitionType.SLIDE_UP}
      >
        <box orientation={Gtk.Orientation.VERTICAL} spacing={10}>
          <label
            xalign={0}
            wrap
            label={confirm((value) => actions.find((item) => item.action === value)?.confirm ?? "")}
          />
          <box homogeneous spacing={8} sensitive={power.busy((value) => !value)}>
            <button label="Cancel" onClicked={() => setConfirm(null)} />
            <button
              class="destructive"
              label={confirm(
                (value) => actions.find((item) => item.action === value)?.label ?? "Confirm",
              )}
              onClicked={() => {
                const action = confirm.peek()
                if (action) void act(action)
              }}
            />
          </box>
        </box>
      </revealer>
    </box>
  ) as Gtk.Box

  return {
    widget,
    /** Closes the shutdown editor, if it is open. */
    cancelEdit() {
      if (!editing.peek()) return false
      setEditing(false)
      return true
    },
  }
}
