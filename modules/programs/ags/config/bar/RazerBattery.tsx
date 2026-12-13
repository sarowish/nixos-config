import { createEffect, For } from "ags"
import { Gtk } from "ags/gtk4"
import type { createRazerBattery } from "../services/razer-battery"
import { batteryIcon, isLowBattery } from "../services/razer-battery-state"

function RazerBatteryItem({
  serial,
  razer,
}: {
  serial: string
  razer: ReturnType<typeof createRazerBattery>
}) {
  const device = razer.devices((list) => list.find((item) => item.serial === serial))

  const button = (
    <button
      class={device((item) => {
        const classes = ["RazerBatteryItem"]
        if (item && isLowBattery(item)) classes.push("low")
        if (item?.stale) classes.push("stale")
        return classes.join(" ")
      })}
      focusable={false}
      onClicked={() => void razer.refresh()}
    >
      <box spacing={4}>
        <label
          class={device((item) =>
            item && isLowBattery(item) ? "status-icon" : "status-icon accent",
          )}
          label={device((item) => (item ? batteryIcon(item.percentage, item.charging) : ""))}
        />
        <label label={device((item) => (item ? `${item.percentage}%` : ""))} />
      </box>
    </button>
  ) as Gtk.Button

  createEffect(() => {
    const item = device()
    if (!item) return
    const status = item.stale ? "asleep" : item.charging ? "charging" : "discharging"
    button.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [`${item.name} battery ${item.percentage}%, ${status}`],
    )
  })

  return button
}

export default function RazerBattery({ razer }: { razer: ReturnType<typeof createRazerBattery> }) {
  const serials = razer.devices((list) => list.map((device) => device.serial))
  return (
    <box class="RazerBattery" spacing={8} visible={razer.devices((list) => list.length > 0)}>
      <For each={serials}>{(serial) => <RazerBatteryItem serial={serial} razer={razer} />}</For>
    </box>
  )
}
