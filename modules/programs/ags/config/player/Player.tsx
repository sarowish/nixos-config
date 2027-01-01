import { createComputed, createEffect, createState, onCleanup } from "ags"
import { Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import Pango from "gi://Pango?version=1.0"
import type { createMpd } from "../services/mpd"
import { formatTime } from "../services/mpd-state"
import { cardCss } from "../services/strongest-color"

export default function Player({ mpd }: { mpd: ReturnType<typeof createMpd> }) {
  let seekTimer: number | undefined
  const [seeking, setSeeking] = createState(false)
  let seekGeneration = 0
  const scale = new Gtk.Scale({
    orientation: Gtk.Orientation.HORIZONTAL,
    draw_value: false,
    hexpand: true,
    adjustment: new Gtk.Adjustment({ lower: 0, upper: 1, step_increment: 5, page_increment: 10 }),
  })
  scale.connect("change-value", (_scale, _scroll, value) => {
    if (seekTimer !== undefined) GLib.source_remove(seekTimer)
    setSeeking(true)
    const generation = ++seekGeneration
    const file = mpd.track().file
    scale.set_value(value)
    seekTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
      seekTimer = undefined
      if (file !== mpd.track().file) {
        setSeeking(false)
        return GLib.SOURCE_REMOVE
      }
      void mpd.seek(value).finally(() => {
        if (generation === seekGeneration) setSeeking(false)
      })
      return GLib.SOURCE_REMOVE
    })
    return true
  })
  createEffect(() => {
    const track = mpd.track()
    scale.set_sensitive(track.duration > 0 && track.state !== "stopped")
    scale.adjustment.upper = Math.max(1, track.duration)
    const elapsed = mpd.position()
    if (!seeking()) scale.set_value(track.duration > 0 ? elapsed : 0)
  })
  function cancelSeek() {
    if (seekTimer !== undefined) GLib.source_remove(seekTimer)
    seekTimer = undefined
    setSeeking(false)
  }
  onCleanup(cancelSeek)

  // GTK only notices a style change on a hidden card when the card is shown again. Without this, the
  // colours of a song that started in the meantime would fade in while the player opens.
  const [instant, setInstant] = createState(true)
  let stopWaiting = () => {}
  function fadeAfterFirstFrame(card: Gtk.Widget) {
    const clock = card.get_frame_clock()!
    const painted = clock.connect_after("after-paint", () => {
      stopWaiting()
      setInstant(false)
    })
    stopWaiting = () => {
      clock.disconnect(painted)
      stopWaiting = () => {}
    }
  }
  function hidden() {
    stopWaiting()
    setInstant(true)
    cancelSeek()
  }
  onCleanup(() => stopWaiting())

  const times = new Gtk.SizeGroup({ mode: Gtk.SizeGroupMode.HORIZONTAL })

  return (
    <box
      class={createComputed(
        () => `player-card SoftCard${mpd.art() ? " vivid" : ""}${instant() ? " instant" : ""}`,
      )}
      css={mpd.art((art) => (art ? cardCss(art) : ""))}
      orientation={Gtk.Orientation.VERTICAL}
      onMap={fadeAfterFirstFrame}
      onUnmap={hidden}
    >
      <overlay widthRequest={308} heightRequest={308} overflow={Gtk.Overflow.HIDDEN} class="cover">
        <label label="󰝚" class="missing-cover" visible={mpd.art((art) => art === null)} />
        <Gtk.Picture
          $type="overlay"
          canShrink
          contentFit={Gtk.ContentFit.CONTAIN}
          $={(picture) => createEffect(() => picture.set_paintable(mpd.art()?.texture ?? null))}
        />
      </overlay>
      {/* The cover sets the card's width. `maxWidthChars={1}` keeps long text from widening it. */}
      <box class="details" orientation={Gtk.Orientation.VERTICAL}>
        <label
          class="title"
          xalign={0}
          label={mpd.track((track) => track.title)}
          ellipsize={Pango.EllipsizeMode.END}
          wrap
          wrapMode={Pango.WrapMode.WORD_CHAR}
          lines={2}
          maxWidthChars={1}
          hexpand
          tooltipText={mpd.track((track) => track.title)}
        />
        <label
          class="artist"
          xalign={0}
          label={mpd.track((track) => track.artist)}
          visible={mpd.track((track) => track.artist !== "")}
          ellipsize={Pango.EllipsizeMode.END}
          maxWidthChars={1}
          hexpand
          tooltipText={mpd.track((track) => track.artist)}
        />
        <label
          class="album"
          xalign={0}
          label={mpd.track((track) => track.album)}
          visible={mpd.track((track) => track.album !== "")}
          ellipsize={Pango.EllipsizeMode.END}
          wrap
          wrapMode={Pango.WrapMode.WORD_CHAR}
          lines={3}
          maxWidthChars={1}
          hexpand
          tooltipText={mpd.track((track) => track.album)}
        />
        <box class="progress" spacing={10}>
          {/* Both times have the same width, so that the bar doesn't move when one gets longer. */}
          <label
            xalign={0}
            label={mpd.position(formatTime)}
            $={(label: Gtk.Label) => times.add_widget(label)}
          />
          {scale}
          <label
            xalign={1}
            label={mpd.track((track) => formatTime(track.duration))}
            $={(label: Gtk.Label) => times.add_widget(label)}
          />
        </box>
        <box class="transport" halign={Gtk.Align.CENTER} spacing={10} sensitive={mpd.available}>
          <button tooltipText="Previous" onClicked={() => void mpd.command("cdprev")}>
            <image iconName="media-skip-backward-symbolic" />
          </button>
          <button
            class="play"
            tooltipText={mpd.track((track) => (track.state === "playing" ? "Pause" : "Play"))}
            onClicked={() => void mpd.command("toggle")}
          >
            <image
              iconName={mpd.track((track) =>
                track.state === "playing"
                  ? "media-playback-pause-symbolic"
                  : "media-playback-start-symbolic",
              )}
            />
          </button>
          <button tooltipText="Next" onClicked={() => void mpd.command("next")}>
            <image iconName="media-skip-forward-symbolic" />
          </button>
        </box>
      </box>
    </box>
  ) as Gtk.Box
}
