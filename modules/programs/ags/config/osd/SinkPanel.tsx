import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { createVolumeOsd } from "../services/volume-osd"

export default function SinkPanel({
  volumeOsd,
  visible,
}: {
  volumeOsd: ReturnType<typeof createVolumeOsd>
  visible?: boolean
}) {
  return (
    <box
      class="sink-panel SoftCard"
      visible={visible ?? volumeOsd.mode.as((mode) => mode !== "volume")}
      valign={Gtk.Align.CENTER}
      spacing={11}
    >
      <image
        class="sink-icon"
        iconName={volumeOsd.output.as((output) => output?.icon ?? "audio-speakers-symbolic")}
        pixelSize={20}
      />
      <label
        class="sink-name"
        label={volumeOsd.output.as((output) => output?.name ?? "Unknown output")}
        ellipsize={Pango.EllipsizeMode.END}
        maxWidthChars={40}
        singleLineMode
      />
    </box>
  ) as Gtk.Box
}
