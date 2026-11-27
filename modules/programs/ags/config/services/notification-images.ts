import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"

export function createNotificationImages() {
  const directory = `${GLib.get_user_cache_dir()}/astal/notifd`
  const held = new Map<string, number>()
  let referenced = new Set<string>()
  let pending = 0
  let disposed = false
  const localPath = (path: string) =>
    path.startsWith("file:") ? (Gio.File.new_for_uri(path).get_path() ?? path) : path

  function prune() {
    pending = 0
    try {
      const root = Gio.File.new_for_path(directory)
      const files = root.enumerate_children(
        "standard::name,standard::type",
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        null,
      )
      try {
        for (let info = files.next_file(null); info; info = files.next_file(null)) {
          const name = info.get_name()
          const path = `${directory}/${name}`
          if (
            /^\d+\.png$/.test(name) &&
            info.get_file_type() === Gio.FileType.REGULAR &&
            !referenced.has(path) &&
            !held.has(path)
          )
            root.get_child(name).delete(null)
        }
      } finally {
        files.close(null)
      }
    } catch (error) {
      if (!(
        error instanceof GLib.Error &&
        error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND)
      ))
        console.warn(`Notification image cleanup: ${error}`)
    }
    return GLib.SOURCE_REMOVE
  }

  function schedule() {
    if (!disposed && !pending) pending = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, prune)
  }

  return {
    update(paths: string[]) {
      referenced = new Set(paths.map(localPath))
      schedule()
    },
    retain(path: string) {
      path = localPath(path)
      held.set(path, (held.get(path) ?? 0) + 1)
      return () => {
        const count = (held.get(path) ?? 1) - 1
        if (count) held.set(path, count)
        else held.delete(path)
        schedule()
      }
    },
    dispose() {
      disposed = true
      if (pending) GLib.Source.remove(pending)
    },
  }
}
