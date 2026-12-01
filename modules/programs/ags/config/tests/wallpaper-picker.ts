// Run with: direnv exec . sh -ec 'XDG_STATE_HOME=$(mktemp -d "${TMPDIR:-/tmp}/ags-wallpaper-picker-test-XXXXXX") ags run tests/wallpaper-picker.ts --gtk 4'
// Uses isolated browsing state and temporary overlay surfaces; never changes wallpapers.
import app from "ags/gtk4/app"
import { createRoot } from "ags"
import { Astal, Gtk } from "ags/gtk4"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import { timeout } from "ags/time"
import { createWallpaperPicker } from "../wallpaper/WallpaperPicker"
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
      createRoot((cleanup) => {
        dispose = cleanup
        picker = createWallpaperPicker(style, () => monitor.connector ?? undefined)
      })

      // Animated open: starts translucent and offset, finishes centered at full opacity.
      settings.gtk_enable_animations = true
      picker.open(monitor)
      const window = app.get_window(`wallpaper-picker-${monitor.connector}`) as Astal.Window
      const backdrop = app.get_window(
        `wallpaper-picker-backdrop-${monitor.connector}`,
      ) as Astal.Window
      check(window && backdrop, "Wallpaper picker did not register its windows")
      const closingCard = widgets(backdrop).find(
        (widget) => widget instanceof Gtk.Picture,
      ) as Gtk.Picture
      check(closingCard, "Backdrop does not contain the closing snapshot surface")
      check(window.visible && backdrop.visible, "Open did not show the picker windows")
      check(
        window.keymode === Astal.Keymode.EXCLUSIVE,
        "Open did not claim exclusive keyboard focus",
      )
      check(window.opacity === 0, `Open should start transparent, got ${window.opacity}`)
      check(
        window.margin_left === expectedX && window.margin_top === expectedY + 24,
        `Open started at (${window.margin_left}, ${window.margin_top}) instead of (${expectedX}, ${expectedY + 24})`,
      )
      await wait(450)
      check(window.opacity === 1, `Open did not reach full opacity: ${window.opacity}`)
      check(
        window.margin_left === expectedX && window.margin_top === expectedY,
        `Open settled at (${window.margin_left}, ${window.margin_top}) instead of (${expectedX}, ${expectedY})`,
      )
      check(
        window.get_width() === expectedWidth && window.get_height() === expectedHeight,
        `Window allocated ${window.get_width()}x${window.get_height()} instead of ${expectedWidth}x${expectedHeight}`,
      )

      // Animated close: releases keyboard immediately, renders a visible snapshot on the
      // unblurred backdrop, unmaps the blurred window, and hides both when finished.
      picker.toggle()
      check(
        window.keymode === Astal.Keymode.NONE,
        "Close did not immediately release exclusive keyboard focus",
      )
      check(
        closingCard.visible && closingCard.paintable !== null,
        "Close did not present a snapshot on the unblurred backdrop",
      )
      check(backdrop.visible, "Backdrop disappeared before the close animation finished")
      await wait(60)
      check(
        !window.visible,
        "Blurred picker window stayed mapped after handing off to the closing snapshot",
      )
      check(
        closingCard.visible && closingCard.opacity > 0 && closingCard.opacity < 1,
        `Closing snapshot was not fading mid-animation: visible=${closingCard.visible} opacity=${closingCard.opacity}`,
      )
      const rendered = visiblePixels(closingCard, backdrop)
      check(
        rendered > 1000,
        `Closing snapshot rendered blank content (${rendered} visible sampled pixels)`,
      )
      await wait(280)
      check(!window.visible && !backdrop.visible, "Windows stayed visible after close finished")
      check(
        !closingCard.visible && closingCard.paintable === null,
        "Closing snapshot was not cleared after close finished",
      )

      // Mid-close reopen reverses cleanly without a stale handoff re-hiding the window.
      picker.toggle()
      await wait(400)
      picker.toggle()
      await wait(60)
      picker.toggle()
      check(
        window.visible &&
          window.keymode === Astal.Keymode.EXCLUSIVE &&
          !closingCard.visible &&
          closingCard.paintable === null,
        "Mid-close reopen did not cancel the closing snapshot and reclaim focus",
      )
      check(
        window.opacity > 0 && window.opacity < 1,
        `Mid-close reopen should continue from partial progress, got ${window.opacity}`,
      )
      await wait(400)
      check(
        window.visible && backdrop.visible && window.opacity === 1,
        `Mid-close reopen did not settle open: visible=${window.visible} opacity=${window.opacity}`,
      )

      // Reduced motion: open and close finish immediately with no snapshot handoff.
      settings.gtk_enable_animations = false
      picker.toggle()
      check(
        !window.visible && !backdrop.visible && !closingCard.visible,
        "Close did not finish immediately when animations are disabled",
      )
      picker.toggle()
      check(
        window.visible &&
          backdrop.visible &&
          window.opacity === 1 &&
          window.margin_top === expectedY,
        "Open did not finish immediately when animations are disabled",
      )

      // Cleanup during an active close animation must not fail or log criticals.
      settings.gtk_enable_animations = true
      await wait(40)
      picker.toggle()
      await wait(20)
      dispose()
      dispose = () => {}

      console.log(
        "Wallpaper picker animation passed: open/close motion, rendered snapshot handoff, mid-close reversal, reduced motion, and mid-close cleanup",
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
