import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import fewClouds from "inline:./icons/weather-few-clouds-two-tone-symbolic.svg"
import fewCloudsNight from "inline:./icons/weather-few-clouds-night-two-tone-symbolic.svg"
import showers from "inline:./icons/weather-showers-two-tone-symbolic.svg"
import snow from "inline:./icons/weather-snow-two-tone-symbolic.svg"
import storm from "inline:./icons/weather-storm-two-tone-symbolic.svg"

const icons = {
  "weather-few-clouds-two-tone-symbolic": fewClouds,
  "weather-few-clouds-night-two-tone-symbolic": fewCloudsNight,
  "weather-showers-two-tone-symbolic": showers,
  "weather-snow-two-tone-symbolic": snow,
  "weather-storm-two-tone-symbolic": storm,
}

let registered = false

/**
 * Makes the two-tone weather icons available by name. GTK finds icons only in files, and the
 * bundled shell has no fixed location for its sources, so the icons are written to the runtime
 * directory and that directory is added to the icon search path.
 */
export function registerWeatherIcons() {
  if (registered) return
  registered = true
  try {
    const directory = `${GLib.get_user_runtime_dir()}/ags/weather-icons`
    if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
      throw new Error(`Cannot create ${directory}`)
    for (const [name, svg] of Object.entries(icons))
      GLib.file_set_contents(`${directory}/${name}.svg`, svg)
    Gtk.IconTheme.get_for_display(Gdk.Display.get_default()!).add_search_path(directory)
  } catch (cause) {
    console.error("Weather icons:", cause)
  }
}
