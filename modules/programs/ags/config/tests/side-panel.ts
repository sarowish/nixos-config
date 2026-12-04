// direnv exec . ags run tests/side-panel.ts --gtk 4
// Temporary surfaces and fake power/weather; never schedules or executes a power action.
import app from "ags/gtk4/app"
import { createRoot, createState } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import Wp from "gi://AstalWp?version=0.1"
import GLib from "gi://GLib?version=2.0"
import { timeout } from "ags/time"
import { createSidePanel } from "../side-panel/SidePanel"
import { createVolumeOsd } from "../services/volume-osd"
import type { createPower } from "../services/power"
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
      let weatherRefreshes = 0
      let refreshedWhileSliding = false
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
          act: async () => {
            throw new Error("Power actions must not run in a smoke test")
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
            const window = app.get_window("panel") as Astal.Window
            refreshedWhileSliding ||= window.margin_right !== 0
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
      const popupWindow = app.get_window("notification-popups") as Astal.Window
      // Cursor snapshots need the output that actually receives keyboard focus.
      let activeMonitor: Gdk.Monitor | undefined
      for (const monitor of app.get_monitors()) {
        panel.toggle(monitor)
        await wait(350)
        check(
          window.visible && panel.monitor.peek() === monitor,
          "Panel did not open on the requested monitor",
        )
        check(
          window.get_height() === monitor.get_geometry().height,
          "Panel does not span the full monitor height",
        )
        check(
          window.get_width() <= 440,
          `Panel overflowed its intended width: ${window.get_width()}`,
        )
        check(window.margin_right === 0, "Panel did not finish sliding in")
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
        check(mappedCards() === 10, "App groups must initially expose their retained notifications")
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
          "Long titles must leave a separate, non-overlapping timestamp column",
        )
        check(
          timeBounds.get_x() + timeBounds.get_width() <= firstCard.get_width(),
          "Timestamps must remain inside their card",
        )
        const preview = widgets(window).find((widget) =>
          widget.has_css_class("notification-preview"),
        ) as Gtk.ScrolledWindow
        check(
          preview.vadjustment.upper > preview.vadjustment.page_size,
          "Long app groups must scroll within the available height",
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
          "The notification total must appear beside the title within the clickable header",
        )
        const powerSection = widgets(window).find((widget) =>
          widget.has_css_class("power-section"),
        )!
        const [, sectionBounds] = section.compute_bounds(window)
        const [, powerBounds] = powerSection.compute_bounds(window)
        const gap = powerBounds.get_y() - sectionBounds.get_y() - sectionBounds.get_height()
        check(
          gap >= 0 && gap <= 24,
          `History must extend to the power footer without overlapping it: gap=${gap}, preview=${preview.get_height()}, monitor=${monitor.get_geometry().height}`,
        )
        const groupToggle = widgets(historyGroup).find(
          (widget) =>
            widget instanceof Gtk.Button && widget.has_css_class("notification-group-toggle"),
        ) as Gtk.Button
        const groupExpand = widgets(historyGroup).find(
          (widget) =>
            widget instanceof Gtk.Button && widget.has_css_class("notification-group-expand"),
        ) as Gtk.Button
        check(
          groupExpand.get_mapped() &&
            (groupExpand.get_child() as Gtk.Image).icon_name === "pan-up-symbolic",
          "Expanded groups must offer an upward collapse chevron",
        )
        groupToggle.emit("clicked")
        await wait(30)
        check(mappedCards() === 1, "App groups must still support manual collapse")
        check(
          groupExpand.get_mapped() &&
            groupExpand.get_height() <= 16 &&
            (groupExpand.get_child() as Gtk.Image).icon_name === "pan-down-symbolic",
          "Collapsed groups must expose a compact expansion control",
        )
        const [, iconBounds] = groupExpand.get_child()!.compute_bounds(historyGroup)
        const [, cardBounds] = firstCard.compute_bounds(historyGroup)
        check(
          Math.abs(
            iconBounds.get_x() +
              iconBounds.get_width() / 2 -
              cardBounds.get_x() -
              cardBounds.get_width() / 2,
          ) <= 1,
          "The group expansion chevron must be centered beneath the notification",
        )
        groupExpand.emit("clicked")
        await wait(30)
        check(
          mappedCards() === 10 &&
            groupExpand.get_mapped() &&
            (groupExpand.get_child() as Gtk.Image).icon_name === "pan-up-symbolic",
          "The bottom chevron must reopen the group and switch to collapse",
        )
        groupExpand.emit("clicked")
        await wait(30)
        check(mappedCards() === 1, "The upward chevron must collapse the group")
        groupExpand.emit("clicked")
        await wait(30)
        const singleGroup = widgets(window).find(
          (widget) =>
            widget.has_css_class("notification-group") &&
            widgets(widget).some(
              (child) => child instanceof Gtk.Label && child.label === "Panel smoke test",
            ),
        )!
        const singleToggle = widgets(singleGroup).find(
          (widget) =>
            widget instanceof Gtk.Button && widget.has_css_class("notification-group-toggle"),
        ) as Gtk.Button
        singleToggle.emit("clicked")
        await wait(30)
        check(
          !widgets(singleGroup).some(
            (widget) => widget.has_css_class("notification-group-expand") && widget.get_mapped(),
          ),
          "A single notification must never suggest hidden entries",
        )
        singleToggle.emit("clicked")
        if (popupWindow.gdkmonitor === monitor) {
          const popupRect = notificationPopups.bounds.peek()
          check(
            popupWindow.margin_right === window.get_width() &&
              popupRect !== null &&
              monitor.get_geometry().width - (popupRect.x + popupRect.width) ===
                window.get_width() + 12,
            "An existing popup must move beside the panel",
          )
        }
        if (window.is_active) activeMonitor = monitor
        panel.toggle(monitor)
        await wait(300)
        check(!window.visible, "Toggle did not close the panel")
        const closedPopupRect = notificationPopups.bounds.peek()
        check(
          popupWindow.margin_right === 0 &&
            closedPopupRect !== null &&
            popupWindow.gdkmonitor.get_geometry().width -
              (closedPopupRect.x + closedPopupRect.width) ===
              12,
          "Closing the panel must return existing popups to the screen edge",
        )
      }
      const monitor = activeMonitor ?? app.get_monitors()[0]
      check(monitor, "No Wayland monitor is available")
      panel.toggle(monitor)
      await wait(300)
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
      check(window.get_width() <= 440, "The empty weather view should fit the panel")
      panel.close()
      await wait(250)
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
      check(weatherRefreshes === 0, "Opening must not initialize weather during the slide")
      panel.close(true)
      await wait(250)
      check(weatherRefreshes === 0, "Closing during the slide must cancel the pending refresh")
      panel.toggle(monitor)
      await wait(350)
      check(
        weatherRefreshes === 1 && !refreshedWhileSliding,
        "Stale weather should refresh once after the panel finishes sliding in",
      )
      check(window.get_width() <= 440, "Loaded weather or schedule stretched the panel")
      const notificationSection = widgets(window).find((widget) =>
        widget.has_css_class("notification-section"),
      )!
      const dndSwitches = widgets(window).filter(
        (widget): widget is Gtk.Switch =>
          widget instanceof Gtk.Switch && widget.has_css_class("notification-dnd-switch"),
      )
      check(dndSwitches.length === 2, "Each notification view must offer a native DND switch")
      dndSwitches[0].active = true
      check(
        fixture.notifications.dnd.peek() && dndSwitches.every((toggle) => toggle.active),
        "Changing the DND switch must update the service and the other view",
      )
      fixture.notifications.toggleDnd()
      check(
        !fixture.notifications.dnd.peek() && dndSwitches.every((toggle) => !toggle.active),
        "External DND changes must update both switches without toggling the service again",
      )
      const expandNotifications = widgets(notificationSection).find(
        (widget) => widget instanceof Gtk.Button && widget.tooltip_text === "Open notifications",
      ) as Gtk.Button
      expandNotifications.emit("clicked")
      await wait(300)
      const notificationPage = widgets(window).find((widget) =>
        widget.has_css_class("notification-page"),
      )!
      check(notificationPage.get_mapped(), "Expanding notifications should open the dedicated page")
      check(
        !widgets(window).some(
          (widget) => widget.has_css_class("power-section") && widget.get_mapped(),
        ),
        "The notification page must replace the power controls too",
      )
      const [pagePlaced, pageBounds] = notificationPage.compute_bounds(window)
      check(
        pagePlaced && pageBounds.get_y() + pageBounds.get_height() >= window.get_height() - 1,
        "The notification page must extend to the bottom of the side panel",
      )
      const backToControls = widgets(notificationPage).find(
        (widget) => widget instanceof Gtk.Button && widget.tooltip_text === "Back to controls",
      ) as Gtk.Button
      backToControls.emit("clicked")
      await wait(300)
      check(
        notificationSection.get_mapped() &&
          widgets(window).some(
            (widget) => widget.has_css_class("power-section") && widget.get_mapped(),
          ),
        "Returning to controls must restore notifications and power controls",
      )
      expandNotifications.emit("clicked")
      await wait(300)
      panel.close(true)
      panel.toggle(monitor)
      await wait(300)
      check(!notificationPage.get_mapped(), "Reopening the panel must return to combined controls")
      check(
        notificationSection.get_mapped(),
        "The combined view must restore the notification section",
      )
      check(
        widgets(window).some(
          (widget) => widget.has_css_class("power-section") && widget.get_mapped(),
        ),
        "Reopening the combined view must restore the power controls",
      )
      const all = widgets(window)
      const summary = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("weather-summary"),
      ) as Gtk.Button
      const weatherPage = all.find((widget) => widget.has_css_class("weather-page"))!
      const controls = all.find((widget) => widget.has_css_class("control-page"))!
      const back = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("weather-back"),
      ) as Gtk.Button
      summary.emit("clicked")
      await wait(350)
      check(
        weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather should replace the entire control page",
      )
      const panelWidth = Math.min(400, monitor.get_geometry().width)
      check(
        window.get_width() === panelWidth && window.get_height() === monitor.get_geometry().height,
        `The weather page should retain the panel dimensions: ${window.get_width()}`,
      )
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
        window.get_width() === panelWidth,
        `The day page widened the panel to ${window.get_width()}`,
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
          window.get_width() === panelWidth,
          `Choosing a forecast measurement widened the panel to ${window.get_width()}`,
        )
      }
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
      }
      back.emit("clicked")
      await wait(300)
      check(
        controls.get_mapped() && !weatherPage.get_mapped(),
        "Back should restore the whole control page",
      )
      check(
        window.get_focus() === summary,
        "Back should return keyboard focus to the weather summary",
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
      check(window.get_width() <= 440, "A long city name should not widen the panel")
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
        widgetFrame(plot, window).height > 0 && window.get_width() === panelWidth,
        "Missing measurements should leave a usable weather page without overflowing",
      )
      setForecast(forecast)
      panel.close()
      await wait(250)
      panel.toggle(monitor)
      await wait(300)
      check(
        controls.get_mapped() && !weatherPage.get_mapped(),
        "A normal panel opening should always start at Control center",
      )
      const outputs = all.find((widget) => widget.has_css_class("audio-outputs"))!
      const outputSelector = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("output-selector"),
      ) as Gtk.Button
      check(!outputs.get_mapped(), "Audio output choices should start collapsed")
      if (outputSelector.sensitive) {
        outputSelector.emit("clicked")
        await wait(200)
        check(outputs.get_mapped(), "Audio output selector did not reveal its choices")
        const choices = widgets(outputs).filter((widget) => widget instanceof Gtk.Button)
        check(
          choices.length === (Wp.get_default()!.audio.speakers?.length ?? 0) - 1,
          "The current output must appear only once, in the always-visible selector row",
        )
        panel.toggle(monitor)
        await wait(250)
        panel.toggle(monitor)
        await wait(250)
        check(!outputs.get_mapped(), "Audio output choices should collapse when the panel closes")
      }
      const schedule = all.find(
        (widget) => widget instanceof Gtk.Label && widget.label.includes("remaining"),
      )
      check(schedule?.get_mapped(), "Scheduled shutdown is not visible inside the panel")
      const reschedule = all.find(
        (widget) => widget instanceof Gtk.Button && widget.label === "Reschedule",
      ) as Gtk.Button
      reschedule.emit("clicked")
      await wait(250)
      check(
        window.get_height() === monitor.get_geometry().height,
        "Expanded scheduling overflowed the monitor",
      )
      check(
        window.get_width() <= 440,
        "The expanded duration readout stretched the panel beyond its intended width",
      )
      const minutes = all.find(
        (widget) => widget instanceof Gtk.Entry && widget.has_css_class("shutdown-minutes"),
      ) as Gtk.Entry
      const preview = all.find(
        (widget) => widget instanceof Gtk.Label && widget.has_css_class("schedule-preview"),
      ) as Gtk.Label
      const durationMode = all.find(
        (widget) => widget instanceof Gtk.ToggleButton && widget.label === "In minutes",
      ) as Gtk.ToggleButton
      const timeMode = all.find(
        (widget) => widget instanceof Gtk.ToggleButton && widget.label === "At a time",
      ) as Gtk.ToggleButton
      const control = all.find((widget) => widget.has_css_class("schedule-control"))!
      const adjust = (label: string) =>
        all.find((widget) => widget instanceof Gtk.Button && widget.label === label) as Gtk.Button
      const bounds = (widget: Gtk.Widget) => widget.compute_bounds(control)[1]
      check(
        control.get_width() < window.get_width() - 50,
        "The integrated control should leave space on both sides of the panel",
      )
      for (const [top, bottom] of [
        ["−5", "−1"],
        ["+5", "+1"],
      ]) {
        const upper = bounds(adjust(top))
        const lower = bounds(adjust(bottom))
        check(
          Math.abs(upper.get_y() - 1) <= 1 &&
            Math.abs(upper.get_y() + upper.get_height() - lower.get_y()) <= 1 &&
            Math.abs(lower.get_y() + lower.get_height() - (control.get_height() - 1)) <= 1,
          "Five-minute buttons must be above one-minute buttons and share the full side height",
        )
        check(
          top === "−5"
            ? Math.abs(upper.get_x() - 1) <= 1
            : Math.abs(upper.get_x() + upper.get_width() - (control.get_width() - 1)) <= 1,
          "Adjustment buttons must be flush with the control's outer edges",
        )
      }
      const presets = all.find((widget) => widget.has_css_class("schedule-presets"))!
      const presetBounds = bounds(presets)
      const left = bounds(adjust("−5"))
      const right = bounds(adjust("+5"))
      check(
        presetBounds.get_x() >= left.get_x() + left.get_width() &&
          presetBounds.get_x() + presetBounds.get_width() <= right.get_x() &&
          presetBounds.get_y() >= bounds(minutes).get_y() + minutes.get_height() &&
          presetBounds.get_y() + presetBounds.get_height() < control.get_height(),
        "Quick starts must sit inside the center, beneath the duration",
      )
      check(
        durationMode.get_mapped() &&
          timeMode.get_mapped() &&
          durationMode.active &&
          !timeMode.active,
        "Both scheduling modes should be visible, with duration selected initially",
      )
      check(
        minutes.get_mapped() && minutes.text === "95",
        "Rescheduling should open with remaining minutes rounded up",
      )
      check(
        Boolean(minutes.get_state_flags() & Gtk.StateFlags.FOCUS_WITHIN),
        "Opening the scheduler should focus the minutes field",
      )
      check(
        control.has_css_class("focused"),
        "The integrated control should indicate keyboard focus",
      )
      minutes.text = "0"
      minutes.emit("activate")
      await wait(20)
      check(scheduleRequests.length === 0, "An invalid duration must not schedule a shutdown")
      for (const duration of [88, 95]) {
        const before = Date.now()
        minutes.text = String(duration)
        const expectedClocks = [before, Date.now()].map((value) =>
          GLib.DateTime.new_from_unix_local(Math.floor((value + duration * 60_000) / 1000)).format(
            "%H:%M",
          )!,
        )
        check(
          preview.get_mapped() && expectedClocks.some((clock) => preview.label.includes(clock)),
          "The duration should preview its resulting local clock time",
        )
        minutes.emit("activate")
        await wait(20)
        const when = scheduleRequests.at(-1)!
        check(
          when >= before + duration * 60_000 && when <= Date.now() + duration * 60_000,
          "Enter should schedule the entered number of minutes",
        )
        check(
          scheduleRequests.length === (duration === 88 ? 1 : 2),
          "A single Enter should submit the duration once",
        )
        reschedule.emit("clicked")
        await wait(200)
      }
      timeMode.emit("clicked")
      await wait(20)
      const date = all.find(
        (widget) => widget instanceof Gtk.Entry && widget.placeholder_text === "YYYY-MM-DD",
      ) as Gtk.Entry
      const time = all.find(
        (widget) => widget instanceof Gtk.Entry && widget.has_css_class("shutdown-time"),
      ) as Gtk.Entry
      check(
        control.has_css_class("focused"),
        "Switching to time entry should preserve the control's focus indicator",
      )
      check(
        !minutes.get_mapped() &&
          date.get_mapped() &&
          time.get_mapped() &&
          timeMode.active &&
          !durationMode.active,
        "Specific-time mode should reveal the date and time fields",
      )
      check(
        window.get_width() <= 440,
        "The expanded clock and date stretched the panel beyond its intended width",
      )
      await checkReadoutCursor(time, "12:34", durationMode, window)
      date.text = "2099-12-31"
      time.text = "23:58"
      adjust("+5").emit("clicked")
      check(
        date.text === "2100-01-01" && time.text === "00:03",
        "Clock adjustments across midnight must also update the date",
      )
      adjust("−5").emit("clicked")
      check(
        date.text === "2099-12-31" && time.text === "23:58",
        "Subtracting across midnight must restore the previous date",
      )
      for (const [label, days] of [
        ["Today", 0],
        ["Tomorrow", 1],
      ] as const) {
        const button = all.find(
          (widget) => widget instanceof Gtk.Button && widget.label === label,
        ) as Gtk.Button
        button.emit("clicked")
        check(
          date.text === GLib.DateTime.new_now_local().add_days(days)!.format("%F"),
          "The date shortcuts should choose the current local day or the following day",
        )
      }
      durationMode.emit("clicked")
      await wait(20)
      check(
        minutes.get_mapped() && minutes.text === "95" && durationMode.active && !timeMode.active,
        "Changing modes should preserve the entered duration and update the selected mode",
      )
      check(
        control.has_css_class("focused"),
        "Returning to duration entry should preserve the control's focus indicator",
      )
      timeMode.emit("clicked")
      await wait(20)
      const future = GLib.DateTime.new_now_local().add_hours(2)!
      date.text = future.format("%F")!
      time.text = future.format("%H:%M")!
      time.emit("activate")
      await wait(20)
      check(
        scheduleRequests.at(-1) === (future.to_unix() - future.get_second()) * 1000,
        "Specific-time mode must still schedule the selected local date and time",
      )
      setSchedule(null)
      await wait(20)
      const newSchedule = all.find(
        (widget) =>
          widget instanceof Gtk.Button &&
          widget.get_mapped() &&
          widgets(widget).some(
            (child) => child instanceof Gtk.Label && child.label === "Schedule shutdown",
          ),
      ) as Gtk.Button
      newSchedule.emit("clicked")
      await wait(200)
      check(
        minutes.get_mapped() && minutes.text === "" && !preview.get_mapped(),
        "A new schedule should start with an empty duration and no stale deadline preview",
      )
      const apply = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("schedule-submit"),
      ) as Gtk.Button
      check(
        control.has_css_class("focused") && !apply.sensitive,
        "An empty draft should show focus on its control and disable the schedule button",
      )
      check(
        minutes.placeholder_text === "",
        "The focused empty duration should show its cursor without the dash placeholder",
      )
      durationMode.grab_focus()
      await wait(20)
      check(
        minutes.text === "" && minutes.placeholder_text === "—",
        "The empty duration should restore its placeholder when focus leaves the field",
      )
      minutes.grab_focus()
      await wait(20)
      check(
        minutes.text === "" && minutes.placeholder_text === "",
        "Returning focus should hide the placeholder without filling the duration",
      )
      await checkReadoutCursor(minutes, "95", durationMode, window)
      const requestsBeforeMouse = scheduleRequests.length
      const preset = (value: number) =>
        all.find(
          (widget) =>
            widget instanceof Gtk.Button &&
            widget.tooltip_text === `Set duration to ${value} minutes`,
        ) as Gtk.Button
      adjust("+1").emit("clicked")
      check(minutes.text === "1", "Mouse adjustment should work from an empty duration")
      for (const value of [30, 60]) {
        preset(value).emit("clicked")
        check(
          minutes.text === String(value) && preview.get_mapped(),
          "A preset should populate the editable duration and its preview",
        )
      }
      preset(60).emit("clicked")
      for (let i = 0; i < 6; i++) adjust("+5").emit("clicked")
      adjust("−1").emit("clicked")
      adjust("−1").emit("clicked")
      check(
        minutes.text === "88",
        "Mouse adjustments should support arbitrary durations such as 88 minutes",
      )
      adjust("+1").emit("clicked")
      check(minutes.text === "89", "The one-minute increment should edit the duration")
      preset(30).emit("clicked")
      for (let i = 0; i < 6; i++) adjust("−5").emit("clicked")
      check(
        minutes.text === "1" && !adjust("−1").sensitive && !adjust("−5").sensitive,
        "Mouse adjustments must stop at one minute and disable further subtraction",
      )
      preset(60).emit("clicked")
      for (let i = 0; i < 7; i++) adjust("+5").emit("clicked")
      check(
        minutes.text === "95" && scheduleRequests.length === requestsBeforeMouse,
        "Presets and adjustments must edit the draft without scheduling it",
      )
      check(apply.sensitive, "A valid draft should enable the schedule button")
      const beforeMouseSchedule = Date.now()
      apply.emit("clicked")
      await wait(20)
      check(
        scheduleRequests.length === requestsBeforeMouse + 1 &&
          scheduleRequests.at(-1)! >= beforeMouseSchedule + 95 * 60_000 &&
          scheduleRequests.at(-1)! <= Date.now() + 95 * 60_000,
        "The schedule button should submit a duration composed entirely with mouse controls",
      )
      check(
        window.get_width() <= 440,
        "Duration controls stretched the panel beyond its intended width",
      )
      const totals = widgets(window).filter((widget) =>
        widget.has_css_class("notification-total"),
      ) as Gtk.Label[]
      const clearButtons = widgets(window).filter(
        (widget): widget is Gtk.Button =>
          widget instanceof Gtk.Button && widget.label === "Clear all",
      )
      check(
        clearButtons.length === 2 && clearButtons.every((button) => button.sensitive),
        "Both notification views must allow clearing retained history",
      )
      const retained = fixture.notifications.snapshot.peek().history[0]
      clearButtons[0].emit("clicked")
      check(
        fixture.notifications.snapshot.peek().history.length === 0 &&
          totals.every((total) => !total.visible) &&
          clearButtons.every((button) => !button.sensitive),
        "Clearing the last entry must hide zero totals and disable Clear all in both views",
      )
      fixture.state.receive({ ...retained, id: 12, critical: false }, 0)
      check(
        totals.every((total) => total.visible && total.label === "1") &&
          clearButtons.every((button) => button.sensitive),
        "New history must restore the total and enable Clear all after the empty state",
      )
      const wallpaper = all.find(
        (widget) => widget instanceof Gtk.Button && widget.has_css_class("wallpaper-shortcut"),
      ) as Gtk.Button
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
      check(
        Boolean(miredCard && audioCard && miredCard.get_next_sibling() === audioCard),
        "Mired card must sit directly above the Sound card",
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
      miredToggle.emit("clicked")
      await wait(20)
      check(
        miredCalls.at(-1)?.kind === "applyIdentity" &&
          miredCalls.at(-1)?.value === true &&
          miredCalls.at(-1)?.durationMs === -1 &&
          miredCard.has_css_class("mired-off") &&
          (miredToggle.get_child() as Gtk.Image).icon_name === "night-light-disabled-symbolic" &&
          miredStatus.visible &&
          miredStatus.label === "Filter off · Original colours",
        "Filter toggle must call ApplyIdentity with default transition and show filter-off state",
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
      let panelKeys: Gtk.EventControllerKey | undefined
      const windowControllers = window.observe_controllers()
      for (let i = 0; i < windowControllers.get_n_items(); i++) {
        const controller = windowControllers.get_item(i)
        if (controller instanceof Gtk.EventControllerKey && controller.name === "panel-keys")
          panelKeys = controller
      }
      check(Boolean(panelKeys), "Side panel must have an Escape key controller")
      panelKeys!.emit("key-pressed", Gdk.KEY_Escape, 0, 0)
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
      await wait(300)
      check(
        launched === monitor && !window.visible,
        "Wallpaper launch did not close the panel and preserve its monitor",
      )
      panel.toggleWeather(monitor)
      await wait(300)
      check(
        window.visible && weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather shortcut should open the panel directly on the weather page",
      )
      panel.toggleWeather(monitor)
      await wait(300)
      check(!window.visible, "Repeating the weather shortcut on the weather page should close it")
      panel.toggle(monitor)
      await wait(300)
      panel.toggleWeather(monitor)
      await wait(300)
      check(
        window.visible && weatherPage.get_mapped() && !controls.get_mapped(),
        "Weather shortcut should switch to weather when controls are already open",
      )
      dismissPanel()
      await wait(250)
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
