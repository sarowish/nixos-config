import { createComputed, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { createWeather } from "../services/weather"
import {
  forecastDays,
  temperature,
  weatherCondition,
  weatherDaylight,
} from "../services/weather-state"
import { iconColors } from "./weather-colors"
import { weatherTime, weatherUpdated } from "./weather-format"
import { registerWeatherIcons } from "./weather-icons"

export default function WeatherCard({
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
  return (
    <button
      class="panel-card weather-card weather-summary"
      tooltipText="Open weather"
      onClicked={onOpen}
    >
      <box orientation={Gtk.Orientation.VERTICAL} spacing={14}>
        <box spacing={8}>
          <image iconName="mark-location-symbolic" pixelSize={15} />
          <label
            class="section-title"
            xalign={0}
            hexpand
            ellipsize={Pango.EllipsizeMode.END}
            label={weather.location((city) => city?.name ?? "Weather")}
          />
          <image iconName="go-next-symbolic" pixelSize={15} />
        </box>
        <box spacing={14} visible={weather.forecast(Boolean)}>
          <image
            css={condition((value) => {
              const { color, accent } = iconColors(value.icon)
              return `color: ${color}; -gtk-icon-palette: warning ${accent};`
            })}
            iconName={condition((value) => value.icon)}
            pixelSize={42}
          />
          <box orientation={Gtk.Orientation.VERTICAL} hexpand spacing={3}>
            <label
              class="temperature"
              xalign={0}
              label={weather.forecast((value) => temperature(value?.current.temperature))}
            />
            <label xalign={0} wrap label={condition((value) => value.text)} />
            <label
              class="muted"
              xalign={0}
              label={weather.forecast(
                (value) => `Feels like ${temperature(value?.current.feelsLike)}`,
              )}
            />
          </box>
          <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} spacing={6}>
            <label label={today((day) => `↑ ${temperature(day?.high)}`)} />
            <label class="muted" label={today((day) => `↓ ${temperature(day?.low)}`)} />
          </box>
        </box>
        <label
          class="muted"
          xalign={0}
          wrap
          visible={weather.forecast((value) => !value)}
          label={createComputed(() =>
            !weather.location()
              ? "Choose a city to see the forecast"
              : weather.busy()
                ? "Loading weather…"
                : "Open weather to load the forecast",
          )}
        />
        <label
          class="error"
          xalign={0}
          wrap
          visible={weather.error(Boolean)}
          label={weather.error}
        />
        <label
          class="muted updated-at"
          xalign={0}
          visible={weather.updatedAt(Boolean)}
          label={createComputed(() => weatherUpdated(weather.updatedAt(), now()))}
        />
      </box>
    </button>
  )
}
