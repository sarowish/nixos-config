import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"

/**
 * Returns a function that makes the icons available by name. GTK finds icons only in files, and
 * the bundled shell has no fixed location for its sources, so the icons are written to the runtime
 * directory and that directory is added to the icon search path.
 */
export function bundledIcons(name: string, icons: Record<string, string>) {
  let registered = false
  return () => {
    if (registered) return
    registered = true
    try {
      const directory = `${GLib.get_user_runtime_dir()}/ags/${name}`
      if (GLib.mkdir_with_parents(directory, 0o700) !== 0)
        throw new Error(`Cannot create ${directory}`)
      for (const [icon, svg] of Object.entries(icons))
        GLib.file_set_contents(`${directory}/${icon}.svg`, svg)
      Gtk.IconTheme.get_for_display(Gdk.Display.get_default()!).add_search_path(directory)
    } catch (cause) {
      console.error(`Bundled icons (${name}):`, cause)
    }
  }
}
