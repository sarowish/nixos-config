// Run in a private bus with isolated settings and cache:
// direnv exec . sh -ec 'XDG_CACHE_HOME=$(mktemp -d /tmp/ags-notifications-test-XXXXXX) GSETTINGS_BACKEND=memory GSK_RENDERER=cairo dbus-run-session -- ags run tests/notifications.ts --gtk 4'
import app from "ags/gtk4/app"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import style from "../style.scss"
import { createFixture, wait, type NotificationFixture } from "./notifications/harness"
import { prepareStartup, startup } from "./notifications/startup"
import { content } from "./notifications/content"
import { replacement } from "./notifications/replacement"
import { lifecycle } from "./notifications/lifecycle"
import { images } from "./notifications/images"
import { stack } from "./notifications/stack"
import { popupActions } from "./notifications/actions"
import { historyControls } from "./notifications/history"

if (
  GLib.getenv("GSETTINGS_BACKEND") !== "memory" ||
  !GLib.get_user_cache_dir().startsWith("/tmp/ags-notifications-test-")
)
  throw new Error("Use isolated settings, cache and D-Bus as documented above")

// Parenting/layout errors must fail the test, not just print warnings.
GLib.log_set_always_fatal(GLib.LogLevelFlags.LEVEL_ERROR | GLib.LogLevelFlags.LEVEL_CRITICAL)

const scenarios: {
  name: string
  prepare?: () => void
  run: (fixture: NotificationFixture) => Promise<void>
}[] = [
  { name: "startup and saved DND", prepare: prepareStartup, run: startup },
  { name: "music replacement sizes and expansion", run: content },
  { name: "close/create crossfades", run: replacement },
  { name: "hover, expiry, actions and panel placement", run: lifecycle },
  { name: "thumbnail stability and cache ownership", run: images },
  { name: "stack positions, wrapped actions and artwork", run: stack },
  { name: "popup click and action dispatch", run: popupActions },
  { name: "history actions and expansion", run: historyControls },
]

app.start({
  instanceName: "notification-smoke",
  css: style,
  async main() {
    try {
      for (const scenario of scenarios) {
        const settings = new Gio.Settings({ schema_id: "io.astal.notifd" })
        settings.set_boolean("dont-disturb", false)
        scenario.prepare?.()
        const fixture = createFixture()
        try {
          await scenario.run(fixture)
          print(`Passed: ${scenario.name}`)
        } catch (error) {
          throw new Error(`${scenario.name}: ${error}`)
        } finally {
          fixture.dispose()
        }
        await wait(30)
      }
    } catch (error) {
      console.error(error)
      app.quit(1)
      return
    }
    app.quit()
  },
})
