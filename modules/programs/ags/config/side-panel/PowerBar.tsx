import { createComputed, createEffect, createState, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import type { createPower, PowerAction } from "../services/power"

const actions: { action: PowerAction; label: string; icon: string; question?: string }[] = [
  {
    action: "logout",
    label: "Log out",
    icon: "system-log-out-symbolic",
    question: "Log out now?",
  },
  { action: "suspend", label: "Suspend", icon: "media-playback-pause-symbolic" },
  { action: "reboot", label: "Restart", icon: "view-refresh-symbolic", question: "Restart now?" },
  {
    action: "poweroff",
    label: "Shut down",
    icon: "system-shutdown-symbolic",
    question: "Shut down now?",
  },
]
// The confirm button can appear under the pointer, where a double click would press it.
const confirmDelayUs = 500_000

/** The session actions. Those that end the session ask first, in the place of the buttons. */
export function createPowerBar({
  power,
  open,
  onClose,
}: {
  power: ReturnType<typeof createPower>
  open: Accessor<boolean>
  onClose: () => void
}) {
  const [asking, setAsking] = createState(false)
  // Kept after the question is gone, so its text stays while it fades out.
  const [asked, setAsked] = createState(actions[0])
  let askedAt = 0
  let askedFrom: Gtk.Button | undefined
  createEffect(() => {
    if (!open()) setAsking(false)
  })

  async function act(action: PowerAction) {
    if (await power.act(action)) onClose()
    else setAsking(false)
  }
  function ask(item: (typeof actions)[number], button: Gtk.Button) {
    askedAt = GLib.get_monotonic_time()
    askedFrom = button
    setAsked(item)
    setAsking(true)
    cancel.grab_focus()
  }
  function stopAsking() {
    if (!asking.peek()) return false
    setAsking(false)
    askedFrom?.grab_focus()
    return true
  }

  const buttons = (
    <box homogeneous>
      {actions.map((item) => (
        <button
          class="power-action"
          sensitive={createComputed(
            () => !power.busy() && (item.action === "logout" || power.available()),
          )}
          onClicked={(button: Gtk.Button) =>
            item.question ? ask(item, button) : void act(item.action)
          }
        >
          <box orientation={Gtk.Orientation.VERTICAL} spacing={5}>
            <image iconName={item.icon} pixelSize={18} />
            <label label={item.label} />
          </box>
        </button>
      ))}
    </box>
  ) as Gtk.Box
  const cancel = (
    <button valign={Gtk.Align.CENTER} label="Cancel" onClicked={() => void stopAsking()} />
  ) as Gtk.Button
  const confirmation = (
    <box class="power-confirmation" spacing={8} sensitive={power.busy((value) => !value)}>
      <label
        class="section-title"
        xalign={0}
        hexpand
        label={asked((item) => item.question ?? "")}
      />
      {cancel}
      <button
        class="primary"
        valign={Gtk.Align.CENTER}
        label={asked((item) => item.label)}
        onClicked={() => {
          if (GLib.get_monotonic_time() - askedAt >= confirmDelayUs) void act(asked.peek().action)
        }}
      />
    </box>
  ) as Gtk.Box
  // Both views keep the same size, so nothing around them moves.
  const bar = new Gtk.Stack({
    css_classes: ["power-bar"],
    transition_type: Gtk.StackTransitionType.CROSSFADE,
    transition_duration: 120,
  })
  bar.add_child(buttons)
  bar.add_child(confirmation)
  createEffect(() => {
    bar.visible_child = asking() ? confirmation : buttons
  })

  return { widget: bar, cancel: stopAsking }
}
