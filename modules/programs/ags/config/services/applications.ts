import { Gdk } from "ags/gtk4"
import { readFile, writeFileAsync } from "ags/file"
import { execAsync } from "ags/process"
import Gio from "gi://Gio?version=2.0"
import GioUnix from "gi://GioUnix?version=2.0"
import GLib from "gi://GLib?version=2.0"
import {
  appSubtitle,
  buildLaunchCommand,
  executableBasename,
  expandDesktopExec,
  openEntryIds,
  parseLaunchHistory,
  rankApplications,
  recordLaunch,
  serializeLaunchHistory,
  type AppEntry,
  type AppIdentity,
  type LaunchHistory,
  type LauncherMatch,
} from "./launcher-state"

export function createApplications() {
  const stateDirectory = `${GLib.get_user_state_dir()}/ags`
  const statePath = `${stateDirectory}/launcher.json`
  let entries: AppEntry[] = []
  let identities: AppIdentity[] = []
  let desktopInfos = new Map<string, GioUnix.DesktopAppInfo>()
  let history: LaunchHistory = loadHistory()

  function loadHistory(): LaunchHistory {
    try {
      if (!GLib.file_test(statePath, GLib.FileTest.EXISTS)) return {}
      return parseLaunchHistory(JSON.parse(readFile(statePath)))
    } catch (cause) {
      console.error("Launcher history:", cause)
      return {}
    }
  }

  function saveHistory(next: LaunchHistory) {
    GLib.mkdir_with_parents(stateDirectory, 0o755)
    writeFileAsync(statePath, serializeLaunchHistory(next)).catch((cause) =>
      console.error("Launcher history save:", cause),
    )
  }

  function refresh() {
    const seen = new Set<string>()
    const nextEntries: AppEntry[] = []
    const nextInfos = new Map<string, GioUnix.DesktopAppInfo>()
    const nextIdentities: AppIdentity[] = []

    for (const info of Gio.AppInfo.get_all()) {
      if (!(info instanceof GioUnix.DesktopAppInfo)) continue
      const id = info.get_id()
      if (!id || seen.has(id)) continue
      seen.add(id)

      const shown = info.should_show()
      const executable = executableBasename(info.get_executable() ?? "")
      const windowClass = info.get_startup_wm_class() ?? ""
      nextIdentities.push({ id, windowClass, executable, shown })
      if (!shown) continue

      const name = (info.get_display_name() || info.get_name() || id).trim()
      const genericName = info.get_generic_name() ?? ""
      const comment = info.get_description() ?? ""
      const exec = info.get_string("Exec") ?? info.get_commandline() ?? ""
      if (!exec.trim()) continue

      nextInfos.set(id, info)
      nextEntries.push({
        id,
        name,
        subtitle: appSubtitle(name, comment, genericName),
        genericName,
        comment,
        keywords: info.get_keywords() ?? [],
        executable,
        exec,
        icon: info.get_string("Icon") ?? "",
        desktopPath: info.get_filename() ?? "",
        path: info.get_string("Path") ?? "",
        terminal: info.get_boolean("Terminal"),
      })
    }

    entries = nextEntries
    desktopInfos = nextInfos
    identities = nextIdentities
  }

  /** The ids of the entries that have a window. */
  function openIds(windowAppIds: readonly string[]) {
    return openEntryIds(identities, windowAppIds)
  }

  function search(query: string, now = Date.now()): LauncherMatch[] {
    return rankApplications(entries, query, history, now)
  }

  function launch(entry: AppEntry): boolean {
    let parsed: [boolean, string[] | null]
    try {
      parsed = GLib.shell_parse_argv(entry.exec)
    } catch (cause) {
      console.error(`Launcher exec parse (${entry.id}):`, cause)
      return false
    }
    const [ok, rawArgv] = parsed
    if (!ok || !rawArgv || rawArgv.length === 0) return false

    const argv = expandDesktopExec(rawArgv, {
      name: entry.name,
      icon: entry.icon,
      desktopPath: entry.desktopPath,
    })
    if (argv.length === 0) return false

    const info = desktopInfos.get(entry.id) ?? null
    const launchContext = Gdk.Display.get_default()?.get_app_launch_context() ?? null
    const activationToken =
      launchContext && info ? launchContext.get_startup_notify_id(info, []) : null
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const command = buildLaunchCommand({
      id: entry.id,
      name: entry.name,
      argv,
      path: entry.path,
      terminal: entry.terminal,
      activationToken,
      suffix,
    })

    history = recordLaunch(history, entry.id, Date.now())
    saveHistory(history)

    execAsync(command).catch((cause) => {
      if (activationToken) launchContext?.launch_failed(activationToken)
      console.error(`Launcher spawn (${entry.id}):`, cause)
    })
    return true
  }

  refresh()

  return {
    refresh,
    search,
    openIds,
    launch,
  }
}

export type Applications = ReturnType<typeof createApplications>
