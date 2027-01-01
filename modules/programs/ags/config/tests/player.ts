// Run from the AGS config directory: direnv exec . ags run tests/player.ts --gtk 4
// Opens the player with a fake song; never talks to MPD.
import app from "ags/gtk4/app"
import { createRoot, createState } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import { timeout } from "ags/time"
import GLib from "gi://GLib?version=2.0"
import PlayerWindow from "../player/PlayerWindow"
import type { createMpd } from "../services/mpd"
import type { MpdArt } from "../services/mpd-art"
import style from "../style.scss"

const wait = (ms: number) => new Promise<void>((resolve) => timeout(ms, resolve))
function check(value: unknown, message: string) {
  if (!value) throw new Error(message)
}

const song = {
  title: "Title",
  artist: "Artist",
  album: "Album",
  file: "song.flac",
  duration: 300,
  elapsed: 100,
  state: "playing" as const,
  updatedAt: 0,
}
const texture = Gdk.MemoryTexture.new(
  1,
  1,
  Gdk.MemoryFormat.R8G8B8,
  new GLib.Bytes(new Uint8Array([90, 90, 90])),
  3,
)
const red: MpdArt = { texture, color: "#ff2020", dark: "#a01010" }
const blue: MpdArt = { texture, color: "#2040ff", dark: "#1020a0" }

// The text and icon colours of a widget and everything in it, as they are on screen right now.
function colors(widget: Gtk.Widget): string {
  let all = widget.get_color().to_string()
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    all += ` ${colors(child)}`
  return all
}

app.start({
  instanceName: "player-smoke",
  css: style,
  async main() {
    Gtk.Settings.get_default()!.gtk_enable_animations = true
    const [track, setTrack] = createState(song)
    const [art, setArt] = createState<MpdArt | null>(red)
    const [open, setOpen] = createState(false)
    const [position] = createState(song.elapsed)
    const [available] = createState(true)
    const anchor = new Gtk.Box({ width_request: 100 })
    const bar = new Astal.Window({
      namespace: "ags-player-smoke",
      anchor: Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.LEFT,
      gdkmonitor: app.get_monitors()[0],
      height_request: 30,
      child: anchor,
    })
    app.add_window(bar)
    bar.present()
    await wait(200)

    let dispose = () => {}
    let window!: Astal.Window
    createRoot((cleanup) => {
      dispose = cleanup
      const mpd = {
        track,
        art,
        position,
        available,
      }
      window = PlayerWindow({
        anchor,
        mpd: mpd as unknown as ReturnType<typeof createMpd>,
        open,
        onClose: () => setOpen(false),
      }).window
    })
    const card = () => window.get_child()!.get_first_child()!

    // The colours in every frame that is drawn while `change` takes effect.
    async function framesDuring(change: () => void) {
      const frames: string[] = []
      const clock = bar.get_frame_clock()!
      change()
      const painted = (window.get_frame_clock() ?? clock).connect_after("after-paint", () => {
        frames.push(colors(card()))
      })
      await wait(900)
      ;(window.get_frame_clock() ?? clock).disconnect(painted)
      return frames
    }

    try {
      await framesDuring(() => setOpen(true))
      const width = card().measure(Gtk.Orientation.HORIZONTAL, -1)[1]
      const long = "A very long name ".repeat(12)
      for (const names of [{ title: long }, { artist: long }, { album: long }]) {
        setTrack({ ...song, ...names })
        check(
          card().measure(Gtk.Orientation.HORIZONTAL, -1)[1] === width,
          `A long ${Object.keys(names)[0]} changed the width of the player`,
        )
      }
      setTrack(song)

      const fade = await framesDuring(() => setArt(blue))
      check(
        new Set(fade).size > 2,
        "The colours of a new cover should fade in while the player is open",
      )

      setOpen(false)
      await wait(400)
      check(!window.get_mapped(), "The player did not close")
      setArt(red)
      await wait(100)
      const opening = await framesDuring(() => setOpen(true))
      check(
        new Set(opening).size === 1,
        "The player should open with the colours of a cover that changed while it was closed",
      )
      print("Player smoke test passed")
    } catch (error) {
      console.error(error)
      app.quit(1)
    } finally {
      dispose()
      bar.destroy()
      app.quit()
    }
  },
})
