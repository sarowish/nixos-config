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

function entryFrame(entry: Gtk.Entry, window: Gtk.Window) {
  const snapshot = new Gtk.Snapshot()
  new Gtk.WidgetPaintable({ widget: entry }).snapshot(
    snapshot,
    entry.get_width(),
    entry.get_height(),
  )
  const node = snapshot.to_node()
  check(node, "The entry produced no visible text or cursor")
  const texture = window.get_renderer()!.render_texture(node!, entry.compute_bounds(entry)[1])
  return texturePixels(texture)
}

function paintedHeight(frame: ReturnType<typeof entryFrame>) {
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
  const reference = entryFrame(entry, window)
  entry.grab_focus()
  entry.set_position(-1)
  await wait(30)
  const focused = entryFrame(entry, window)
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
  const cursorHeight = paintedHeight(entryFrame(entry, window))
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
      let setSchedule!: (value: ShutdownSchedule | null) => void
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
        setForecast = updateForecast
        setLocation = updateLocation
        setWeatherUpdatedAt = updateUpdatedAt
        const weather: ReturnType<typeof createWeather> = {
          location,
          forecast,
          updatedAt,
          busy: createState(false)[0],
          error: createState("")[0],
          results: createState<WeatherLocation[]>([])[0],
          searching: createState(false)[0],
          searchError: createState("")[0],
          refresh: async () => {
            weatherRefreshes++
            const window = app.get_window("panel") as Astal.Window
            refreshedWhileSliding ||= window.margin_right !== 0
            updateUpdatedAt(Date.now())
          },
          search: async () => {},
          select: () => {},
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
        panel = createSidePanel({
          power,
          weather,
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
        if (popupWindow.gdkmonitor === monitor)
          check(
            popupWindow.margin_right === window.get_width() + 12,
            "An existing popup must move beside the panel",
          )
        if (window.is_active) activeMonitor = monitor
        panel.toggle(monitor)
        await wait(300)
        check(!window.visible, "Toggle did not close the panel")
        check(
          popupWindow.margin_right === 12,
          "Closing the panel must return existing popups to the screen edge",
        )
      }
      const monitor = activeMonitor ?? app.get_monitors()[0]
      check(monitor, "No Wayland monitor is available")
      setLocation({ id: 1, name: "Test city", detail: "Test region", latitude: 0, longitude: 0 })
      const now = Math.floor(Date.now() / 1000)
      setForecast({
        timezone: "Asia/Tokyo",
        current: { time: now, temperature: 12, feelsLike: 10, wind: 8, code: 0, day: false },
        hours: [0, 1, 2, 3, 4, 5].map((index) => ({
          time: now + index * 3600,
          temperature: 12 - index,
          rain: index * 10,
          code: 2,
          day: false,
        })),
        days: [0, 1, 2, 3, 4].map((index) => ({
          time: now + index * 86400,
          high: 15,
          low: 8,
          code: 2,
          sunrise: now,
          sunset: now + 36000,
        })),
      })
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
      wallpaper.emit("clicked")
      await wait(300)
      check(
        launched === monitor && !window.visible,
        "Wallpaper launch did not close the panel and preserve its monitor",
      )
      panel.toggle(monitor)
      await wait(250)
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
