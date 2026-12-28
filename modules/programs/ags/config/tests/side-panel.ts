// direnv exec . ags run tests/side-panel.ts --gtk 4
// Temporary surfaces and fake power/weather; never schedules or executes a power action.
import app from "ags/gtk4/app"
import { createRoot, createState } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Wp from "gi://AstalWp?version=0.1"
import GLib from "gi://GLib?version=2.0"
import { timeout } from "ags/time"
import { createSidePanel } from "../side-panel/SidePanel"
import type WeatherScene from "../side-panel/WeatherScene"
import { createVolumeOsd } from "../services/volume-osd"
import type { createPower, PowerAction } from "../services/power"
import type { createWeather } from "../services/weather"
import type { createMired, MiredState } from "../services/mired"
import { temperaturePosition } from "../services/mired-temperature"
import type { Forecast, WeatherLocation } from "../services/weather-state"
import type { ShutdownSchedule } from "../services/power-state"
import { registerOverlay } from "../widgets/overlays"
import { texturePixels } from "./texture-pixels"
import style from "../style.scss"
import { notificationFixture } from "./notification-fixture"
import { createNotificationPopups } from "../notifications/NotificationPopups"
import { shadowRoom } from "../widgets/PopupFrame"

// The space around the panel. The test session has no bar for it to sit above.
const gap = 8
// How long to wait until the panel has opened or closed, with time to spare for slow frames.
const openingMs = 1100
const closingMs = 500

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

function widgetFrame(widget: Gtk.Widget, window: Gtk.Window) {
  const snapshot = new Gtk.Snapshot()
  new Gtk.WidgetPaintable({ widget }).snapshot(snapshot, widget.get_width(), widget.get_height())
  const node = snapshot.to_node()
  check(node, "The widget produced no visible content")
  const texture = window.get_renderer()!.render_texture(node!, widget.compute_bounds(widget)[1])
  return texturePixels(texture)
}

/** How much two frames differ, with the second one moved to the left. */
function difference(
  a: ReturnType<typeof widgetFrame>,
  b: ReturnType<typeof widgetFrame>,
  shift = 0,
) {
  let sum = 0
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < (a.width - shift) * a.channels; x++)
      sum += Math.abs(a.pixels[y * a.stride + x] - b.pixels[y * b.stride + x + shift * b.channels])
  return sum
}

