import app from "ags/gtk4/app"
import { createComputed, createEffect, createState, onCleanup, type Accessor } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import { interval } from "ags/time"
import GLib from "gi://GLib?version=2.0"
import type { createPower } from "../services/power"
import type { createWeather } from "../services/weather"
import type { createMired } from "../services/mired"
import type { createVolumeOsd } from "../services/volume-osd"
import { registerOverlay } from "../widgets/overlays"
import WeatherCard from "./WeatherCard"
import WeatherPage from "./WeatherPage"
import AudioControls from "./AudioControls"
import { createMiredControls } from "./MiredControls"
import PowerControls from "./PowerControls"
import type { Notifications } from "../services/notifications"
import { NotificationPage, NotificationSection } from "../notifications/NotificationHistory"
import Cairo from "cairo"
import type { PopupBounds } from "../notifications/NotificationPopups"

export function createSidePanel({
  power,
  weather,
  mired,
  volumeOsd,
  focusedOutput,
  openWallpapers,
  notifications,
  onGeometry = () => {},
  popupBounds,
}: {
  power: ReturnType<typeof createPower>
  weather: ReturnType<typeof createWeather>
  mired: ReturnType<typeof createMired>
  volumeOsd: ReturnType<typeof createVolumeOsd>
  focusedOutput: () => string | undefined
  openWallpapers: (monitor: Gdk.Monitor) => void
  notifications: Notifications
  onGeometry?: (monitor: Gdk.Monitor | null, width: number) => void
  popupBounds?: Accessor<PopupBounds | null>
}) {
  const [monitor, setMonitor] = createState<Gdk.Monitor | null>(null)
  const open = monitor((value) => value !== null)
  const [now, setNow] = createState(Date.now())
  const [page, setPage] = createState<"controls" | "notifications" | "weather">("controls")
  const weatherActive = createComputed(() => open() && page() === "weather")
  const miredControls = createMiredControls(mired)
  let progress = 0
  let target = 0
  let from = 0
  let started = 0
  let tick: number | undefined
  let weatherRefresh: number | undefined
  let width = 400

  const backdrop = new Astal.Window({
    name: "panel-backdrop",
    namespace: "ags-popup-backdrop",
    css_classes: ["PopupBackdrop"],
    layer: Astal.Layer.OVERLAY,
    anchor:
      Astal.WindowAnchor.TOP |
      Astal.WindowAnchor.BOTTOM |
      Astal.WindowAnchor.LEFT |
      Astal.WindowAnchor.RIGHT,
    exclusivity: Astal.Exclusivity.IGNORE,
    keymode: Astal.Keymode.NONE,
  })
  const outside = new Gtk.GestureClick({ button: 0 })
  outside.connect("pressed", () => close())
  backdrop.add_controller(outside)
  backdrop.set_child(new Gtk.Box({ hexpand: true, vexpand: true }))
  // A newly mapped full-screen backdrop can stack above an existing popup.
  // Leave its rectangle out of the input region so it stays clickable without
  // changing overlay layers or unmapping the popup during the panel animation.
  function updateBackdropInput() {
    const output = monitor.peek()
    const surface = backdrop.get_surface()
    if (!output || !surface) return
    const screen = output.get_geometry()
    const region = new Cairo.Region()
    region.unionRectangle({ x: 0, y: 0, width: screen.width, height: screen.height })
    const popup = popupBounds?.peek()
    if (popup?.monitor === output)
      region.subtractRectangle({ x: popup.x, y: popup.y, width: popup.width, height: popup.height })
    surface.set_input_region(region)
  }
  let disconnectBackdropLayout: (() => void) | undefined
  const backdropRealized = backdrop.connect_after("realize", () => {
    disconnectBackdropLayout?.()
    const surface = backdrop.get_surface()!
    const layout = surface.connect_after("layout", updateBackdropInput)
    disconnectBackdropLayout = () => surface.disconnect(layout)
    updateBackdropInput()
  })
  createEffect(() => {
    monitor()
    popupBounds?.()
    updateBackdropInput()
  })

  const closeButton = (
    <button class="icon-button" tooltipText="Close panel (Escape)" onClicked={() => close()}>
      <image iconName="window-close-symbolic" pixelSize={18} />
    </button>
  ) as Gtk.Button
  const powerScroll = (
    <scrolledwindow hscrollbarPolicy={Gtk.PolicyType.NEVER} propagateNaturalHeight>
      <PowerControls power={power} now={now} open={open} onClose={close} />
    </scrolledwindow>
  ) as Gtk.ScrolledWindow
  const summary = (
    <WeatherCard weather={weather} now={now} onOpen={() => setPage("weather")} />
  ) as Gtk.Button
  const controls = (
    <box class="control-page" orientation={Gtk.Orientation.VERTICAL} vexpand>
      <box class="panel-header" spacing={12}>
        <box orientation={Gtk.Orientation.VERTICAL} hexpand spacing={3}>
          <label class="panel-title" xalign={0} label="Control center" />
          <label
            class="muted"
            xalign={0}
            label={now(
              (value) =>
                GLib.DateTime.new_from_unix_local(Math.floor(value / 1000)).format("%A, %e %B") ??
                "",
            )}
          />
        </box>
        {closeButton}
      </box>
      <scrolledwindow class="panel-main" vexpand hscrollbarPolicy={Gtk.PolicyType.NEVER}>
        <box orientation={Gtk.Orientation.VERTICAL} spacing={16} vexpand>
          {summary}
          <button
            class="wallpaper-shortcut"
            onClicked={() => {
              const output = monitor.peek()
              close()
              if (output) openWallpapers(output)
            }}
          >
            <box spacing={12}>
              <image iconName="preferences-desktop-wallpaper-symbolic" pixelSize={24} />
              <box orientation={Gtk.Orientation.VERTICAL} hexpand spacing={3}>
                <label class="section-title" xalign={0} label="Wallpapers" />
                <label class="muted" xalign={0} label="Choose a background & accent" />
              </box>
              <image iconName="go-next-symbolic" pixelSize={16} />
            </box>
          </button>
          {miredControls.widget}
          <AudioControls />
          <NotificationSection
            notifications={notifications}
            onExpand={() => setPage("notifications")}
          />
        </box>
      </scrolledwindow>
      {powerScroll}
    </box>
  ) as Gtk.Box
  const pages = new Gtk.Stack({
    hexpand: true,
    vexpand: true,
    hhomogeneous: false,
    vhomogeneous: false,
    transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
    transition_duration: 220,
  })
  pages.add_named(controls, "controls")
  pages.add_named(
    NotificationPage({
      notifications,
      onBack: () => setPage("controls"),
      onClose: () => close(),
    }) as Gtk.Widget,
    "notifications",
  )
  const weatherPage = (
    <WeatherPage
      weather={weather}
      now={now}
      active={weatherActive}
      onBack={() => {
        setPage("controls")
        summary.grab_focus()
      }}
      onClose={() => close()}
    />
  ) as Gtk.Widget
  pages.add_named(weatherPage, "weather")
  createEffect(() => {
    pages.visible_child_name = page()
    notifications.setExpanded(open() && page() === "notifications")
  })
  const content = (
    <box class="panel-content" orientation={Gtk.Orientation.VERTICAL}>
      {pages}
    </box>
  ) as Gtk.Box
  const window = new Astal.Window({
    name: "panel",
    namespace: "ags-side-panel",
    css_classes: ["SidePanel"],
    layer: Astal.Layer.OVERLAY,
    anchor: Astal.WindowAnchor.TOP | Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.RIGHT,
    exclusivity: Astal.Exclusivity.IGNORE,
    keymode: Astal.Keymode.NONE,
    child: content,
  })
  const keys = new Gtk.EventControllerKey({
    name: "panel-keys",
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  keys.connect("key-pressed", (_keys, key) => {
    if (key !== Gdk.KEY_Escape) return false
    if (miredControls.cancelEdit()) return true
    close()
    return true
  })
  window.add_controller(keys)
  app.add_window(backdrop)
  app.add_window(window)
  const dismissOthers = registerOverlay(close)

  function cancelWeatherRefresh() {
    if (weatherRefresh !== undefined) GLib.Source.remove(weatherRefresh)
    weatherRefresh = undefined
  }

  function animate(next: number) {
    cancelWeatherRefresh()
    from = progress
    target = next
    started = 0
    if (tick !== undefined) return
    tick = window.add_tick_callback((_widget, clock) => {
      const now = clock.get_frame_time()
      if (!started) started = now
      const elapsed = Math.min(1, (now - started) / 200_000)
      progress = from + (target - from) * (1 - (1 - elapsed) ** 3)
      window.margin_right = Math.round((1 - progress) * (1 - width))
      onGeometry(window.gdkmonitor, Math.max(0, width + window.margin_right))
      if (elapsed < 1) return true
      tick = undefined
      if (!target) {
        window.set_visible(false)
        onGeometry(null, 0)
      } else {
        // Let the final animation frame paint before initializing weather networking.
        weatherRefresh = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          weatherRefresh = undefined
          if (
            monitor.peek() &&
            weather.location.peek() &&
            Date.now() - weather.updatedAt.peek() > 15 * 60_000 &&
            !weather.busy.peek()
          )
            void weather.refresh()
          return GLib.SOURCE_REMOVE
        })
      }
      return false
    })
  }

  function close(immediate = false) {
    if (!monitor.peek()) return
    cancelWeatherRefresh()
    setMonitor(null)
    window.keymode = Astal.Keymode.NONE
    content.sensitive = false
    backdrop.set_visible(false)
    if (immediate) {
      if (tick !== undefined) window.remove_tick_callback(tick)
      tick = undefined
      progress = target = 0
      window.set_visible(false)
      onGeometry(null, 0)
    } else animate(0)
  }

  function show(
    output: Gdk.Monitor,
    targetPage: "controls" | "notifications" | "weather" = "controls",
  ) {
    dismissOthers()
    const hidden = !window.visible
    if (hidden) pages.transition_type = Gtk.StackTransitionType.NONE
    setPage(targetPage)
    pages.visible_child_name = targetPage
    if (hidden) pages.transition_type = Gtk.StackTransitionType.SLIDE_LEFT_RIGHT
    window.gdkmonitor = output
    backdrop.gdkmonitor = output
    const geometry = output.get_geometry()
    width = Math.min(400, geometry.width)
    content.width_request = width
    powerScroll.max_content_height = Math.floor(geometry.height * 0.6)
    window.set_default_size(width, 0)
    window.margin_right = Math.round((1 - progress) * (1 - width))
    onGeometry(output, Math.max(0, width + window.margin_right))
    content.sensitive = true
    window.keymode = Astal.Keymode.EXCLUSIVE
    setMonitor(output)
    backdrop.present()
    window.present()
    if (targetPage === "controls") closeButton.grab_focus()
    else if (targetPage === "weather" && weather.location.peek())
      weatherPage.child_focus(Gtk.DirectionType.TAB_FORWARD)
    animate(1)
    void power.refresh()
  }

  createEffect(() => {
    const visible = open()
    volumeOsd.setPanelVisible(visible)
    if (!visible) return
    setNow(Date.now())
    const timer = interval(30_000, () => setNow(Date.now()))
    onCleanup(() => timer.cancel())
  })
  const monitors = Gdk.Display.get_default()!.get_monitors()
  const changed = monitors.connect("items-changed", () => {
    const current = monitor.peek()
    if (current && !app.get_monitors().includes(current)) close(true)
  })
  onCleanup(() => {
    monitors.disconnect(changed)
    backdrop.disconnect(backdropRealized)
    disconnectBackdropLayout?.()
    volumeOsd.setPanelVisible(false)
    notifications.setExpanded(false)
    onGeometry(null, 0)
    cancelWeatherRefresh()
    if (tick !== undefined) window.remove_tick_callback(tick)
    window.destroy()
    backdrop.destroy()
  })

  function resolveMonitor(output?: Gdk.Monitor) {
    return (
      output ??
      app.get_monitors().find((candidate) => candidate.connector === focusedOutput()) ??
      app.get_monitors()[0]
    )
  }

  return {
    monitor,
    close,
    toggle(output?: Gdk.Monitor) {
      const current = resolveMonitor(output)
      if (!current) return
      if (monitor.peek() === current) close()
      else show(current, "controls")
    },
    toggleWeather(output?: Gdk.Monitor) {
      const current = resolveMonitor(output)
      if (!current) return
      if (monitor.peek() === current) {
        if (page.peek() === "weather") close()
        else setPage("weather")
      } else show(current, "weather")
    },
  }
}
