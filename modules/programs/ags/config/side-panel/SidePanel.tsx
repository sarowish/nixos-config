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
import { PopupFrame, shadowRoom } from "../widgets/PopupFrame"
import { fromCorner } from "../widgets/popup-motion"
import { AnimatedHeight } from "./AnimatedHeight"
import { BlurBehind } from "./BlurBehind"
import { PanelEntrance } from "./PanelEntrance"
import { PanelPages, type PanelPage } from "./PanelPages"
import { createWeatherSummary } from "./WeatherSummary"
import { createWeatherPage } from "./WeatherPage"
import { createAudioControls } from "./AudioControls"
import { createMiredControls } from "./MiredControls"
import { createQuickActions } from "./QuickActions"
import type { Notifications } from "../services/notifications"
import { NotificationSection } from "../notifications/NotificationHistory"
import Cairo from "cairo"
import type { PanelGeometry, PopupBounds } from "../notifications/NotificationPopups"

// The space between the panel and the screen edge, the bar and the top of the screen.
const gap = 8
// The corner radius of .panel-content.
const cornerRadius = 24
const maximumWidth = 400
const sectionGap = 16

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
  onGeometry?: (geometry: PanelGeometry | null) => void
  popupBounds?: Accessor<PopupBounds | null>
}) {
  const [monitor, setMonitor] = createState<Gdk.Monitor | null>(null)
  const open = monitor((value) => value !== null)
  // Stays true until the panel has closed, so that nothing in it is reset in plain sight.
  const [shown, setShown] = createState(false)
  const [now, setNow] = createState(Date.now())
  const [page, setPage] = createState<PanelPage>("controls")
  const [weatherShown, setWeatherShown] = createState(false)
  const weatherActive = createComputed(() => shown() && weatherShown())
  const audioControls = createAudioControls()
  const miredControls = createMiredControls(mired)
  const quickActions = createQuickActions({
    power,
    notifications,
    now,
    open: shown,
    onOpenWallpapers: () => {
      const output = monitor.peek()
      close()
      if (output) openWallpapers(output)
    },
    onClose: () => close(),
  })
  let weatherRefresh: number | undefined
  let width = maximumWidth
  let maximumHeight = 0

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

  const summary = createWeatherSummary({ weather, now, onOpen: () => setPage("weather") })
  const notificationSection = (
    <NotificationSection notifications={notifications} gap={sectionGap} />
  ) as Gtk.Widget
  // The bottom alignment keeps the rows in place while the panel is still taller than they are.
  const controls = (
    <scrolledwindow
      class="control-page"
      hscrollbarPolicy={Gtk.PolicyType.NEVER}
      propagateNaturalHeight
      valign={Gtk.Align.END}
    >
      <box orientation={Gtk.Orientation.VERTICAL} spacing={sectionGap}>
        {summary.widget}
        <box orientation={Gtk.Orientation.VERTICAL}>
          {notificationSection}
          {audioControls.widget}
        </box>
        {miredControls.widget}
        {quickActions.widget}
      </box>
    </scrolledwindow>
  ) as Gtk.ScrolledWindow
  const weatherPage = createWeatherPage({
    weather,
    now,
    active: weatherActive,
    onBack: () => {
      setPage("controls")
      summary.widget.grab_focus()
    },
  })
  const pages = new PanelPages({ hexpand: true, vexpand: true, overflow: Gtk.Overflow.HIDDEN })
  pages.setup({
    controls,
    rows: () => [
      summary.widget,
      notificationSection,
      audioControls.widget,
      miredControls.widget,
      ...quickActions.rows(),
    ],
    summary,
    weather: weatherPage,
    onWeatherShown: setWeatherShown,
  })
  createEffect(() => {
    pages.show_page(page(), true)
    notifications.setExpanded(open() && page() === "controls")
  })
  const height = new AnimatedHeight()
  height.setup(pages, () => reportGeometry())
  // How much of the way the panel has come while it opens or closes.
  let reach = 0
  function reportGeometry() {
    // The weather page grows to the full height in its own time.
    const tallest = page.peek() === "weather" ? maximumHeight : height.tallest()
    onGeometry({
      monitor: window.gdkmonitor,
      width: Math.round(reach * (gap + width)),
      top: gap + maximumHeight - tallest,
    })
  }
  const content = (
    <box
      class="panel-content"
      orientation={Gtk.Orientation.VERTICAL}
      overflow={Gtk.Overflow.HIDDEN}
    >
      {height}
    </box>
  ) as Gtk.Box
  const blurred = new BlurBehind()
  blurred.setup(content, cornerRadius)
  const frame = new PopupFrame({ valign: Gtk.Align.END })
  frame.setup(blurred)
  const entrance = new PanelEntrance(
    frame,
    (panel, arriving) => {
      frame.show_frame(panel, fromCorner.origin)
      pages.show_arrival(arriving)
      reach = panel.reach
      reportGeometry()
    },
    (opened) => (opened ? refreshWeather() : hide()),
  )
  const window = new Astal.Window({
    name: "panel",
    namespace: "ags-side-panel",
    css_classes: ["SidePanel"],
    layer: Astal.Layer.OVERLAY,
    // The window always covers the full height, so only the panel in it changes its size.
    anchor: Astal.WindowAnchor.TOP | Astal.WindowAnchor.BOTTOM | Astal.WindowAnchor.RIGHT,
    // Unlike the other popups, this one lets the compositor keep it above the bar.
    exclusivity: Astal.Exclusivity.NORMAL,
    margin_top: gap - shadowRoom.top,
    margin_bottom: gap - shadowRoom.bottom,
    margin_right: gap - shadowRoom.x,
    keymode: Astal.Keymode.NONE,
    child: frame,
  })
  // Clicks around the panel go to the backdrop, and a closing panel takes none at all.
  function updateInput() {
    const region = new Cairo.Region()
    if (monitor.peek())
      region.unionRectangle({
        x: shadowRoom.x,
        y: window.get_height() - frame.get_height() + shadowRoom.top,
        width: Math.max(0, frame.get_width() - 2 * shadowRoom.x),
        height: Math.max(0, frame.get_height() - shadowRoom.top - shadowRoom.bottom),
      })
    window.get_surface()?.set_input_region(region)
  }
  let disconnectLayout: (() => void) | undefined
  const realized = window.connect_after("realize", () => {
    disconnectLayout?.()
    const surface = window.get_surface()!
    const layout = surface.connect_after("layout", updateInput)
    disconnectLayout = () => surface.disconnect(layout)
  })
  const keys = new Gtk.EventControllerKey({
    name: "panel-keys",
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  keys.connect("key-pressed", (_keys, key) => {
    if (key !== Gdk.KEY_Escape) return false
    // An open menu closes itself first.
    if (window.get_focus()?.get_ancestor(Gtk.Popover.$gtype)) return false
    if (miredControls.cancelEdit() || audioControls.cancel() || quickActions.cancel()) return true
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

  function refreshWeather() {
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

  function hide() {
    window.set_visible(false)
    frame.thaw()
    setShown(false)
    onGeometry(null)
  }

  function close(immediate = false) {
    if (!monitor.peek()) return
    cancelWeatherRefresh()
    // The panel keeps its last look while it closes, even if that changes what is in it.
    if (!immediate) frame.freeze()
    setMonitor(null)
    updateInput()
    window.keymode = Astal.Keymode.NONE
    window.set_focus(null)
    backdrop.set_visible(false)
    if (immediate) hide()
    else entrance.leave()
  }

  function show(output: Gdk.Monitor, targetPage: PanelPage = "controls") {
    dismissOthers()
    // A closed panel opens with the page already there.
    if (!window.visible) pages.show_page(targetPage, false)
    setPage(targetPage)
    window.gdkmonitor = output
    backdrop.gdkmonitor = output
    const screen = output.get_geometry()
    const bar = app.get_window(`bar-${output.connector}`)?.get_height() ?? 0
    maximumHeight = screen.height - bar - gap * 2
    width = Math.min(maximumWidth, screen.width - gap * 2)
    height.setBounds(width, maximumHeight)
    weatherPage.widget.height_request = maximumHeight
    window.set_default_size(width + 2 * shadowRoom.x, -1)
    frame.thaw()
    entrance.prepare(targetPage)
    window.keymode = Astal.Keymode.EXCLUSIVE
    setMonitor(output)
    setShown(true)
    updateInput()
    backdrop.present()
    window.present()
    // GTK focuses the first control when a window opens. Start without a highlight instead, except
    // in the city search, which is there to be typed in.
    if (targetPage === "controls" || weather.location.peek()) window.set_focus(null)
    cancelWeatherRefresh()
    entrance.arrive()
    void power.refresh()
  }

  createEffect(() => {
    page()
    if (monitor.peek()) reportGeometry()
  })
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
    window.disconnect(realized)
    disconnectLayout?.()
    volumeOsd.setPanelVisible(false)
    notifications.setExpanded(false)
    onGeometry(null)
    cancelWeatherRefresh()
    entrance.teardown()
    frame.teardown()
    blurred.teardown()
    height.teardown()
    pages.teardown()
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
