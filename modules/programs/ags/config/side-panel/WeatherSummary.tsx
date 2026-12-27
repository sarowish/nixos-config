import { createComputed, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import type { createWeather } from "../services/weather"
import {
  forecastDays,
  temperature,
  weatherCondition,
  weatherDaylight,
} from "../services/weather-state"
import { iconColors } from "./weather-colors"
import { weatherTime } from "./weather-format"
import { registerWeatherIcons } from "./weather-icons"

/** The weather row, with the parts that the panel moves on their own when it opens the page. */
export type WeatherSummary = ReturnType<typeof createWeatherSummary>

export function createWeatherSummary({
  weather,
  now,
  onOpen,
}: {
  weather: ReturnType<typeof createWeather>
  now: Accessor<number>
  onOpen: () => void
}) {
  registerWeatherIcons()
  const daylight = createComputed(() =>
    weather.forecast() ? weatherDaylight(weather.forecast()!, now()) : true,
  )
  const condition = createComputed(() =>
    weatherCondition(weather.forecast()?.current.code ?? null, daylight()),
  )
  const today = createComputed(() => {
    const forecast = weather.forecast()
    if (!forecast) return undefined
    const date = weatherTime(now() / 1000, forecast.timezone, "%F")
    return forecastDays(forecast, now()).find(
      (day) => weatherTime(day.time, forecast.timezone, "%F") === date,
    )
  })
  const loaded = weather.forecast(Boolean)
  let icon!: Gtk.Image
  let temperatureLabel!: Gtk.Label
  const widget = (
    <button class="weather-summary" tooltipText="Open weather" onClicked={onOpen}>
      <box orientation={Gtk.Orientation.VERTICAL} spacing={6}>
        <box spacing={14}>
          <image
            visible={loaded}
            css={condition((value) => {
              const { color, accent } = iconColors(value.icon)
              return `color: ${color}; -gtk-icon-palette: warning ${accent};`
            })}
            iconName={condition((value) => value.icon)}
            pixelSize={52}
            $={(self: Gtk.Image) => (icon = self)}
          />
          <label
            class="temperature"
            visible={loaded}
            label={weather.forecast((value) => temperature(value?.current.temperature))}
            $={(self: Gtk.Label) => (temperatureLabel = self)}
          />
          <box
            orientation={Gtk.Orientation.VERTICAL}
            valign={Gtk.Align.CENTER}
            hexpand
            spacing={2}
            visible={loaded}
          >
            <label class="section-title" xalign={0} wrap label={condition((value) => value.text)} />
            <label
              class="muted"
              xalign={0}
              label={weather.forecast(
                (value) => `Feels like ${temperature(value?.current.feelsLike)}`,
              )}
            />
          </box>
          <label
            class="muted"
            xalign={0}
            hexpand
            wrap
            visible={loaded((value) => !value)}
            label={createComputed(() =>
              !weather.location()
                ? "Choose a city to see the forecast"
                : weather.busy()
                  ? "Loading weather…"
                  : "Open weather to load the forecast",
            )}
          />
          <box
            orientation={Gtk.Orientation.VERTICAL}
            valign={Gtk.Align.CENTER}
            spacing={2}
            visible={loaded}
          >
            <label
              class="section-title"
              xalign={1}
              label={today((day) => `↑ ${temperature(day?.high)}`)}
            />
            <label class="muted" xalign={1} label={today((day) => `↓ ${temperature(day?.low)}`)} />
          </box>
          <image class="row-arrow" iconName="go-next-symbolic" pixelSize={14} />
        </box>
        <label
          class="error"
          xalign={0}
          wrap
          visible={weather.error(Boolean)}
          label={weather.error}
        />
      </box>
    </button>
  ) as Gtk.Button
  return { widget, icon, temperature: temperatureLabel }
}
