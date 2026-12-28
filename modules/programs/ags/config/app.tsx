import app from "ags/gtk4/app"
import { createRoot, getScope, onCleanup } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import { readFile } from "ags/file"
import Bar from "./bar/Bar"
import VolumeOsd from "./osd/VolumeOsd"
import { createNiri } from "./services/niri"
import { createMpd } from "./services/mpd"
import { createSystemStats } from "./services/system"
import { createVolumeOsd } from "./services/volume-osd"
import { createRazerBattery } from "./services/razer-battery"
import { createWorldClocks } from "./services/world-clocks"
import { createWallpaperPicker } from "./wallpaper/WallpaperPicker"
import { createPower } from "./services/power"
import { createWeather } from "./services/weather"
import { createMired } from "./services/mired"
import { createSidePanel } from "./side-panel/SidePanel"
import { createNotifications } from "./services/notifications"
import { createNotificationPopups } from "./notifications/NotificationPopups"
import { createLauncher } from "./launcher/Launcher"
import style from "./style.scss"

const themePath = `${GLib.get_user_config_dir()}/ags-theme.css`
const theme = GLib.file_test(themePath, GLib.FileTest.EXISTS) ? readFile(themePath) : ""
let currentCss = `${style}\n${theme}`
let wallpaperPicker: ReturnType<typeof createWallpaperPicker> | undefined
let toggleSidePanel: ((monitor?: Gdk.Monitor) => void) | undefined
let toggleLauncher: ((monitor?: Gdk.Monitor) => void) | undefined
let reloadLauncherCss: ((css: string) => void) | undefined

app.start({
  css: currentCss,
  requestHandler([command, output], response) {
    if (command === "reload-css") {
      const css = readFile(`${GLib.get_user_config_dir()}/ags-style.css`)
      currentCss = css
      app.apply_css(css, true)
      wallpaperPicker?.reloadCss(css)
      reloadLauncherCss?.(css)
      response("Styles reloaded")
    } else if (command === "wallpaper") {
      wallpaperPicker?.toggle()
      response("Wallpaper picker toggled")
    } else if (command === "panel") {
      const monitor = output
        ? app.get_monitors().find((monitor) => monitor.connector === output)
        : undefined
      if (output && !monitor) {
        response(`Unknown output: ${output}`)
        return
      }
      toggleSidePanel?.(monitor)
      response("Side panel toggled")
    } else if (command === "launcher") {
      const monitor = output
        ? app.get_monitors().find((monitor) => monitor.connector === output)
        : undefined
      if (output && !monitor) {
        response(`Unknown output: ${output}`)
        return
      }
      toggleLauncher?.(monitor)
      response("Launcher toggled")
    } else {
      response("Unknown command")
    }
  },
  main() {
    const settings = Gtk.Settings.get_default()
    if (settings) {
      settings.gtk_font_rendering = Gtk.FontRendering.MANUAL
      settings.gtk_hint_font_metrics = true
    }

    const services = {
      niri: createNiri(),
      mpd: createMpd(),
      system: createSystemStats(),
      volumeOsd: createVolumeOsd(),
      razer: createRazerBattery(),
      weather: createWeather(),
      worldClocks: createWorldClocks(),
    }
    const notifications = createNotifications()
    const notificationPopups = createNotificationPopups(notifications)
    // Refresh stale cached weather after the bar finishes its initial paint.
    let initialWeatherRefresh: number | undefined = GLib.idle_add(
      GLib.PRIORITY_DEFAULT_IDLE,
      () => {
        initialWeatherRefresh = undefined
        if (
          services.weather.location.peek() &&
          (!services.weather.forecast.peek() ||
            Date.now() - services.weather.updatedAt.peek() > 15 * 60_000) &&
          !services.weather.busy.peek()
        )
          void services.weather.refresh()
        return GLib.SOURCE_REMOVE
      },
    )

    const focusedOutput = () =>
      services.niri.state.peek().workspaces.find((workspace) => workspace.is_focused)?.output ??
      undefined
    wallpaperPicker = createWallpaperPicker(`${style}\n${theme}`, focusedOutput)
    const scope = getScope()
    let sidePanel: ReturnType<typeof createSidePanel> | undefined
    const ensureSidePanel = () =>
      // Event callbacks must attach these resources to the application's lifetime.
      (sidePanel ??= scope.run(() =>
        createSidePanel({
          power: createPower(),
          weather: services.weather,
          mired: createMired(),
          volumeOsd: services.volumeOsd,
          focusedOutput,
          openWallpapers: (monitor) => wallpaperPicker?.open(monitor),
          notifications,
          onGeometry: notificationPopups.setPanelGeometry,
          popupBounds: notificationPopups.bounds,
        }),
      ))
    const togglePanel = (monitor?: Gdk.Monitor) => ensureSidePanel().toggle(monitor)
    const openWeather = (monitor?: Gdk.Monitor) => ensureSidePanel().toggleWeather(monitor)
    toggleSidePanel = togglePanel

    let launcher: ReturnType<typeof createLauncher> | undefined
    toggleLauncher = (monitor?: Gdk.Monitor) => {
      const instance = (launcher ??= scope.run(() =>
        createLauncher({
          initialCss: currentCss,
          focusedOutput,
          windowAppIds: () =>
            services.niri.state.peek().windows.flatMap(({ app_id }) => app_id ?? []),
        }),
      ))
      // An app that opens would stay hidden behind the wallpaper preview.
      wallpaperPicker?.close()
      instance.toggle(monitor)
    }
    reloadLauncherCss = (css: string) => launcher?.reloadCss(css)

    const windows = new Map<Gdk.Monitor, () => void>()
    const monitors = Gdk.Display.get_default()!.get_monitors()
    function syncMonitors() {
      wallpaperPicker?.endPreview()
      const current = app.get_monitors()
      for (const [monitor, dispose] of windows) {
        if (!current.includes(monitor)) {
          dispose()
          windows.delete(monitor)
        }
      }
      for (const monitor of current) {
        if (!windows.has(monitor))
          createRoot((dispose) => {
            app.add_window(Bar({ monitor, services, togglePanel, openWeather }))
            if (monitor.connector === "DP-1") VolumeOsd({ monitor, volumeOsd: services.volumeOsd })
            windows.set(monitor, dispose)
          })
      }
    }
    const changed = monitors.connect("items-changed", syncMonitors)
    onCleanup(() => {
      if (initialWeatherRefresh !== undefined) GLib.Source.remove(initialWeatherRefresh)
      initialWeatherRefresh = undefined
      toggleSidePanel = undefined
      toggleLauncher = undefined
      reloadLauncherCss = undefined
      monitors.disconnect(changed)
      for (const dispose of windows.values()) dispose()
    })
    syncMonitors()
  },
})
