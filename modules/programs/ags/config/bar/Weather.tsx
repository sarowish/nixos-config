import { createComputed } from "ags"
import { Gtk } from "ags/gtk4"
import { createPoll } from "ags/time"
import type { createWeather } from "../services/weather"
import {
  airQualityLevel,
  forecastToday,
  temperature,
  uvLevel,
  weatherBarCue,
  weatherCondition,
  weatherDaylight,
  type WeatherBarCue,
} from "../services/weather-state"
import { airQualityColors, uvColors, weatherColors } from "../side-panel/weather-colors"
import { weatherUpdated } from "../side-panel/weather-format"
import { registerWeatherIcons } from "../side-panel/weather-icons"

const accentIcons = new Set([
  "weather-clear-symbolic",
  "weather-clear-night-symbolic",
  "weather-showers-scattered-symbolic",
])

function cueColor(cue: WeatherBarCue) {
  switch (cue.kind) {
    case "rain":
      return weatherColors.rain
    case "snow":
      return weatherColors.snow
    case "air":
      return airQualityColors[cue.level] ?? weatherColors.cloud
    case "uv":
      return uvColors[cue.level] ?? weatherColors.sun
    case "feels-cold":
      return weatherColors.cold
    case "feels-warm":
      return weatherColors.feels
  }
}

export default function Weather({
  weather,
  onOpen,
}: {
  weather: ReturnType<typeof createWeather>
  onOpen: () => void
}) {
  registerWeatherIcons()
  const now = createPoll(Date.now(), 60_000, () => Date.now())
  const daylight = createComputed(() =>
    weather.forecast() ? weatherDaylight(weather.forecast()!, now()) : true,
  )
  const condition = createComputed(() =>
    weatherCondition(weather.forecast()?.current.code ?? null, daylight()),
  )
  const cue = createComputed(() => {
    const forecast = weather.forecast()
    return forecast ? weatherBarCue(forecast, weather.airQuality(), now()) : null
  })
  const tooltip = createComputed(() => {
    const forecast = weather.forecast()
    if (!forecast) return ""
    const lines: string[] = []
    const headline = [weather.location()?.name, condition().text].filter(Boolean).join(" · ")
    if (headline) lines.push(headline)
    const today = forecastToday(forecast, now())
    const temperatures = [
      forecast.current.feelsLike != null
        ? `Feels like ${temperature(forecast.current.feelsLike)}`
        : "",
      today ? `↑ ${temperature(today.high)} ↓ ${temperature(today.low)}` : "",
    ]
      .filter(Boolean)
      .join(" · ")
    if (temperatures) lines.push(temperatures)
    const activeCue = cue()
    const extras: string[] = []
    if (activeCue?.kind === "rain" || activeCue?.kind === "snow") {
      const kind = activeCue.kind === "snow" ? "Snow" : "Rain"
      const [, span] = activeCue.text.split(" ")
      extras.push(
        activeCue.text.startsWith("ends ")
          ? `${kind} ending in ${span}`
          : `${kind} starting in ${span}`,
      )
    }
    const air = weather.airQuality()
    if (air?.index != null)
      extras.push(`AQI ${Math.round(air.index)} (${airQualityLevel(air.index).label})`)
    if (forecast.current.uv != null && daylight() && Math.round(forecast.current.uv) >= 3)
      extras.push(`UV ${Math.round(forecast.current.uv)} (${uvLevel(forecast.current.uv).label})`)
    if (extras.length) lines.push(extras.join(" · "))
    const status = weather.error() || weatherUpdated(weather.updatedAt(), now())
    if (status) lines.push(status)
    return lines.join("\n")
  })

  return (
    <button
      class="Weather"
      visible={weather.forecast(Boolean)}
      focusable={false}
      tooltipText={tooltip}
      $={(button: Gtk.Button) =>
        button.update_property([Gtk.AccessibleProperty.LABEL], ["Weather"])
      }
      onClicked={onOpen}
    >
      <box spacing={4} valign={Gtk.Align.CENTER}>
        <image
          class={condition((value) =>
            accentIcons.has(value.icon) ? "weather-icon accent" : "weather-icon",
          )}
          iconName={condition((value) => value.icon)}
          pixelSize={16}
        />
        <label
          class="weather-temp"
          label={weather.forecast((value) => temperature(value?.current.temperature))}
        />
        <label
          class="weather-cue"
          visible={cue(Boolean)}
          label={cue((value) => value?.text ?? "")}
          css={cue((value) => (value ? `color: ${cueColor(value)};` : ""))}
        />
      </box>
    </button>
  )
}