function paintedHeight(frame: ReturnType<typeof widgetFrame>) {
  let top = frame.height
  let bottom = -1
  for (let y = 0; y < frame.height; y++)
    for (let x = 0; x < frame.width; x++)
      if (frame.pixels[y * frame.stride + x * frame.channels + 3] > 32) {
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
  return bottom < top ? 0 : bottom - top + 1
}

async function checkReadoutCursor(
  entry: Gtk.Entry,
  sample: string,
  other: Gtk.Widget,
  window: Gtk.Window,
) {
  const original = entry.text
  entry.text = sample
  other.grab_focus()
  await wait(30)
  const reference = widgetFrame(entry, window)
  entry.grab_focus()
  entry.set_position(-1)
  await wait(30)
  const focused = widgetFrame(entry, window)
  check(
    focused.width === reference.width && focused.height === reference.height,
    "Shortening the cursor should not resize the number field",
  )
  const text = entry.get_delegate() as Gtk.Text
  const [cursor] = text.compute_cursor_extents(entry.cursor_position)
  const cursorX = text.compute_bounds(entry)[1].get_x() + cursor!.get_x()
  for (let y = 0; y < reference.height; y++)
    for (let x = 0; x < reference.width; x++) {
      if (Math.abs(x - cursorX) <= 8) continue
      // The focused field has a background, which shows through all but the solid digits.
      if (reference.pixels[y * reference.stride + x * reference.channels + 3] < 255) continue
      for (let c = 0; c < reference.channels; c++)
        check(
          reference.pixels[y * reference.stride + x * reference.channels + c] ===
            focused.pixels[y * focused.stride + x * focused.channels + c],
          "Shortening the cursor must not clip or move the numbers",
        )
    }
  entry.text = ""
  await wait(30)
  const cursorHeight = paintedHeight(widgetFrame(entry, window))
  const numberHeight = paintedHeight(reference)
  check(
    cursorHeight >= numberHeight * 0.9 && cursorHeight <= numberHeight * 1.2,
    `Cursor height should match the digits, rather than the full line: ${cursorHeight}/${numberHeight}`,
  )
  entry.text = original
  entry.select_region(0, -1)
}

app.start({
  instanceName: "side-panel-smoke",
  css: style,
  async main() {
    GLib.log_set_always_fatal(GLib.LogLevelFlags.LEVEL_ERROR | GLib.LogLevelFlags.LEVEL_CRITICAL)
    // Keep the native cursor visible for the rendered height checks.
    Gtk.Settings.get_default()!.gtk_cursor_blink = false
    let dispose = () => {}
    try {
      let panel!: ReturnType<typeof createSidePanel>
      let panelCard!: Gtk.Widget
      let notificationPopups!: ReturnType<typeof createNotificationPopups>
      let fixture!: ReturnType<typeof notificationFixture>
      let setForecast!: (value: Forecast | null) => void
      let setLocation!: (value: WeatherLocation | null) => void
      let setWeatherUpdatedAt!: (value: number) => void
      let setWeatherResults!: (value: WeatherLocation[]) => void
      let selectedCity: WeatherLocation | undefined
      let setSchedule!: (value: ShutdownSchedule | null) => void
      let setMiredState!: (value: MiredState) => void
      let setMiredError!: (value: string) => void
      const miredCalls: Array<{
        kind: "applyTemperature" | "scrubTemperature" | "applyIdentity"
        value: number | boolean
        durationMs?: number
      }> = []
      let dismissPanel!: () => void
      let launched: Gdk.Monitor | undefined
      const scheduleRequests: number[] = []
      const powerActions: PowerAction[] = []
      let weatherRefreshes = 0
      let widthAtRefresh = 0
      createRoot((cleanup) => {
        dispose = cleanup
        const [schedule, updateSchedule] = createState<ShutdownSchedule | null>(null)
        setSchedule = updateSchedule
        const power: ReturnType<typeof createPower> = {
          available: createState(true)[0],
          schedule,
          busy: createState(false)[0],
          error: createState("")[0],
          refresh: async () => {},
          scheduleShutdown: async (when) => {
            scheduleRequests.push(when)
            updateSchedule({ type: "poweroff", when })
            return true
          },
          cancelShutdown: async () => false,
          act: async (action) => {
            powerActions.push(action)
            return false
          },
        }
        const [location, updateLocation] = createState<WeatherLocation | null>(null)
        const [forecast, updateForecast] = createState<Forecast | null>(null)
        const [updatedAt, updateUpdatedAt] = createState(Date.now())
        const [results, updateResults] = createState<WeatherLocation[]>([])
        setForecast = updateForecast
        setLocation = updateLocation
        setWeatherUpdatedAt = updateUpdatedAt
        setWeatherResults = updateResults
        const weather: ReturnType<typeof createWeather> = {
          location,
          forecast,
          airQuality: createState(null)[0],
          updatedAt,
          busy: createState(false)[0],
          error: createState("")[0],
          results,
          searching: createState(false)[0],
          searchError: createState("")[0],
          refresh: async () => {
            weatherRefreshes++
            widthAtRefresh = panelCard.get_width()
            updateUpdatedAt(Date.now())
          },
          search: async (query) => {
            if (!query) updateResults([])
          },
          select: (city) => {
            selectedCity = city
            updateLocation(city)
            updateForecast(null)
            updateResults([])
          },
        }
        fixture = notificationFixture()
        notificationPopups = createNotificationPopups(fixture.notifications)
        fixture.state.receive(
          {
            id: 1,
            app: "Panel smoke test",
            desktopEntry: "",
            icon: "",
            image: "",
            summary: "Existing critical notification",
            body: "Keep this popup beside the panel.",
            timestamp: Date.now(),
            critical: true,
            transient: false,
            timeout: 0,
            actions: [],
          },
          0,
        )
        const historyTemplate = fixture.notifications.snapshot.peek().history[0]
        fixture.state.setDnd(true)
        for (let id = 2; id <= 11; id++)
          fixture.state.receive(
            {
              ...historyTemplate,
              id,
              app: "History layout test",
              summary: `Retained message ${id} with a long title that must wrap within its card`,
              body: "Messages from the same app should use the available panel space.",
              timestamp: GLib.DateTime.new_local(2026, 11, 28, 14, id, 0).to_unix() * 1000,
              critical: false,
            },
            0,
          )
        fixture.state.setDnd(false)
        const [miredState, updateMiredState] = createState<MiredState>({
          owner: null,
          available: false,
          temperature: null,
          identity: true,
        })
        const [miredError, updateMiredError] = createState("")
        setMiredState = updateMiredState
        setMiredError = updateMiredError
        const mired: ReturnType<typeof createMired> = {
          state: miredState,
          error: miredError,
          applyTemperature: async (kelvin, durationMs = -1) => {
            miredCalls.push({ kind: "applyTemperature", value: kelvin, durationMs })
            updateMiredError("")
            updateMiredState({
              ...miredState.peek(),
              temperature: kelvin,
              identity: false,
            })
            return true
          },
          scrubTemperature: async (kelvin) => {
            miredCalls.push({ kind: "scrubTemperature", value: kelvin, durationMs: 0 })
            updateMiredError("")
            updateMiredState({
              ...miredState.peek(),
              temperature: kelvin,
              identity: false,
            })
            return true
          },
          applyIdentity: async (identity, durationMs = -1) => {
            miredCalls.push({ kind: "applyIdentity", value: identity, durationMs })
            updateMiredError("")
            updateMiredState({
              ...miredState.peek(),
              identity,
            })
            return true
          },
        }
        panel = createSidePanel({
          power,
          weather,
          mired,
          notifications: fixture.notifications,
          onGeometry: notificationPopups.setPanelGeometry,
          popupBounds: notificationPopups.bounds,
          volumeOsd: createVolumeOsd(),
          focusedOutput: () => undefined,
          openWallpapers: (monitor) => {
            launched = monitor
          },
        })
        dismissPanel = registerOverlay(() => {})
      })

      const window = app.get_window("panel") as Astal.Window
      // The window also has room for the panel's shadow.
      panelCard = widgets(window).find((widget) => widget.has_css_class("panel-content"))!
      const popupWindow = app.get_window("notification-popups") as Astal.Window
      /** The space between the popups and the right edge of their screen. */
      const popupGap = () => {
        const bounds = notificationPopups.bounds.peek()
        return bounds ? bounds.monitor.get_geometry().width - (bounds.x + bounds.width) : -1
      }
      // Cursor snapshots need the output that actually receives keyboard focus.
      let activeMonitor: Gdk.Monitor | undefined
      // Every size and right edge the panel has while something opens it.
      async function openingSizes(open: () => void) {
        const widths = new Set<number>()
        const heights = new Set<number>()
        const edges = new Set<number>()
        const tick = window.add_tick_callback(() => {
          const [placed, bounds] = panelCard.compute_bounds(window)
          if (window.get_height() > 0 && placed && bounds.get_height() > 0) {
            widths.add(bounds.get_width())
            heights.add(bounds.get_height())
            edges.add(Math.round(window.get_width() - bounds.get_x() - bounds.get_width()))
          }
          return true
        })
        open()
        await wait(openingMs)
        window.remove_tick_callback(tick)
        return { widths: [...widths], heights: [...heights], edges: [...edges] }
      }
      // The heights of the controls themselves while something in them changes. Rows above the
      // change jump when these skip from the old height to the new one, even if the panel follows
      // slowly.
      async function heightsDuring(change: () => void) {
        const page = widgets(window).find((widget) => widget.has_css_class("control-page"))!
        const heights = new Set<number>()
        const tick = window.add_tick_callback(() => {
          heights.add(page.get_height())
          return true
        })
        change()
        await wait(300)
        window.remove_tick_callback(tick)
        return [...heights]
      }
      // PipeWire lists its outputs shortly after the start, which changes the height of the controls.
      for (let tries = 0; tries < 20 && !Wp.get_default()!.audio.speakers?.length; tries++)
        await wait(50)
      for (const monitor of app.get_monitors()) {
        const { widths, heights, edges } = await openingSizes(() => panel.toggle(monitor))
        check(
          heights.every((height) => height > heights.at(-1)! * 0.8 && height <= heights.at(-1)!),
          `The panel must open close to its final height, not grow from nothing: ${heights}`,
        )
        check(widths.length > 4, `The panel must grow smoothly: ${widths}`)
        check(
          edges.length === 1 && edges[0] === shadowRoom.x,
          `The panel must keep its place at the screen edge while it grows: ${edges}`,
        )
        check(
          window.visible && panel.monitor.peek() === monitor,
          "Panel did not open on the requested monitor",
        )
        const maximumHeight = monitor.get_geometry().height - gap * 2
        check(
          panelCard.get_height() <= maximumHeight,
          `Panel overflowed the screen: ${panelCard.get_height()}/${maximumHeight}`,
        )
        check(window.get_focus() === null, "Opening the panel must not highlight a control")
        check(
          panelCard.get_width() <= 440,
          `Panel overflowed its intended width: ${panelCard.get_width()}`,
        )
        check(
          window.margin_right + shadowRoom.x === gap &&
            window.margin_top + shadowRoom.top === gap &&
            window.margin_bottom + shadowRoom.bottom === gap,
          "The open panel must float beside the screen edge",
        )
        const historyGroup = widgets(window).find(
          (widget) =>
            widget.has_css_class("notification-group") &&
            widgets(widget).some(
              (child) => child instanceof Gtk.Label && child.label === "History layout test",
            ),
        )!
        const mappedCards = () =>
          widgets(historyGroup).filter(
            (widget) => widget.has_css_class("NotificationCard") && widget.get_mapped(),
          ).length
        check(mappedCards() === 3, "A long app group must start with its latest three messages")
        const more = widgets(historyGroup).find((widget) =>
          widget.has_css_class("notification-group-expand"),
        ) as Gtk.Button
        check(
          more.get_mapped() && more.label === "7 more",
          "A long app group must say how many messages it leaves out",
        )
        const [, moreBounds] = more.compute_bounds(historyGroup)
        const [, lastCardBounds] = widgets(historyGroup)
          .filter((widget) => widget.has_css_class("NotificationCard"))
          .at(-1)!
          .compute_bounds(historyGroup)
        check(
          moreBounds.get_y() >= lastCardBounds.get_y() + lastCardBounds.get_height(),
          "The line for older messages must follow the messages",
        )
        more.emit("clicked")
        await wait(300)
        check(
          mappedCards() === 10 && more.label === "Show less",
          "Expanding an app group must show every message and offer to shorten it again",
        )
        const historyCards = widgets(historyGroup).filter((widget) =>
          widget.has_css_class("NotificationCard"),
        )
        const timestamps = historyCards.map(
          (card) =>
            widgets(card).find((widget) =>
              widget.has_css_class("notification-entry-time"),
            ) as Gtk.Label,
        )
        check(
          timestamps[0]?.label === "14:11" && timestamps[1]?.label === "14:10",
          "Each history card must show its own local receipt time",
        )
        const firstCard = historyCards[0]
        const title = widgets(firstCard).find((widget) =>
          widget.has_css_class("notification-title"),
        ) as Gtk.Label
        const [, titleBounds] = title.compute_bounds(firstCard)
        const [, timeBounds] = timestamps[0].compute_bounds(firstCard)
        check(
          titleBounds.get_width() > 0 &&
            timeBounds.get_x() >= titleBounds.get_x() + titleBounds.get_width(),
          "A long title must not run into the time beside it",
        )
        check(
          timeBounds.get_x() + timeBounds.get_width() <= firstCard.get_width(),
          "Timestamps must remain inside their card",
        )
        const page = widgets(window).find((widget) =>
          widget.has_css_class("control-page"),
        ) as Gtk.ScrolledWindow
        const list = widgets(page).find((widget) =>
          widget.has_css_class("notification-scroller"),
        ) as Gtk.ScrolledWindow
        check(
          page.vadjustment.upper <= page.vadjustment.page_size &&
            (panelCard.get_height() < maximumHeight ||
              list.vadjustment.upper > list.vadjustment.page_size),
          "A long notification list must scroll before the rest of the panel does",
        )
        const section = widgets(window).find((widget) =>
          widget.has_css_class("notification-section"),
        )!
        const heading = widgets(section).find((widget) =>
          widget.has_css_class("notification-heading"),
        )!
        const total = widgets(heading).find((widget) =>
          widget.has_css_class("notification-total"),
        ) as Gtk.Label
        const sectionTitle = widgets(heading).find((widget) =>
          widget.has_css_class("section-title"),
        )!
        const [, sectionTitleBounds] = sectionTitle.compute_bounds(heading)
        const [, totalBounds] = total.compute_bounds(heading)
        const countGap =
          totalBounds.get_x() - sectionTitleBounds.get_x() - sectionTitleBounds.get_width()
        check(
          total.visible && total.label === "11" && countGap >= 0 && countGap <= 12,
          "The notification total must appear beside the section title",
        )
        more.emit("clicked")
        // The popup below only moves back once the list has become shorter.
        await wait(600)
        check(mappedCards() === 3, "Show less must return to the latest three messages")
        const singleGroup = widgets(window).find(
          (widget) =>
            widget.has_css_class("notification-group") &&
            widgets(widget).some(
              (child) => child instanceof Gtk.Label && child.label === "Panel smoke test",
            ),
        )!
        const mappedButtons = (root: Gtk.Widget, name: string) =>
          widgets(root).filter((widget) => widget.has_css_class(name) && widget.get_mapped()).length
        check(
          mappedButtons(singleGroup, "notification-group-expand") === 0 &&
            mappedButtons(singleGroup, "close-button") === 1 &&
            mappedButtons(singleGroup, "notification-dismiss") === 0,
          "A message alone in its card must have one dismiss button and no line for older messages",
        )
        check(
          mappedButtons(historyGroup, "notification-clear") === 1 &&
            mappedButtons(historyGroup, "close-button") === 0 &&
            mappedButtons(historyGroup, "notification-dismiss") === 3,
          "Messages that share a card must each have a dismiss button, and the card one Clear",
        )
        if (popupWindow.gdkmonitor === monitor) {
          const popup = notificationPopups.bounds.peek()!
          const panelTop = monitor.get_geometry().height - gap - panelCard.get_height()
          const reached = popup.y + popup.height + 10 > panelTop
          check(
            popupGap() === (reached ? panelCard.get_width() + gap : 0) + 12,
            `A popup must move beside the panel only if the panel reaches it: ${popupGap()}`,
          )
        }
        if (window.is_active) activeMonitor = monitor
        panel.toggle(monitor)
        await wait(100)
        panel.toggle(monitor)
        await wait(openingMs)
        check(
          window.visible && panelCard.get_width() === widths.at(-1),
          "Opening the panel again while it closes must bring it back",
        )
        panel.toggle(monitor)
        await wait(closingMs)
        check(!window.visible, "Toggle did not close the panel")
        check(popupGap() === 12, "Closing the panel must return existing popups to the screen edge")
      }
      const monitor = activeMonitor ?? app.get_monitors()[0]
      check(monitor, "No Wayland monitor is available")
      panel.toggle(monitor)
      await wait(openingMs)
      const empty = widgets(window)
      const emptySummary = empty.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("weather-summary"),
      ) as Gtk.Button
      emptySummary.emit("clicked")
      await wait(300)
      check(
        empty.some((widget) => widget instanceof Gtk.SearchEntry && widget.get_mapped()),
        "Weather without a location should open city search",
      )
      check(panelCard.get_width() <= 440, "The empty weather view should fit the panel")
      panel.close()
      await wait(closingMs)
      setLocation({ id: 1, name: "Test city", detail: "Test region", latitude: 0, longitude: 0 })
      const now = Math.floor(Date.now() / 1000)
      const forecast: Forecast = {
        timezone: "Asia/Tokyo",
        current: {
          time: now,
          temperature: 12,
          feelsLike: 10,
          wind: 8,
          gusts: 14,
          windDirection: 270,
          humidity: 70,
          dewPoint: 7,
          pressure: 1012,
          visibility: 24000,
          cloudCover: 40,
          uv: 1.5,
          code: 0,
          day: false,
        },
        quarters: [],
        hours: Array.from({ length: 24 }, (_, index) => ({
          time: now + index * 3600,
          temperature: [
            12, 12, 11, 11, 10, 10, 11, 13, 15, 17, 18, 19, 20, 20, 19, 18, 16, 15, 14, 13, 13, 12,
            12, 11,
          ][index],
          feelsLike: 10,
          humidity: 70,
          dewPoint: 7,
          chance: (index % 6) * 15,
          precipitation: (index % 6) * 0.2,
          snowfall: 0,
          code: 2,
          cloudCover: 40,
          pressure: 1012,
          visibility: 24000,
          wind: 8,
          gusts: 14,
          windDirection: 270,
          uv: 1,
          day: false,
        })),
        days: Array.from({ length: 7 }, (_, index) => ({
          time: now + index * 86400,
          high: 15 + index,
          low: 8 + index / 2,
          feelsHigh: 14 + index,
          feelsLow: 6 + index / 2,
          code: 2,
          sunrise: now,
          sunset: now + 36000,
          daylight: 36000,
          sunshine: 20000,
          uv: 2.5,
          precipitation: 2.4,
          snowfall: 0,
          chance: 45,
          wind: 20,
          gusts: 35,
          windDirection: 200,
          moonrise: now + 3600,
          moonset: now + 40000,
          moonPhase: 0.3,
        })),
      }
      setForecast(forecast)
      setSchedule({ type: "poweroff", when: Date.now() + 94 * 60_000 + 20_000 })
      setWeatherUpdatedAt(0)
      panel.toggle(monitor)
      check(weatherRefreshes === 0, "Opening must not initialize weather before the panel is there")
      panel.close(true)
      await wait(250)
      check(weatherRefreshes === 0, "Closing while the panel opens must cancel the pending refresh")
      panel.toggle(monitor)
      await wait(openingMs)
      check(
        weatherRefreshes === 1 && widthAtRefresh === panelCard.get_width(),
        "Stale weather should refresh once after the panel has opened",
      )
      check(panelCard.get_width() <= 440, "Loaded weather or schedule stretched the panel")
      const dndTile = widgets(window).find(
        (widget) =>
          widget instanceof Gtk.Button &&
          widgets(widget).some(
            (child) => child instanceof Gtk.Label && child.label === "Do not disturb",
          ),
      ) as Gtk.Button
      dndTile.emit("clicked")
      check(
        fixture.notifications.dnd.peek() && dndTile.has_css_class("active"),
        "The tile must turn Do not disturb on and show it",
      )
      fixture.notifications.toggleDnd()
      check(!dndTile.has_css_class("active"), "The tile must follow changes made elsewhere")
      const arrive = (id: number, critical: boolean) =>
        fixture.state.receive(
          { ...fixture.notifications.snapshot.peek().history[0], id, critical },
          0,
        )
      const poppedUp = (id: number) =>
        fixture.notifications.snapshot.peek().popups.some((entry) => entry.id === id)
      arrive(20, false)
      arrive(21, true)
      check(
        !poppedUp(20) && poppedUp(21),
        "While the controls list notifications, only critical ones may also pop up",
      )
      fixture.notifications.dismiss(20)
      fixture.notifications.dismiss(21)
      await wait(300)
      const all = widgets(window)
      const summary = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("weather-summary"),
      ) as Gtk.Button
      const weatherPage = all.find((widget) => widget.has_css_class("weather-page"))!
      const sidePanelKeys = () => {
        const controllers = window.observe_controllers()
        for (let index = 0; index < controllers.get_n_items(); index++) {
          const controller = controllers.get_item(index)
          if (controller instanceof Gtk.EventControllerKey && controller.name === "panel-keys")
            return controller
        }
        throw new Error("Side panel must have an Escape key controller")
      }
      const controls = all.find((widget) => widget.has_css_class("control-page"))!
      const back = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("weather-back"),
      ) as Gtk.Button
      const controlsHeight = panelCard.get_height()
      summary.emit("clicked")
      await wait(500)
      check(
        weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather should replace the entire control page",
      )
      const screen = monitor.get_geometry()
      const panelWidth = Math.min(400, screen.width - gap * 2)
      check(
        panelCard.get_width() === panelWidth && panelCard.get_height() === screen.height - gap * 2,
        `The weather page should use the full height: ${panelCard.get_width()}x${panelCard.get_height()}`,
      )
      if (popupWindow.gdkmonitor === monitor)
        check(
          popupGap() === panelWidth + gap + 12,
          "A popup must move beside the panel when the weather page takes the full height",
        )
      arrive(22, false)
      check(poppedUp(22), "Notifications must pop up while the weather page hides their list")
      fixture.notifications.dismiss(22)
      const card = (name: string) => all.find((widget) => widget.has_css_class(name))!
      const hourlyCard = card("hourly-trend-card"),
        dailyCard = card("daily-trend-card")
      const plot = widgets(hourlyCard).find((widget) => widget.has_css_class("trend-chart"))!
      const chartKeys = (chart: Gtk.Widget) => {
        const controllers = chart.observe_controllers()
        for (let index = 0; index < controllers.get_n_items(); index++) {
          const controller = controllers.get_item(index)
          if (controller instanceof Gtk.EventControllerKey) return controller
        }
      }
      // The weather header names the open page: the city, a day, or an hour.
      const title = () =>
        (
          widgets(weatherPage).find(
            (widget) =>
              widget instanceof Gtk.Label &&
              widget.has_css_class("panel-title") &&
              widget.get_mapped(),
          ) as Gtk.Label
        ).label
      const headerButton = (tooltip: string) =>
        widgets(weatherPage).find(
          (widget) => widget instanceof Gtk.Button && widget.tooltip_text === tooltip,
        ) as Gtk.Button
      const press = async (keys: Gtk.EventControllerKey, ...names: number[]) => {
        for (const key of names) keys.emit("key-pressed", key, 0, 0)
        await wait(300)
      }
      const chartIn = (root: Gtk.Widget) =>
        widgets(root).find((widget) => widget.has_css_class("trend-chart"))!
      const dailyKeys = chartKeys(chartIn(dailyCard))
      check(dailyKeys, "Daily forecasts should support keyboard inspection")
      const dayName = (index: number) =>
        new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Tokyo", weekday: "long" }).format(
          (now + index * 86400) * 1000,
        )
      await press(dailyKeys!, Gdk.KEY_End, Gdk.KEY_Return)
      check(title().includes(dayName(6)), "Enter should open the seventh forecast day")
      check(
        panelCard.get_width() === panelWidth,
        `The day page widened the panel to ${panelCard.get_width()}`,
      )
      headerButton("Previous day").emit("clicked")
      await wait(300)
      check(title().includes(dayName(5)), "Previous day should step back one day")
      back.emit("clicked")
      await wait(300)
      check(title() === "Test city", "Back from a day should return to the forecast")
      // An hour opened from a day returns to that day.
      await press(dailyKeys!, Gdk.KEY_Home, Gdk.KEY_Return)
      const dayHoursCard = widgets(weatherPage).find(
        (widget) => widget.has_css_class("day-hours-trend-card") && widget.get_mapped(),
      )!
      await press(chartKeys(chartIn(dayHoursCard))!, Gdk.KEY_Home, Gdk.KEY_Return)
      const firstHour = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Tokyo",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(now * 1000)
      check(
        title() === `${dayName(0)} ${firstHour}`,
        `The hour page should be titled with its day and time: ${title()}`,
      )
      back.emit("clicked")
      await wait(300)
      check(title().startsWith(dayName(0)), "Back from an hour should return to its day")
      back.emit("clicked")
      await wait(300)
      check(title() === "Test city", "Back from a day should return to the forecast")
      const precipitationChoice = widgets(hourlyCard).find(
        (widget) =>
          widget instanceof Gtk.ToggleButton &&
          (widget.get_child() as Gtk.Label | null)?.label === "Precipitation",
      ) as Gtk.ToggleButton
      // Every measurement, including those in the "More" menus, fits the panel.
      for (const option of widgets(weatherPage).filter(
        (widget): widget is Gtk.Button =>
          widget instanceof Gtk.Button && widget.has_css_class("trend-metric-option"),
      )) {
        option.emit("clicked")
        await wait(40)
        check(
          panelCard.get_width() === panelWidth,
          `Choosing a forecast measurement widened the panel to ${panelCard.get_width()}`,
        )
      }
      const measurementMenu = widgets(weatherPage).find(
        (widget) => widget.has_css_class("trend-metric-menu") && widget.get_parent()?.get_mapped(),
      ) as Gtk.Popover
      measurementMenu.popup()
      await wait(200)
      check(measurementMenu.get_mapped(), "The menu with more measurements did not open")
      sidePanelKeys().emit("key-pressed", Gdk.KEY_Escape, 0, 0)
      check(
        panel.monitor.peek() !== null,
        "Escape must reach an open menu instead of closing the panel",
      )
      measurementMenu.popdown()
      await wait(200)
      precipitationChoice.emit("clicked")
      await wait(40)
      const frame = widgetFrame(plot, window)
      let tallestRainBar = 0
      for (let x = 0; x < frame.width; x++) {
        let run = 0
        for (let y = 0; y < frame.height; y++) {
          const pixel = y * frame.stride + x * frame.channels
          const blue =
            frame.pixels[pixel + 2] > frame.pixels[pixel] + 40 && frame.pixels[pixel + 3] > 64
          run = blue ? run + 1 : 0
          tallestRainBar = Math.max(tallestRainBar, run)
        }
      }
      check(
        tallestRainBar >= 20,
        "Precipitation should form visible vertical bars, rather than floating dots",
      )
      const chartScroll = plot.get_ancestor(Gtk.ScrolledWindow.$gtype) as Gtk.ScrolledWindow
      const controllers = chartScroll.observe_controllers()
      let pan: Gtk.GestureDrag | undefined
      for (let index = 0; index < controllers.get_n_items(); index++) {
        const controller = controllers.get_item(index)
        // GTK's own drag gesture on scrolled windows only handles touchscreens.
        if (controller instanceof Gtk.GestureDrag && !controller.touch_only) pan = controller
      }
      check(pan, "Hourly forecasts should pan by dragging")
      pan!.emit("drag-begin", 200, 60)
      pan!.emit("drag-update", -2, 1)
      check(chartScroll.hadjustment.value === 0, "A click's jitter must not pan the chart")
      pan!.emit("drag-update", -120, 3)
      check(
        chartScroll.hadjustment.value === 120,
        "Dragging left should reveal later hours, following the pointer",
      )
      pan!.emit("drag-end", -120, 3)
      chartScroll.hadjustment.value = 0
      const plotKeys = chartKeys(plot)
      check(plotKeys, "Hourly forecasts should support keyboard inspection")
      const hourLabel = (index: number) =>
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Tokyo",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format((now + index * 3600) * 1000)
      await press(plotKeys!, Gdk.KEY_Home, Gdk.KEY_Right, Gdk.KEY_Return)
      check(
        title().endsWith(hourLabel(1)),
        "Right arrow and Enter should open the next hour, in the city's time zone",
      )
      headerButton("Next hour").emit("clicked")
      await wait(300)
      check(title().endsWith(hourLabel(2)), "Next hour should step forward one hour")
      back.emit("clicked")
      await wait(300)
      await press(plotKeys!, Gdk.KEY_End, Gdk.KEY_Return)
      check(title().endsWith(hourLabel(23)), "End should reach the last forecast hour")
      back.emit("clicked")
      await wait(300)
      check(title() === "Test city", "Back from an hour should return to the forecast")
      const weatherScroll = all.find(
        (widget) => widget instanceof Gtk.ScrolledWindow && widget.has_css_class("weather-scroll"),
      ) as Gtk.ScrolledWindow
      weatherScroll.vadjustment.value =
        weatherScroll.vadjustment.upper - weatherScroll.vadjustment.page_size
      await wait(100)
      check(
        all.some((widget) => widget.has_css_class("sky-path") && widget.get_mapped()),
        "The weather page should include the sun and moon paths",
      )
      weatherScroll.vadjustment.value = 0
      await wait(40)
      const scene = all.find((widget) => widget.has_css_class("weather-scene"))!
      const sceneFrame = widgetFrame(scene, window)
      const topAlpha =
        sceneFrame.pixels[
          20 * sceneFrame.stride + Math.floor(sceneFrame.width / 2) * sceneFrame.channels + 3
        ]
      check(
        topAlpha > 0 && topAlpha < 250,
        `The weather sky wash should stay translucent over the frosted panel: alpha=${topAlpha}`,
      )
      if (sceneFrame.height > 460) {
        const bottomAlpha =
          sceneFrame.pixels[
            (sceneFrame.height - 20) * sceneFrame.stride +
              Math.floor(sceneFrame.width / 2) * sceneFrame.channels +
              3
          ]
        check(
          bottomAlpha === 0,
          `The weather scene must fade to transparent below the hero to preserve blur: alpha=${bottomAlpha}`,
        )
      }
      const paintable = new Gtk.WidgetPaintable({ widget: scene })
      let animationFrames = 0
      const framesChanged = paintable.connect("invalidate-contents", () => animationFrames++)
      const settings = Gtk.Settings.get_default()!
      const motion =
        settings.gtk_enable_animations &&
        (!("gtk_interface_reduced_motion" in settings) ||
          settings.gtk_interface_reduced_motion !== Gtk.ReducedMotion.REDUCE)
      if (motion) {
        await wait(180)
        check(animationFrames > 0, "The weather scene should animate while the page is open")
        settings.gtk_enable_animations = false
        await wait(100)
        const pausedFrames = animationFrames
        await wait(180)
        check(
          animationFrames === pausedFrames,
          "Disabling animations should stop weather animation updates",
        )
        settings.gtk_enable_animations = true
        // The page's animations move pictures of the clouds, and the scene takes over at the end.
        setForecast({ ...forecast, current: { ...forecast.current, code: 3, cloudCover: 100 } })
        await wait(500)
        const clouds = scene as ReturnType<typeof WeatherScene>
        clouds.holdClouds()
        clouds.queue_draw()
        await wait(1500)
        const held = widgetFrame(scene, window)
        clouds.releaseClouds()
        clouds.queue_draw()
        await wait(50)
        const released = widgetFrame(scene, window)
        const jump = difference(held, released)
        const twoPixels = difference(released, released, 2)
        check(
          jump < twoPixels,
          `The clouds must go on from where they were held: ${jump}/${twoPixels}`,
        )
        setForecast(forecast)
        await wait(300)
      }
      back.emit("clicked")
      await wait(500)
      check(
        controls.get_mapped() && !weatherPage.get_mapped(),
        "Back should restore the whole control page",
      )
      await wait(200)
      check(
        panelCard.get_height() === controlsHeight,
        `The panel must shrink back to its controls: ${panelCard.get_height()}/${controlsHeight}`,
      )
      check(
        window.get_focus() === summary,
        "Back should return keyboard focus to the weather summary",
      )
      summary.emit("clicked")
      await wait(150)
      check(
        controls.get_mapped() &&
          weatherPage.get_mapped() &&
          panelCard.get_height() > controlsHeight,
        "The panel should grow from the controls into the weather page",
      )
      back.emit("clicked")
      await wait(500)
      check(
        controls.get_mapped() &&
          !weatherPage.get_mapped() &&
          controls.can_target &&
          panelCard.get_height() === controlsHeight,
        "Going back before the weather page has opened should leave the controls as they were",
      )
      const hiddenFrames = animationFrames
      await wait(100)
      check(
        animationFrames === hiddenFrames,
        "The hidden weather page should stop updating its scene",
      )
      paintable.disconnect(framesChanged)
      summary.emit("clicked")
      await wait(300)
      const chooseLocation = widgets(window).find(
        (widget) =>
          widget instanceof Gtk.Button && widget.tooltip_text === "Change weather location",
      ) as Gtk.Button
      chooseLocation.emit("clicked")
      await wait(200)
      const search = widgets(window).find(
        (widget) => widget instanceof Gtk.SearchEntry,
      ) as Gtk.SearchEntry
      check(search.get_mapped(), "Location search should be available in the weather page")
      search.text = "Another city"
      search.emit("search-changed")
      setWeatherResults([
        {
          id: 2,
          name: "Another city with a long location name",
          detail: "A long region, country and administrative description",
          latitude: 1,
          longitude: 1,
        },
      ])
      await wait(40)
      const locationResult = widgets(window).find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("location-result"),
      ) as Gtk.Button
      locationResult.emit("clicked")
      await wait(200)
      check(selectedCity?.id === 2, "Choosing a weather location should reach the weather service")
      check(
        !plot.get_mapped() && weatherPage.get_mapped(),
        "Changing cities should hide the previous forecast while keeping weather open",
      )
      check(panelCard.get_width() <= 440, "A long city name should not widen the panel")
      setLocation({ id: 1, name: "Test city", detail: "Test region", latitude: 0, longitude: 0 })
      setForecast({
        ...forecast,
        current: {
          ...forecast.current,
          code: null,
          temperature: null,
          wind: null,
          windDirection: null,
          humidity: null,
          dewPoint: null,
          pressure: null,
          visibility: null,
          uv: null,
        },
        hours: forecast.hours.map((hour) => ({
          ...hour,
          temperature: null,
          precipitation: null,
          chance: null,
          wind: null,
          gusts: null,
          pressure: null,
        })),
        days: forecast.days.map((day) => ({
          ...day,
          low: null,
          high: null,
          sunrise: null,
          sunset: null,
          daylight: null,
          moonrise: null,
          moonset: null,
          moonPhase: null,
        })),
      })
      await wait(80)
      check(
        widgetFrame(plot, window).height > 0 && panelCard.get_width() === panelWidth,
        "Missing measurements should leave a usable weather page without overflowing",
      )
      setForecast(forecast)
      panel.close()
      await wait(closingMs)
      panel.toggle(monitor)
      await wait(openingMs)
      check(
        controls.get_mapped() && !weatherPage.get_mapped(),
        "A normal panel opening should always start at Control center",
      )
      const outputList = all.find((widget) => widget.has_css_class("output-list"))!
      const outputSelector = all.find((widget) =>
        widget.has_css_class("output-selector"),
      ) as Gtk.Button
      const speakers = Wp.get_default()!.audio.speakers ?? []
      check(
        outputSelector.visible === speakers.length > 1,
        "The output name must open a list only when there is another output to choose",
      )
      if (outputSelector.visible) {
        const fromBottom = (widget: Gtk.Widget) => {
          const [, bounds] = widget.compute_bounds(window)
          return window.get_height() - bounds.get_y()
        }
        const place = fromBottom(outputSelector)
        const opening = await heightsDuring(() => outputSelector.emit("clicked"))
        const choices = widgets(outputList).filter((widget) => widget instanceof Gtk.Button)
        check(
          outputList.get_mapped() && choices.length === speakers.length - 1,
          "The list must offer every output except the current one, which is the heading",
        )
        check(
          fromBottom(outputSelector) === place,
          "Opening the output list must not move the name away from the pointer",
        )
        const closing = await heightsDuring(() =>
          sidePanelKeys().emit("key-pressed", Gdk.KEY_Escape, 0, 0),
        )
        check(
          opening.length > 4 && closing.length > 4,
          `The output list must move the rows above it smoothly: ${opening} and ${closing}`,
        )
        check(
          panel.monitor.peek() !== null && !outputList.get_mapped(),
          "Escape must close the output list before the panel",
        )
        outputSelector.emit("clicked")
        await wait(300)
        panel.toggle(monitor)
        await wait(closingMs)
        panel.toggle(monitor)
        await wait(openingMs)
        check(!outputList.get_mapped(), "The output list must close with the panel")
      }
      // The countdown to a schedule set elsewhere, 94 minutes and 20 seconds away.
      const tile = (name: string) =>
        all.find(
          (widget) =>
            widget.has_css_class("tile") &&
            widgets(widget).some((child) => child instanceof Gtk.Label && child.label === name),
        ) as Gtk.Button
      const timerTile = tile("Shutdown timer")
      check(
        timerTile.get_mapped() &&
          timerTile.has_css_class("active") &&
          timerTile.tooltip_text?.startsWith("In 1 h 35 min"),
        `The schedule should show the time left: ${timerTile.tooltip_text}`,
      )
      const editor = all.find((widget) => widget.has_css_class("shutdown-editor"))!
      const editorEntry = (name: string) =>
        widgets(editor).find((widget) => widget.has_css_class(name)) as Gtk.Entry
      const editorButton = (label: string) =>
        widgets(editor).find(
          (widget) => widget instanceof Gtk.Button && widget.label === label,
        ) as Gtk.Button
      const time = editorEntry("shutdown-time")
      const duration = editorEntry("shutdown-duration")
      const date = editorEntry("shutdown-date")
      const confirm = widgets(editor).find((widget) =>
        widget.has_css_class("shutdown-confirm"),
      ) as Gtk.Button
      const clock = (when: number) =>
        GLib.DateTime.new_from_unix_local(Math.floor(when / 1000)).format("%H:%M")!
      const localDay = (days: number) => GLib.DateTime.new_now_local().add_days(days)!.format("%F")!
      const selected = () =>
        widgets(editor)
          .filter((widget) => widget.has_css_class("selected"))
          .map(
            (widget) => (widget as Gtk.Button | (Gtk.Entry & { label?: string })).label ?? "date",
          )
          .join()
      async function openEditor() {
        timerTile.emit("clicked")
        await wait(300)
      }

      const editorHeights = await heightsDuring(() => timerTile.emit("clicked"))
      check(
        editorHeights.length > 4,
        `Opening the shutdown editor must move the rows above it smoothly: ${editorHeights}`,
      )
      check(
        editor.get_mapped() && panelCard.get_height() <= screen.height - gap * 2,
        "The shutdown editor overflowed the monitor",
      )
      check(panelCard.get_width() === panelWidth, "The shutdown editor stretched the panel")
      check(
        duration.text === "1 h 35 min" && confirm.label === "Update" && !confirm.sensitive,
        "An existing schedule should open unchanged, with nothing to update yet",
      )
      check(
        Boolean(time.get_state_flags() & Gtk.StateFlags.FOCUS_WITHIN),
        "The editor should open ready for typing a time",
      )
      editorButton("+5").emit("clicked")
      check(duration.text === "1 h 40 min" && confirm.sensitive, "A change should enable Update")
      editorButton("−5").emit("clicked")
      check(!confirm.sensitive, "Undoing the change should disable Update again")

      // Each value follows the other while one of them is typed.
      duration.grab_focus()
      duration.text = "88"
      const expected = [Date.now(), Date.now() + 1000].map((value) => clock(value + 88 * 60_000))
      check(
        duration.text === "88" && expected.includes(time.text),
        "Typing a duration should update the clock time and leave the typed text alone",
      )
      duration.emit("activate")
      check(
        duration.text === "1 h 28 min" && window.get_focus() === confirm,
        "Enter should tidy up the duration and move on to the confirm button",
      )
      const beforeUpdate = Date.now()
      confirm.emit("clicked")
      await wait(300)
      check(
        scheduleRequests.length === 1 &&
          scheduleRequests[0] >= beforeUpdate + 88 * 60_000 &&
          scheduleRequests[0] <= Date.now() + 88 * 60_000 &&
          !editor.get_mapped(),
        "Confirming should schedule the typed duration once and close the editor",
      )

      setSchedule(null)
      await openEditor()
      check(
        duration.text === "1 hour" && selected().startsWith("1 hour"),
        "A new timer should start one hour ahead",
      )
      await checkReadoutCursor(time, "12:34", confirm, window)
      editorButton("30 min").emit("clicked")
      check(
        duration.text === "30 min" &&
          selected().startsWith("30 min") &&
          expectedLabel(30).includes(confirm.label!),
        `A preset should set both values and name the result: ${confirm.label}`,
      )
      function expectedLabel(minutes: number) {
        return [Date.now(), Date.now() - 1000].map((value) => {
          const when = value + minutes * 60_000
          const day = GLib.DateTime.new_from_unix_local(Math.floor(when / 1000)).format("%F")
          return `Shut down ${day === localDay(0) ? "today" : "tomorrow"} at ${clock(when)}`
        })
      }
      editorButton("Tomorrow").emit("clicked")
      check(
        selected() === "Tomorrow" && confirm.label!.startsWith("Shut down tomorrow at"),
        "Choosing a day should keep the time and stop following the duration",
      )

      // A time typed without a chosen day means its next occurrence.
      editorButton("15 min").emit("clicked")
      time.grab_focus()
      const minuteAgo = clock(Date.now() - 60_000)
      time.text = minuteAgo
      const nextDay = minuteAgo === "23:59" ? "Today" : "Tomorrow"
      check(
        selected() === nextDay && confirm.sensitive,
        `A time that has passed today should visibly select tomorrow: ${selected()}`,
      )
      editorButton("Today").emit("clicked")
      const error = widgets(editor).find((widget) =>
        widget.has_css_class("shutdown-error"),
      ) as Gtk.Label
      check(
        nextDay === "Today" || (!confirm.sensitive && error.visible),
        "Choosing a day on which the time has passed must block confirming",
      )

      time.grab_focus()
      time.text = "25:00"
      check(!confirm.sensitive && time.text === "25:00", "An impossible time must block confirming")
      time.emit("activate")
      check(
        error.visible && error.label.includes("23:30") && window.get_focus() !== confirm,
        "Enter on an impossible time should explain the format and stay in the field",
      )
      editorButton("1 hour").emit("clicked")
      check(!error.visible && confirm.sensitive, "Another choice should replace the invalid text")

      date.grab_focus()
      date.text = "2099-12-31"
      date.emit("activate")
      check(
        selected() === "date" && confirm.label!.includes("31 Dec 2099"),
        `A typed date should be selected and named: ${confirm.label}`,
      )
      editorButton("Tomorrow").emit("clicked")
      check(date.text === "" && selected() === "Tomorrow", "Leaving the date should empty it")
      check(scheduleRequests.length === 1, "Editing must not schedule anything by itself")

      sidePanelKeys().emit("key-pressed", Gdk.KEY_Escape, 0, 0)
      await wait(300)
      check(
        !editor.get_mapped() && window.visible,
        "Escape should close the editor before it closes the panel",
      )
      const powerBar = all.find((widget) => widget.has_css_class("power-bar"))!
      const powerButton = (label: string) =>
        widgets(powerBar).find(
          (widget) =>
            widget instanceof Gtk.Button &&
            widget.get_mapped() &&
            widgets(widget).some((child) => child instanceof Gtk.Label && child.label === label),
        ) as Gtk.Button
      const barHeight = powerBar.get_height()
      powerButton("Restart").emit("clicked")
      powerButton("Restart").emit("clicked")
      await wait(200)
      check(
        powerActions.length === 0 && window.get_focus() === powerButton("Cancel"),
        "A double click must not confirm its own question, and Cancel should have the focus",
      )
      check(powerBar.get_height() === barHeight, "The question must not move the rest of the panel")
      sidePanelKeys().emit("key-pressed", Gdk.KEY_Escape, 0, 0)
      await wait(200)
      check(
        window.visible && powerButton("Shut down").get_mapped() && !powerButton("Cancel"),
        "Escape should cancel the question before it closes the panel",
      )
      powerButton("Shut down").emit("clicked")
      await wait(600)
      powerButton("Shut down").emit("clicked")
      await wait(20)
      check(powerActions.join() === "poweroff", "Confirming should run the action that was asked")

      const section = all.find((widget) => widget.has_css_class("notification-section"))!
      const total = widgets(section).find((widget) =>
        widget.has_css_class("notification-total"),
      ) as Gtk.Label
      const clearAll = widgets(section).find(
        (widget) => widget instanceof Gtk.Button && widget.label === "Clear all",
      ) as Gtk.Button
      const retained = fixture.notifications.snapshot.peek().history[0]
      clearAll.emit("clicked")
      await wait(300)
      check(
        fixture.notifications.snapshot.peek().history.length === 0 && !section.get_mapped(),
        "Clearing every notification must hide their section",
      )
      const emptyHeight = panelCard.get_height()
      const receive = (id: number, app: string) =>
        fixture.state.receive({ ...retained, id, app, critical: false }, 0)
      const changes: [string, () => void][] = [
        ["The first notification", () => receive(31, "First app")],
        ["Another app's notification", () => receive(32, "Second app")],
        ["Another message", () => receive(33, "Second app")],
        ["Dismissing a message", () => fixture.notifications.dismiss(33)],
        ["Dismissing an app", () => fixture.notifications.dismiss(32)],
        ["Clearing the list", () => fixture.notifications.clear()],
      ]
      for (const [name, change] of changes) {
        const heights = await heightsDuring(change)
        check(heights.length > 4, `${name} must move the rows above it smoothly: ${heights}`)
      }
      check(
        panelCard.get_height() === emptyHeight,
        `Cleared notifications must not leave space behind: ${panelCard.get_height()}/${emptyHeight}`,
      )
      receive(12, "First app")
      await wait(300)
      check(
        section.get_mapped() && total.label === "1",
        "A new notification must bring the section back",
      )
      const wallpaper = tile("Wallpapers")
      const miredCard = all.find((widget) => widget.has_css_class("mired-card")) as Gtk.Box
      const audioCard = all.find((widget) => widget.has_css_class("audio-card")) as Gtk.Box
      const miredToggle = widgets(miredCard).find((widget) =>
        widget.has_css_class("mired-toggle"),
      ) as Gtk.Button
      const miredEntry = widgets(miredCard).find((widget) =>
        widget.has_css_class("mired-value"),
      ) as Gtk.Entry
      const miredScale = widgets(miredCard).find(
        (widget): widget is Gtk.Scale =>
          widget instanceof Gtk.Scale && widget.has_css_class("mired-slider"),
      )!
      const miredStatus = widgets(miredCard).find((widget) =>
        widget.has_css_class("mired-status"),
      ) as Gtk.Label
      const [, audioBounds] = audioCard.compute_bounds(window)
      const [, miredBounds] = miredCard.compute_bounds(window)
      check(
        miredBounds.get_y() - audioBounds.get_y() - audioBounds.get_height() === 16,
        "The colour temperature must sit directly below the sound controls",
      )
      check(
        !miredToggle.sensitive &&
          !miredEntry.sensitive &&
          !miredScale.sensitive &&
          miredStatus.visible &&
          miredStatus.label === "mired isn't running",
        "Mired card must stay visible and disabled when mired is unavailable",
      )
      setMiredState({ owner: ":1.5", available: true, temperature: 4800, identity: false })
      await wait(30)
      check(
        miredToggle.sensitive &&
          miredEntry.sensitive &&
          miredScale.sensitive &&
          miredEntry.text === "4800" &&
          !miredStatus.visible &&
          (miredToggle.get_child() as Gtk.Image).icon_name === "night-light-symbolic",
        "Mired controls must enable and adopt daemon state when mired connects",
      )
      const miredHeight = miredCard.get_height()
      miredToggle.emit("clicked")
      await wait(100)
      check(
        miredCalls.at(-1)?.kind === "applyIdentity" &&
          miredCalls.at(-1)?.value === true &&
          miredCalls.at(-1)?.durationMs === -1 &&
          miredCard.has_css_class("mired-off") &&
          (miredToggle.get_child() as Gtk.Image).icon_name === "night-light-disabled-symbolic" &&
          miredCard.get_height() === miredHeight,
        "Turning the filter off must call ApplyIdentity, show it on the button and keep the height",
      )
      // Keyboard step turns the filter back on with default transition.
      miredScale.emit("change-value", Gtk.ScrollType.STEP_UP, 0)
      await wait(20)
      check(
        miredCalls.at(-1)?.kind === "applyTemperature" &&
          miredCalls.at(-1)?.value === 4900 &&
          miredCalls.at(-1)?.durationMs === -1 &&
          miredEntry.text === "4900" &&
          !miredCard.has_css_class("mired-off"),
        "Keyboard slider steps must call ApplyTemperature with default transition",
      )
      // Pointer tracking must use EventControllerLegacy so Gtk.Range's drag gesture cannot cancel it.
      let miredPointer: Gtk.EventControllerLegacy | undefined
      let competingDrag = false
      const scaleControllers = miredScale.observe_controllers()
      for (let i = 0; i < scaleControllers.get_n_items(); i++) {
        const controller = scaleControllers.get_item(i)
        if (
          controller instanceof Gtk.EventControllerLegacy &&
          controller.name === "mired-pointer" &&
          controller.propagation_phase === Gtk.PropagationPhase.CAPTURE
        )
          miredPointer = controller
        if (
          controller instanceof Gtk.GestureDrag &&
          controller.propagation_phase === Gtk.PropagationPhase.CAPTURE
        )
          competingDrag = true
      }
      check(
        Boolean(miredPointer) && !competingDrag,
        "Mired slider must observe pointer events via capture EventControllerLegacy, not a competing GestureDrag",
      )
      miredScale.emit("change-value", Gtk.ScrollType.JUMP, temperaturePosition(3500))
      await wait(20)
      check(
        miredEntry.text === "3500" &&
          miredCalls.at(-1)?.kind === "applyTemperature" &&
          miredCalls.at(-1)?.value === 3500 &&
          miredCalls.at(-1)?.durationMs === -1,
        "A discrete slider jump must call ApplyTemperature with default transition",
      )
      setMiredState({ owner: ":1.5", available: true, temperature: 4900, identity: false })
      await wait(20)
      setMiredError("daemon refused change")
      await wait(20)
      check(
        miredStatus.visible && miredStatus.label === "daemon refused change",
        "Mired card must surface daemon errors below the slider",
      )
      setMiredError("")
      // Invalid readout entry shows validation, and Escape cancels without closing the panel.
      const callsBeforeEdit = miredCalls.length
      miredEntry.grab_focus()
      miredEntry.text = "999"
      miredEntry.emit("activate")
      await wait(20)
      check(
        miredCalls.length === callsBeforeEdit &&
          miredCard.has_css_class("mired-invalid") &&
          miredStatus.visible &&
          miredStatus.label.includes("1000 to 25000"),
        "Out-of-range Kelvin entry must show validation without calling mired",
      )
      sidePanelKeys().emit("key-pressed", Gdk.KEY_Escape, 0, 0)
      await wait(30)
      check(
        window.visible &&
          miredEntry.text === "4900" &&
          !miredCard.has_css_class("mired-invalid") &&
          window.get_focus() === miredToggle,
        "Escape during Kelvin edit must cancel the edit and unfocus without closing the panel",
      )
      miredEntry.grab_focus()
      miredEntry.text = "4800"
      miredEntry.emit("activate")
      await wait(20)
      check(
        miredCalls.at(-1)?.kind === "applyTemperature" &&
          miredCalls.at(-1)?.value === 4800 &&
          miredCalls.at(-1)?.durationMs === -1 &&
          miredEntry.text === "4800",
        "Committing a valid Kelvin readout must call ApplyTemperature with default transition",
      )
      wallpaper.emit("clicked")
      await wait(closingMs)
      check(
        launched === monitor && !window.visible,
        "Wallpaper launch did not close the panel and preserve its monitor",
      )
      // A page that has the same size as the last time must also arrive while the panel opens.
      const pages = controls.get_parent()!
      for (const [name, toggle] of [
        ["controls", panel.toggle],
        ["weather page", panel.toggleWeather],
      ] as const) {
        toggle(monitor)
        await wait(openingMs)
        toggle(monitor)
        await wait(closingMs)
        toggle(monitor)
        await wait(350)
        const painted = paintedHeight(widgetFrame(pages, window))
        check(
          painted > pages.get_height() / 4,
          `The ${name} must not stay empty when opened again: ${painted}/${pages.get_height()}`,
        )
        await wait(openingMs)
        toggle(monitor)
        await wait(closingMs)
      }
      panel.toggleWeather(monitor)
      await wait(openingMs)
      check(
        window.visible && weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather shortcut should open the panel directly on the weather page",
      )
      panel.toggleWeather(monitor)
      await wait(closingMs)
      check(!window.visible, "Repeating the weather shortcut on the weather page should close it")
      const { heights } = await openingSizes(() => panel.toggle(monitor))
      check(
        Math.max(...heights) < window.gdkmonitor.get_geometry().height - gap * 2,
        `The controls must not open at the height of the weather page: ${heights}`,
      )
      panel.toggleWeather(monitor)
      await wait(500)
      check(
        window.visible && weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather shortcut should switch to weather when controls are already open",
      )
      dismissPanel()
      await wait(closingMs)
      check(!window.visible, "Opening another overlay did not dismiss the panel")
      check(weatherRefreshes === 1, "Reopening with fresh weather should reuse the cached forecast")
      print("Side panel smoke test passed")
      dispose()
      app.quit(0)
    } catch (cause) {
      console.error(cause)
      dispose()
      app.quit(1)
    }
  },
})
