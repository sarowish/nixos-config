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
app.start({
  instanceName: "player-smoke",
  css: style,
  async main() {
    Gtk.Settings.get_default()!.gtk_enable_animations = true
    const [track, setTrack] = createState(song)
    const [art] = createState<MpdArt | null>(red)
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

    try {
      setOpen(true)
      await wait(400)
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
