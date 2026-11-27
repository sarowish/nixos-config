// REPAINT_CAPTURE_TOOL=/path/to/grim direnv exec . dbus-run-session -- ags run tests/repaint.ts --gtk 4
// Capture the displayed surface: a fresh widget snapshot cannot detect stale pixels.
import app from "ags/gtk4/app"
import { createRoot } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import GObject from "gi://GObject?version=2.0"
import { timeout } from "ags/time"
import { repaintOnChange } from "../widgets/repaint"
import { texturePixels } from "./texture-pixels"
import style from "../style.scss"

const captureTool = GLib.getenv("REPAINT_CAPTURE_TOOL")
if (!captureTool) throw new Error("Set REPAINT_CAPTURE_TOOL to grim for the onscreen check")
const wait = (ms: number) => new Promise<void>((resolve) => timeout(ms, resolve))
function check(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

function capture(window: Astal.Window) {
  const geometry = window.gdkmonitor!.get_geometry()
  const process = Gio.Subprocess.new(
    [
      captureTool!,
      "-g",
      `${geometry.x + window.margin_left},${geometry.y + window.margin_top} ${window.get_width()}x${window.get_height()}`,
      "-",
    ],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
  )
  const [ok, bytes] = process.communicate(null, null)
  check(ok && process.get_successful() && bytes, "Could not capture the displayed surface")
  return texturePixels(Gdk.Texture.new_from_bytes(bytes!))
}

app.start({
  instanceName: "repaint-smoke",
  css: `${style}\nwindow.RepaintTest { background: #1e1e2e; }`,
  async main() {
    GLib.log_set_always_fatal(GLib.LogLevelFlags.LEVEL_ERROR | GLib.LogLevelFlags.LEVEL_CRITICAL)
    const settings = Gtk.Settings.get_default()!
    settings.gtk_font_rendering = Gtk.FontRendering.MANUAL
    settings.gtk_hint_font_metrics = true
    const content = new Gtk.Fixed({ width_request: 650, height_request: 80 })
    const label = new Gtk.Label()
    content.put(label, 20, 10)
    const window = new Astal.Window({
      namespace: "ags-repaint-test",
      css_classes: ["Bar", "RepaintTest"],
      gdkmonitor: app.get_monitors().find((monitor) => monitor.connector === "DP-1"),
      child: content,
      layer: Astal.Layer.OVERLAY,
      keymode: Astal.Keymode.NONE,
      exclusivity: Astal.Exclusivity.IGNORE,
      anchor: Astal.WindowAnchor.TOP | Astal.WindowAnchor.LEFT,
      margin_top: 80,
      margin_left: 16,
    })
    app.add_window(window)
    let dispose = () => {}
    let repaint = () => {}
    createRoot((cleanup) => {
      dispose = cleanup
      repaint = repaintOnChange(content)
    })
    let renders = 0
    const signal = GObject.signal_lookup("render", Gdk.Surface.$gtype)
    const probe = GObject.signal_add_emission_hook(signal, 0, (_hint, values) => {
      if (values[0] === window.get_surface()) renders++
      return true
    })
    try {
      window.present()
      await wait(150)
      const baseline = capture(window)
      const before = renders
      repaint()
      repaint()
      repaint()
      await wait(100)
      check(renders === before + 1, "Repeated repaint requests must share one frame")
      for (let step = 0; step < 30; step++) {
        label.label =
          step % 3 === 0
            ? "Eria iiiiiiiiiiiiiiiiiiiii"
            : step % 3 === 1
              ? "Eria"
              : "iiiiiiiiiii jjjjjjjjjjjj"
        content.move(label, 20 + (step % 6) * 13, 10)
        repaint()
        await wait(20)
      }
      label.label = ""
      repaint()
      await wait(40)
      const actual = capture(window)
      check(
        actual.width === baseline.width && actual.height === baseline.height,
        "Changing text must not resize the test surface",
      )
      for (let y = 0; y < actual.height; y++)
        for (let x = 0; x < actual.width; x++)
          for (let channel = 0; channel < 3; channel++)
            check(
              Math.abs(
                actual.pixels[y * actual.stride + x * actual.channels + channel] -
                  baseline.pixels[y * baseline.stride + x * baseline.channels + channel],
              ) <= 24,
              `Removed text left a stale pixel at ${x},${y}`,
            )
      print("Onscreen hinted-text repaint and frame-coalescing checks passed")
    } catch (error) {
      console.error(error)
      app.quit(1)
      return
    } finally {
      GObject.signal_remove_emission_hook(signal, probe)
      dispose()
      window.destroy()
    }
    app.quit()
  },
})
