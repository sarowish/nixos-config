// Run with: direnv exec . sh -ec 'XDG_STATE_HOME=$(mktemp -d "${TMPDIR:-/tmp}/ags-wallpaper-picker-test-XXXXXX") ags run tests/wallpaper-picker.ts --gtk 4'
// Uses isolated browsing state and temporary overlay surfaces; never changes wallpapers.
// Needs a running awww-daemon, and at least one wallpaper in the user's folder for the preview.
import app from "ags/gtk4/app"
import { createRoot, createState, onCleanup } from "ags"
import { Astal, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { timeout } from "ags/time"
import { createWallpaperPicker } from "../wallpaper/WallpaperPicker"
import { shadowRoom } from "../widgets/PopupFrame"
import PopupWindow, { above } from "../widgets/PopupWindow"
import { texturePixels } from "./texture-pixels"
import style from "../style.scss"

const stateDirectory = GLib.get_user_state_dir()
if (!stateDirectory.startsWith(`${GLib.get_tmp_dir()}/ags-wallpaper-picker-test-`))
  throw new Error("Run with an isolated XDG_STATE_HOME as shown above")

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
function visiblePixels(widget: Gtk.Widget, window: Gtk.Window) {
  const snapshot = new Gtk.Snapshot()
  new Gtk.WidgetPaintable({ widget }).snapshot(snapshot, widget.get_width(), widget.get_height())
  const node = snapshot.to_node()
  if (!node) return 0
  const texture = window.get_renderer()!.render_texture(node, widget.compute_bounds(widget)[1])
  const frame = texturePixels(texture)
  let count = 0
  for (let y = 0; y < frame.height; y += 8)
    for (let x = 0; x < frame.width; x += 8)
      if (frame.pixels[y * frame.stride + x * frame.channels + 3] > 16) count++
  return count
}
function removeTree(path: string) {
  const file = Gio.File.new_for_path(path)
  if (!file.query_exists(null)) return
  const info = file.query_info("standard::type", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
  if (info.get_file_type() === Gio.FileType.DIRECTORY) {
    const children = file.enumerate_children(
      "standard::name",
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      null,
    )
    for (let child = children.next_file(null); child; child = children.next_file(null))
      removeTree(`${path}/${child.get_name()}`)
    children.close(null)
  }
  file.delete(null)
}

app.start({
  instanceName: "wallpaper-picker-smoke",
  css: style,
  async main() {
    GLib.log_set_always_fatal(GLib.LogLevelFlags.LEVEL_ERROR | GLib.LogLevelFlags.LEVEL_CRITICAL)
    const settings = Gtk.Settings.get_default()!
    const initialAnimations = settings.gtk_enable_animations
    let dispose = () => {}
    try {
      const monitor = app.get_monitors()[0]
      check(monitor, "No monitor available for wallpaper picker test")
      const geometry = monitor.get_geometry()
      const expectedWidth = Math.min(1280, geometry.width - 80)
      const expectedHeight = Math.min(1144, geometry.height - 80)
      const expectedX = Math.round((geometry.width - expectedWidth) / 2)
      const expectedY = Math.round((geometry.height - expectedHeight) / 2)

      let picker!: ReturnType<typeof createWallpaperPicker>
      const [barPopupOpen, setBarPopupOpen] = createState(false)
      const barButton = new Gtk.Button({ label: "Clock", halign: Gtk.Align.CENTER })
      let barPopup!: ReturnType<typeof PopupWindow>
      createRoot((cleanup) => {
        dispose = cleanup
        const bar = new Astal.Window({
          name: `bar-${monitor.connector}`,
          gdkmonitor: monitor,
          anchor: Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.LEFT | Astal.WindowAnchor.RIGHT,
          height_request: 30,
          child: barButton,
        })
        app.add_window(bar)
        bar.present()
        onCleanup(() => bar.destroy())
        barPopup = PopupWindow({
          name: "bar-popup",
          className: "BarPopup",
          place: above(barButton),
          child: new Gtk.Label({ label: "Popup" }),
          open: barPopupOpen,
          onClose: () => setBarPopupOpen(false),
        })
        picker = createWallpaperPicker(style, () => monitor.connector ?? undefined)
      })

      // Animated open: grows from its centre, and finishes centered at full size and opacity.
      settings.gtk_enable_animations = true
      picker.open(monitor)
      const window = app.get_window(`wallpaper-picker-${monitor.connector}`) as Astal.Window
      const backdrop = app.get_window(
        `wallpaper-picker-backdrop-${monitor.connector}`,
      ) as Astal.Window
      check(window && backdrop, "Wallpaper picker did not register its windows")
      const frame = window.get_child()!
      const card = widgets(window).find((widget) => widget.has_css_class("wallpaper-card"))!
      const cardBounds = () => {
        const [valid, bounds] = card.compute_bounds(window)
        check(valid, "The card has no bounds")
        return {
          left: window.margin_left + bounds.get_x(),
          top: window.margin_top + bounds.get_y(),
          width: bounds.get_width(),
          height: bounds.get_height(),
        }
      }
      const near = (value: number, expected: number) => Math.abs(value - expected) < 1
      check(window.visible && backdrop.visible, "Open did not show the picker windows")
      check(
        window.keymode === Astal.Keymode.EXCLUSIVE,
        "Open did not claim exclusive keyboard focus",
      )
      check(frame.opacity === 0, `Open should start transparent, got ${frame.opacity}`)
      let growing: ReturnType<typeof cardBounds> | undefined
      for (let waited = 0; waited < 450; waited += 8) {
        await wait(8)
        const bounds = cardBounds()
        if (!growing && bounds.width > 0 && bounds.width < expectedWidth - 2) growing = bounds
      }
      check(growing, "Open did not grow the card")
      check(
        near(growing!.left + growing!.width / 2, expectedX + expectedWidth / 2) &&
          near(growing!.top + growing!.height / 2, expectedY + expectedHeight / 2),
        `Open did not grow from the centre: ${JSON.stringify(growing)}`,
      )
      check(frame.opacity === 1, `Open did not reach full opacity: ${frame.opacity}`)
      const settled = cardBounds()
      check(
        near(settled.left, expectedX) &&
          near(settled.top, expectedY) &&
          near(settled.width, expectedWidth) &&
          near(settled.height, expectedHeight),
        `Open settled at ${JSON.stringify(settled)} instead of ${expectedWidth}x${expectedHeight} at (${expectedX}, ${expectedY})`,
      )

      // Animated close: releases keyboard immediately, keeps showing the card while it fades, and
      // hides both windows when finished.
      picker.toggle()
      check(
        window.keymode === Astal.Keymode.NONE,
        "Close did not immediately release exclusive keyboard focus",
      )
      await wait(60)
      check(window.visible, "The window disappeared before the close animation finished")
      check(
        frame.opacity > 0 && frame.opacity < 1,
        `The card was not fading mid-close: ${frame.opacity}`,
      )
      const rendered = visiblePixels(frame, window)
      check(rendered > 1000, `The closing card was blank (${rendered} visible sampled pixels)`)
      await wait(280)
      check(!window.visible && !backdrop.visible, "Windows stayed visible after close finished")

      // Mid-close reopen reverses cleanly.
      picker.toggle()
      await wait(400)
      picker.toggle()
      await wait(60)
      picker.toggle()
      check(
        window.visible && window.keymode === Astal.Keymode.EXCLUSIVE,
        "Mid-close reopen did not reclaim focus",
      )
      check(
        frame.opacity > 0 && frame.opacity < 1,
        `Mid-close reopen should continue from partial progress, got ${frame.opacity}`,
      )
      await wait(400)
      check(
        window.visible && backdrop.visible && frame.opacity === 1,
        `Mid-close reopen did not settle open: visible=${window.visible} opacity=${frame.opacity}`,
      )

      // Reduced motion: open and close finish immediately.
      settings.gtk_enable_animations = false
      picker.toggle()
      check(
        !window.visible && !backdrop.visible,
        "Close did not finish immediately when animations are disabled",
      )
      picker.toggle()
      check(
        window.visible &&
          backdrop.visible &&
          frame.opacity === 1 &&
          window.margin_top === expectedY - shadowRoom.top,
        "Open did not finish immediately when animations are disabled",
      )

      // A popup of the bar opens above the preview and leaves it open.
      const preview = () => app.get_window("wallpaper-preview")
      const previewButton = widgets(window).find(
        (widget) => widget instanceof Gtk.Button && widget.label === "Preview",
      ) as Gtk.Button
      for (let waited = 0; waited < 10_000 && !previewButton.sensitive; waited += 50) await wait(50)
      check(previewButton.sensitive, "No wallpaper was ready for a preview")
      previewButton.emit("clicked")
      for (let waited = 0; waited < 10_000 && !preview()?.visible; waited += 50) await wait(50)
      check(preview()?.visible, "The preview did not open")
      await wait(100)
      setBarPopupOpen(true)
      await wait(100)
      check(preview()?.visible, "Opening a popup of the bar closed the preview")
      check(barPopup.window.visible, "The popup of the bar did not open above the preview")
      setBarPopupOpen(false)
      await wait(100)
      check(preview()?.visible, "Closing a popup of the bar closed the preview")
      picker.toggle()
      check(!preview(), "Toggling the picker did not close the preview")
      picker.open(monitor)

      // Cleanup during an active close animation must not fail or log criticals.
      settings.gtk_enable_animations = true
      await wait(40)
      picker.toggle()
      await wait(20)
      dispose()
      dispose = () => {}

      console.log(
        "Wallpaper picker animation passed: open/close motion, rendered closing card, mid-close reversal, reduced motion, bar popups in the preview, and mid-close cleanup",
      )
    } catch (error) {
      console.error(error)
      app.quit(1)
      return
    } finally {
      settings.gtk_enable_animations = initialAnimations
      dispose()
      try {
        removeTree(stateDirectory)
      } catch (error) {
        console.error(error)
      }
    }
    app.quit(0)
  },
})
