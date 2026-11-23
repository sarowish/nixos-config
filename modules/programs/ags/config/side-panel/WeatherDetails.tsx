import { createComputed, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import type { createWeather } from "../services/weather"
import {
  dayHours,
  dayParts,
  forecastToday,
  precipitationOutlook,
  pressureTendency,
  temperature,
  weatherCondition,
  type WeatherDay,
  type WeatherHour,
} from "../services/weather-state"
import { TrendCard } from "./WeatherTrend"
import { hourlyMetrics, type TrendContext } from "./weather-trends"
import { measurement, weatherTime } from "./weather-format"
import { AirTile, DayPartsCard, DayTiles, DetailTiles, NowcastCard, SkyCard } from "./WeatherCards"

type Weather = ReturnType<typeof createWeather>

/** A scrolling detail page; its hero is what the scene fades behind as it scrolls away. */
export type DetailPage = { scroll: Gtk.ScrolledWindow; hero: () => Gtk.Widget }

/** The header names the day or hour, so the hero only describes its weather. */
function Hero({
  value,
  condition,
  detail,
  ref,
}: {
  value: Accessor<string>
  condition: Accessor<string>
  detail: Accessor<string>
  ref: (hero: Gtk.Box) => void
}) {
  return (
    <box class="weather-hero detail-hero" orientation={Gtk.Orientation.VERTICAL} $={ref}>
      <label class="hero-temperature" xalign={0} label={value} />
      <label class="hero-condition" xalign={0} wrap label={condition} />
      <label class="weather-hero-detail" xalign={0} wrap label={detail} />
    </box>
  )
}

function page(children: JSX.Element[]) {
  return (
    <scrolledwindow class="weather-scroll" hscrollbarPolicy={Gtk.PolicyType.NEVER} vexpand>
      <box class="weather-content" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
        {children}
      </box>
    </scrolledwindow>
  ) as Gtk.ScrolledWindow
}

export function DayPage({
  weather,
  day,
  now,
  context,
  onOpenHour,
}: {
  weather: Weather
  day: Accessor<WeatherDay | undefined>
  now: Accessor<number>
  context: Accessor<TrendContext>
  onOpenHour: (time: number) => void
}): DetailPage {
  const timezone = weather.forecast((value) => value?.timezone ?? "UTC")
  const format = (seconds: number, pattern: string) =>
    weatherTime(seconds, timezone.peek(), pattern)
  const hours = createComputed<WeatherHour[]>(() => {
    const forecast = weather.forecast(),
      value = day()
    return forecast && value ? dayHours(forecast, value) : []
  })
  const parts = createComputed(() => {
    const forecast = weather.forecast(),
      value = day()
    return forecast && value ? dayParts(forecast, value) : { daytime: null, night: null }
  })
  const live = createComputed<boolean>(() => {
    const forecast = weather.forecast(),
      value = day()
    return forecast && value ? forecastToday(forecast, now())?.time === value.time : false
  })
  const outlook = createComputed(() => {
    const value = precipitationOutlook(hours())
    if (value.kind === "unknown") return ""
    if (value.kind === "dry") return "Dry all day"
    const kind = value.snow ? "Snow" : "Rain"
    if (value.kind === "continues") return `${kind} all day`
    timezone()
    const at = format(value.time, "%H:%M")
    return value.kind === "starts" ? `${kind} from ${at}` : `${kind} until ${at}`
  })
  const air = createComputed(() => {
    const value = day(),
      list = hours()
    const index = new Map(weather.airQuality()?.hours.map((hour) => [hour.time, hour.index]))
    const values = list
      .map((hour) => index.get(hour.time) ?? null)
      .filter((item): item is number => item !== null)
    return value && values.length ? Math.max(...values) : null
  })
  let hero!: Gtk.Box
  const scroll = page([
    <Hero
      ref={(self) => (hero = self)}
      value={day((value) => temperature(value?.high))}
      condition={day((value) => weatherCondition(value?.code ?? null).text)}
      detail={day((value) =>
        [
          `Low ${temperature(value?.low)}`,
          value?.chance == null ? "" : `${measurement(value.chance, "%")} chance of precipitation`,
        ]
          .filter(Boolean)
          .join("  ·  "),
      )}
    />,
    <DayPartsCard parts={parts} />,
    <TrendCard
      title="Hours"
      subtitle={outlook}
      label="Hourly forecast for the day"
      items={hours}
      context={context}
      metrics={hourlyMetrics}
      primary={3}
      layout={{ column: 52, icon: 22, subheading: false, plot: 76 }}
      className="day-hours-trend"
      reset={day((value) => value?.time ?? null)}
      onOpen={onOpenHour}
    />,
    <DayTiles day={day} hours={hours} air={air} />,
    <SkyCard weather={weather} day={day} now={now} live={live} />,
  ])
  return { scroll, hero: () => hero }
}

export function HourPage({
  weather,
  hour,
  now,
}: {
  weather: Weather
  hour: Accessor<WeatherHour | undefined>
  now: Accessor<number>
}): DetailPage {
  const condition = hour((value) => weatherCondition(value?.code ?? null, value?.day ?? true))
  const tendency = createComputed(() => {
    const forecast = weather.forecast(),
      value = hour()
    return forecast && value ? pressureTendency(forecast.hours, value.time * 1000) : null
  })
  const air = createComputed(() => {
    const value = hour()
    return value
      ? (weather.airQuality()?.hours.find((item) => item.time === value.time)?.index ?? null)
      : null
  })
  // The 15-minute nowcast covers the next two hours, so it belongs to those hours' pages.
  const soon = createComputed(() => {
    const value = hour()
    return Boolean(value && value.time + 3600 > now() / 1000 && value.time < now() / 1000 + 7200)
  })
  let hero!: Gtk.Box
  const scroll = page([
    <Hero
      ref={(self) => (hero = self)}
      value={hour((value) => temperature(value?.temperature))}
      condition={condition((value) => value.text)}
      detail={hour((value) => `Feels like ${temperature(value?.feelsLike)}`)}
    />,
    <NowcastCard weather={weather} now={now} when={soon} />,
    <DetailTiles
      conditions={hour((value) => value ?? null)}
      precipitation={hour((value) =>
        value
          ? {
              amount: value.precipitation,
              chance: value.chance,
              snowfall: value.snowfall,
              period: "In this hour",
            }
          : null,
      )}
      tendency={tendency}
      uvNote={hour(() => "")}
    />,
    <AirTile index={air} note="This hour" />,
  ])
  return { scroll, hero: () => hero }
}
