import { createBinding, createComputed, createEffect, createState, For } from "ags"
import { Gtk } from "ags/gtk4"
import Wp from "gi://AstalWp?version=0.1"
import Pango from "gi://Pango?version=1.0"
import { outputIcon } from "./output-icon"
import { createRoomRow } from "./RoomRow"
import VolumeSlider from "./VolumeSlider"

// PipeWire's short name for a device, or its full description when there is no short name or
// another output has the same one.
function outputName(output: Wp.Endpoint, outputs: Wp.Endpoint[]) {
  const nick = output.get_pw_property("node.nick")
  const shared = outputs.some(
    (other) => other.id !== output.id && other.get_pw_property("node.nick") === nick,
  )
  return (!shared && nick) || output.description || "Audio output"
}

/** The volume of the current output. Its name opens a list of the other ones above it. */
export function createAudioControls() {
  const wp = Wp.get_default()!
  const audio = wp.audio
  const speaker = audio.default_speaker
  const volume = createBinding(speaker, "volume")
  const mute = createBinding(speaker, "mute")
  const speakers = createBinding(audio, "speakers")
  const currentId = createBinding(speaker, "id")
  const outputs = createComputed(() => [...(speakers() ?? [])].sort((a, b) => a.id - b.id))
  const available = outputs((value) => value.length > 0)
  const multiple = outputs((value) => value.length > 1)
  const heading = createComputed(() => {
    const current = outputs().find((output) => output.id === currentId())
    return current ? outputName(current, outputs()) : "Sound"
  })

  const others = createComputed(() => outputs().filter((output) => output.id !== currentId()))
  const [choosing, setChoosing] = createState(false)
  createEffect(() => {
    if (!multiple()) setChoosing(false)
  })
  let selector!: Gtk.Button
  function closeList() {
    if (!choosing.peek()) return false
    setChoosing(false)
    selector.grab_focus()
    return true
  }

  // Choosing an output changes the others at once. The list keeps what it shows until it has closed.
  const [listed, setListed] = createState<Wp.Endpoint[]>([])
  createEffect(() => {
    if (choosing()) setListed(others())
  })
  const outputList = (
    <box class="output-list" orientation={Gtk.Orientation.VERTICAL}>
      <For each={listed}>
        {(output: Wp.Endpoint) => (
          <button
            class="output-option"
            tooltipText={createBinding(output, "description")((value) => value ?? "")}
            onClicked={() => {
              output.is_default = true
              closeList()
            }}
          >
            <box spacing={10}>
              <image
                iconName={createBinding(
                  output,
                  "route",
                )((route) => outputIcon(output.device?.form_factor ?? null, route?.name ?? null))}
                pixelSize={16}
              />
              <label
                xalign={0}
                hexpand
                ellipsize={Pango.EllipsizeMode.END}
                label={outputs((value) => outputName(output, value))}
              />
            </box>
          </button>
        )}
      </For>
    </box>
  ) as Gtk.Widget

  const widget = (
    <box
      class={mute((value) => (value ? "audio-card muted-audio" : "audio-card"))}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      onUnmap={() => setChoosing(false)}
    >
      <box
        class={choosing((value) => (value ? "output-group open" : "output-group"))}
        orientation={Gtk.Orientation.VERTICAL}
        sensitive={available}
      >
        {createRoomRow(outputList, {
          gap: 2,
          present: choosing,
          slide: 0,
          onSettled: (present) => {
            if (!present) setListed([])
          },
        })}
        <box spacing={10}>
          <button
            class="mute-button"
            tooltipText={mute((value) => (value ? "Unmute" : "Mute"))}
            onClicked={() => (speaker.mute = !speaker.mute)}
          >
            <image
              pixelSize={18}
              iconName={createComputed(() =>
                mute()
                  ? "audio-volume-muted-symbolic"
                  : volume() > 0.66
                    ? "audio-volume-high-symbolic"
                    : "audio-volume-low-symbolic",
              )}
            />
          </button>
          <label
            class="section-title"
            xalign={0}
            ellipsize={Pango.EllipsizeMode.END}
            visible={multiple((value) => !value)}
            label={heading}
          />
          <button
            class="output-selector"
            valign={Gtk.Align.CENTER}
            tooltipText="Choose audio output"
            visible={multiple}
            onClicked={() => closeList() || setChoosing(true)}
            $={(button: Gtk.Button) => {
              selector = button
              createEffect(() =>
                button.update_state([Gtk.AccessibleState.EXPANDED], [choosing() ? 1 : 0]),
              )
            }}
          >
            <box spacing={6}>
              <label
                class="section-title"
                xalign={0}
                ellipsize={Pango.EllipsizeMode.END}
                label={heading}
              />
              <image
                class="row-arrow"
                iconName={choosing((value) => (value ? "pan-down-symbolic" : "pan-up-symbolic"))}
                pixelSize={12}
              />
            </box>
          </button>
          <box hexpand />
          <label
            class="volume-value"
            label={createComputed(() => (mute() ? "Muted" : `${Math.round(volume() * 100)}%`))}
          />
        </box>
      </box>
      <box sensitive={available}>
        <VolumeSlider volume={volume} mute={mute} onChange={(value) => (speaker.volume = value)} />
      </box>
      <label
        class="muted"
        xalign={0}
        visible={available((value) => !value)}
        label="No audio outputs available"
      />
    </box>
  ) as Gtk.Box

  return { widget, cancel: closeList }
}
