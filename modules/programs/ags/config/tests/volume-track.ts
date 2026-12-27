// direnv exec . ags run tests/volume-track.ts --gtk 4
// Uses fake volume state; never changes an audio device.
import app from "ags/gtk4/app"
import { createRoot, createState } from "ags"
import { Astal, Gtk } from "ags/gtk4"
import Graphene from "gi://Graphene?version=1.0"
import { timeout } from "ags/time"
import VolumeTrack from "../osd/VolumeTrack"
import type { createVolumeOsd } from "../services/volume-osd"
import { texturePixels } from "./texture-pixels"
import style from "../style.scss"

const wait = (ms: number) => new Promise<void>((resolve) => timeout(ms, resolve))
function check(value: unknown, message: string) {
  if (!value) throw new Error(message)
}
function widgets(root: Gtk.Widget): Gtk.Widget[] {
  const result = [root]
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    result.push(...widgets(child))
  return result
}

app.start({
  instanceName: "volume-track-smoke",
  css: style,
  async main() {
    let dispose = () => {}
    let window: Astal.Window | undefined
    try {
      let track!: Gtk.Box
      let setVolume!: (value: number) => void
      let setMute!: (value: boolean) => void
      createRoot((cleanup) => {
        dispose = cleanup
        const [volume, updateVolume] = createState(0.7)
        const [mute, updateMute] = createState(false)
        setVolume = updateVolume
        setMute = updateMute
        track = VolumeTrack({
          volumeOsd: { volume, mute } as unknown as ReturnType<typeof createVolumeOsd>,
        })
        window = new Astal.Window({
          namespace: "ags-volume-track-smoke",
          layer: Astal.Layer.OVERLAY,
          exclusivity: Astal.Exclusivity.IGNORE,
          keymode: Astal.Keymode.NONE,
          child: track,
        })
        window.add_css_class("VolumeOsd")
        app.add_window(window)
      })
      window!.present()
      await wait(150)
      const bar = widgets(track).find((widget) => widget.has_css_class("track"))!
      /** Where the icons or percentages are in the bar: one in each colour. */
      const places = (name: string) =>
        widgets(bar)
          .filter((widget) => widget.has_css_class(name))
          .map((widget) => {
            const [, bounds] = widget.compute_bounds(bar)
            return { top: bounds.get_y(), bottom: bounds.get_y() + bounds.get_height() }
          })
      function checkReading(when: string) {
        const icons = places("volume-icon")
        const percentages = places("percentage")
        check(
          icons.length === 2 &&
            icons[0].top === icons[1].top &&
            percentages[0].top === percentages[1].top,
          `The two colours must be exactly over each other ${when}`,
        )
        const gap = percentages[0].top - icons[0].bottom
        check(
          gap >= 0 && gap <= 12 && icons[0].top >= 0 && percentages[0].bottom <= bar.get_height(),
          `The percentage must be right below the icon and inside the bar ${when}`,
        )
      }
      /** The height and colour of the fill, along a line that the icon and percentage don't touch. */
      function fill() {
        const snapshot = new Gtk.Snapshot()
        new Gtk.WidgetPaintable({ widget: bar }).snapshot(
          snapshot,
          bar.get_width(),
          bar.get_height(),
        )
        const node = snapshot.to_node()
        if (!node) return { height: 0, color: "" }
        const area = new Graphene.Rect().init(0, 0, bar.get_width(), bar.get_height())
        const { pixels, stride, channels } = texturePixels(
          window!.get_renderer()!.render_texture(node, area),
        )
        const pixel = (y: number) =>
          Array.from(pixels.slice(y * stride + 7 * channels, y * stride + 8 * channels))
        let top = 0
        while (top < bar.get_height() && pixel(top)[3] < 128) top++
        const height = bar.get_height() - top
        return { height, color: height > 0 ? pixel(top + 1).join() : "" }
      }

      checkReading("at 70%")
      for (const level of [0.4, 0.1, 0]) {
        setVolume(level)
        await wait(140)
        checkReading(`on the way to ${level * 100}%`)
        await wait(260)
        checkReading(`at ${level * 100}%`)
        const { height } = fill()
        // The round corners make the fill a little lower near the side.
        check(
          Math.abs(height - level * bar.get_height()) <= 5,
          `The fill must be as high as the volume at ${level * 100}%: ${height}`,
        )
      }
      setVolume(0.9)
      await wait(140)
      checkReading("on the way up")
      await wait(260)
      checkReading("at 90%")

      const before = fill()
      setMute(true)
      await wait(400)
      const muted = fill()
      check(muted.height === before.height, "Muting must keep the fill at the volume")
      check(muted.color !== before.color, "Muting must change the colour of the fill")

      print("Volume track smoke test passed")
      dispose()
      window!.destroy()
      app.quit(0)
    } catch (cause) {
      console.error(cause)
      dispose()
      window?.destroy()
      app.quit(1)
    }
  },
})
