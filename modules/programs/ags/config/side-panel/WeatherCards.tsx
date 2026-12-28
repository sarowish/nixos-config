import { createComputed, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import type { createWeather } from "../services/weather"
import {
  airQualityLevel,
  forecastQuarters,
  frozen,
  moonPhase,
  moonPosition,
  pollenKinds,
  pollutants,
  pressureTendency,
  sunPosition,
  temperature,
  uvLevel,
  uvPosition,
  visibilityDescription,
  weatherCondition,
  windDescription,
  windDirection,
  type DayPart,
  type WeatherDay,
  type WeatherHour,
} from "../services/weather-state"
import { pageAirQualityColors, iconColors, pageUvColors, pageColors } from "./weather-colors"
import { measurement, weatherTime } from "./weather-format"
import { distance, duration } from "./weather-trends"
import {
  Gauge,
  LevelRail,
  Meter,
  MoonDisc,
  NowcastBars,
  SkyPath,
  WindCompass,
  type MoonPath,
} from "./WeatherGraphs"

type Weather = ReturnType<typeof createWeather>

function Tile({
  title,
  value,
  unit,
  className,
  children,
}: {
  title: string
  value: Accessor<string>
  unit?: Accessor<string> | string
  className: string
  children?: JSX.Element | JSX.Element[]
}) {
  return (
    <box
      class={`weather-section weather-tile ${className}`}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={6}
      hexpand
    >
      <label class="tile-title" xalign={0} label={title} />
      <box spacing={4} valign={Gtk.Align.BASELINE_CENTER}>
        <label class="tile-value" xalign={0} valign={Gtk.Align.BASELINE_CENTER} label={value} />
        {unit !== undefined ? (
          <label class="tile-unit" valign={Gtk.Align.BASELINE_CENTER} label={unit} />
        ) : (
          <box />
        )}
      </box>
      {children}
    </box>
  )
}

const row = (...tiles: JSX.Element[]) => (
  <box homogeneous spacing={12}>
    {tiles}
  </box>
)

/** Conditions at one moment: the current weather or one forecast hour. */
export type Conditions = Pick<
  WeatherHour,
  | "wind"
  | "gusts"
  | "windDirection"
  | "humidity"
  | "dewPoint"
  | "pressure"
  | "visibility"
  | "cloudCover"
  | "uv"
>
export type PrecipitationSummary = {
  amount: number | null
  chance: number | null
  snowfall: number | null
  /** The period the amount covers, such as "Today". */
  period: string
}

function WindTile({
  title = "Wind",
  speed,
  gusts,
  direction,
  note,
}: {
  title?: string
  speed: Accessor<number | null>
  gusts: Accessor<number | null>
  direction: Accessor<number | null>
  note?: Accessor<string>
}) {
  const heading = createComputed(() => (speed() ? direction() : null))
  return (
    <Tile
      title={title}
      className="wind-tile"
      value={speed((value) => measurement(value, ""))}
      unit="km/h"
    >
      <box spacing={10}>
        <WindCompass direction={heading} />
        <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} spacing={3}>
          <label
            class="tile-detail"
            xalign={0}
            label={createComputed(() =>
              speed() === null
                ? "—"
                : speed() === 0
                  ? "Calm"
                  : heading() === null
                    ? "Direction unavailable"
                    : `From ${windDirection(heading())}`,
            )}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            label={gusts((value) => `Gusts ${measurement(value, " km/h")}`)}
          />
        </box>
      </box>
      <label
        class="muted"
        xalign={0}
        wrap
        label={note ?? speed((value) => (value === null ? "" : windDescription(value)))}
      />
    </Tile>
  )
}

function PrecipitationTile({ summary }: { summary: Accessor<PrecipitationSummary | null> }) {
  return (
    <Tile
      title="Precipitation"
      className="precipitation-tile"
      value={summary((value) => measurement(value?.amount, "", 1))}
      unit="mm"
    >
      <label class="tile-detail" xalign={0} label={summary((value) => value?.period ?? "")} />
      <label
        class="muted"
        xalign={0}
        wrap
        label={summary((value) =>
          [
            `${measurement(value?.chance, "%")} chance`,
            value?.snowfall ? `${measurement(value.snowfall, " cm", 1)} snow` : "",
          ]
            .filter(Boolean)
            .join(" · "),
        )}
      />
    </Tile>
  )
}

function UvTile({ uv, note }: { uv: Accessor<number | null>; note: Accessor<string> }) {
  return (
    <Tile
      title="UV index"
      className="uv-tile"
      value={uv((value) => measurement(value, "", value !== null && value < 10 ? 1 : 0))}
      unit={uv((value) => (value === null ? "" : uvLevel(value).label))}
    >
      <LevelRail
        colors={pageUvColors}
        position={uv((value) => (value === null ? null : uvPosition(value)))}
      />
      <label class="muted" xalign={0} wrap label={note} />
    </Tile>
  )
}

/** European AQI across the panel's width, for one hour or a day's peak. */
export function AirTile({ index, note }: { index: Accessor<number | null>; note: string }) {
  const level = index((value) => (value === null ? null : airQualityLevel(value)))
  const tint = level((value) =>
    value === null ? pageColors.cloud : pageAirQualityColors[value.level],
  )
  return (
    <box
      class="weather-section weather-tile air-tile"
      spacing={12}
      visible={index((value) => value !== null)}
    >
      <box orientation={Gtk.Orientation.VERTICAL} spacing={6} hexpand>
        <label class="tile-title" xalign={0} label="Air quality" />
        <box spacing={8}>
          <label
            class="tile-value"
            label={index((value) => (value === null ? "—" : `${Math.round(value)}`))}
          />
          <label
            class="tile-detail"
            valign={Gtk.Align.CENTER}
            label={level((value) => value?.label ?? "")}
            css={tint((value) => `color: ${value};`)}
          />
        </box>
        <Meter fraction={index((value) => (value === null ? null : value / 100))} tint={tint} />
      </box>
      <label class="muted" valign={Gtk.Align.START} label={note} />
    </box>
  )
}

export function DetailTiles({
  conditions,
  precipitation,
  tendency,
  uvNote,
}: {
  conditions: Accessor<Conditions | null>
  precipitation: Accessor<PrecipitationSummary | null>
  tendency: Accessor<ReturnType<typeof pressureTendency>>
  uvNote: Accessor<string>
}) {
  return (
    <box class="weather-details" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
      {row(
        <WindTile
          speed={conditions((value) => value?.wind ?? null)}
          gusts={conditions((value) => value?.gusts ?? null)}
          direction={conditions((value) => value?.windDirection ?? null)}
        />,
        <Tile
          title="Humidity"
          className="humidity-tile"
          value={conditions((value) => measurement(value?.humidity, ""))}
          unit="%"
        >
          <Meter
            fraction={conditions((value) =>
              value?.humidity == null ? null : value.humidity / 100,
            )}
            tint={pageColors.humidity}
          />
          <label
            class="tile-detail"
            xalign={0}
            label={conditions((value) => `Dew point ${temperature(value?.dewPoint)}`)}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            // Dew point describes how muggy warm air feels; below about 16° it says little.
            visible={conditions((value) => (value?.dewPoint ?? 0) >= 16)}
            label={conditions((value) => ((value?.dewPoint ?? 0) >= 20 ? "Muggy" : "Humid"))}
          />
        </Tile>,
      )}
      {row(
        <UvTile uv={conditions((value) => value?.uv ?? null)} note={uvNote} />,
        <PrecipitationTile summary={precipitation} />,
      )}
      {row(
        <Tile
          title="Pressure"
          className="pressure-tile"
          value={conditions((value) => measurement(value?.pressure, ""))}
          unit="hPa"
        >
          <label
            class="tile-detail"
            xalign={0}
            label={tendency((value) =>
              value === null
                ? "Trend unavailable"
                : value.trend === "rising"
                  ? "↗ Rising"
                  : value.trend === "falling"
                    ? "↘ Falling"
                    : "→ Steady",
            )}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            label={tendency((value) =>
              value === null
                ? ""
                : `${value.change >= 0 ? "+" : "−"}${Math.abs(value.change).toFixed(1)} hPa in 3 h`,
            )}
          />
        </Tile>,
        <Tile
          title="Visibility"
          className="visibility-tile"
          value={conditions((value) =>
            value?.visibility == null ? "—" : distance(value.visibility).replace(" km", ""),
          )}
          unit="km"
        >
          <label
            class="tile-detail"
            xalign={0}
            label={conditions((value) =>
              value?.visibility == null ? "" : visibilityDescription(value.visibility),
            )}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            label={conditions((value) => `${measurement(value?.cloudCover, "%")} cloud cover`)}
          />
        </Tile>,
      )}
    </box>
  )
}

export function AirQualityCard({ weather, now }: { weather: Weather; now: Accessor<number> }) {
  // A reading kept from an earlier refresh while the service is unavailable soon stops being
  // current; hide it rather than show it next to a fresh forecast.
  const index = createComputed(() => {
    const air = weather.airQuality()
    return air && now() / 1000 - air.time < 3 * 3600 ? air.index : null
  })
  const level = index((value) => (value === null ? null : airQualityLevel(value)))
  const tint = level((value) =>
    value === null ? pageColors.cloud : pageAirQualityColors[value.level],
  )
  const dominant = weather.airQuality((value) => {
    const known = value?.pollutants.filter((item) => item.index !== null) ?? []
    if (!known.length) return null
    const top = known.reduce((best, item) => (item.index! > best.index! ? item : best))
    return pollutants.find((item) => item.key === top.key)!
  })
  return (
    <box
      class="weather-section air-quality-card"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={12}
      visible={index((value) => value !== null)}
    >
      <box spacing={8}>
        <label class="section-title" xalign={0} hexpand label="Air quality" />
        <label class="muted" label="European AQI" />
      </box>
      <box spacing={14}>
        <Gauge
          fraction={index((value) => (value === null ? null : value / 100))}
          tint={tint}
          text={index((value) => (value === null ? "—" : `${Math.round(value)}`))}
          description={createComputed(() =>
            index() === null
              ? "Air quality unavailable"
              : `European AQI ${Math.round(index()!)}, ${level()!.label}`,
          )}
        />
        <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} spacing={4}>
          <label
            class="air-quality-level"
            xalign={0}
            label={level((value) => value?.label ?? "")}
            css={tint((value) => `color: ${value};`)}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            label={dominant((value) => (value ? `Main pollutant: ${value.name}` : ""))}
            tooltipText={dominant((value) => value?.label ?? "")}
          />
        </box>
      </box>
      <box orientation={Gtk.Orientation.VERTICAL} spacing={8}>
        {pollutants.map((pollutant) => {
          const item = weather.airQuality((value) =>
            value?.pollutants.find((candidate) => candidate.key === pollutant.key),
          )
          return (
            <box class="pollutant-row" spacing={10} tooltipText={pollutant.label}>
              <label class="pollutant-name" xalign={0} widthChars={5} label={pollutant.name} />
              <Meter
                fraction={item((value) => (value?.index == null ? null : value.index / 100))}
                tint={item((value) =>
                  value?.index == null
                    ? pageColors.cloud
                    : pageAirQualityColors[airQualityLevel(value.index).level],
                )}
              />
              <label
                class="pollutant-value"
                xalign={1}
                widthChars={9}
                label={item((value) => measurement(value?.concentration, " µg/m³"))}
              />
            </box>
          )
        })}
      </box>
    </box>
  )
}

export function PollenCard({ weather }: { weather: Weather }) {
  // Pollen is only forecast for Europe, and it is zero out of season.
  const present = weather.airQuality(
    (value) => value?.pollen.filter((item) => item.value !== null && item.value > 0) ?? [],
  )
  return (
    <box
      class="weather-section pollen-card"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={10}
      visible={present((items) => items.length > 0)}
    >
      <box spacing={8}>
        <label class="section-title" xalign={0} hexpand label="Pollen" />
        <label class="muted" label="grains/m³" />
      </box>
      {pollenKinds.map((kind) => {
        const value = present((items) => items.find((item) => item.key === kind.key)?.value ?? null)
        return (
          <box spacing={10} visible={value((amount) => amount !== null)}>
            <label xalign={0} hexpand label={kind.name} />
            <label
              class="pollutant-value"
              label={value((amount) =>
                measurement(amount, "", amount !== null && amount < 10 ? 1 : 0),
              )}
            />
          </box>
        )
      })}
    </box>
  )
}

/**
 * The sun's and moon's paths for one day. Today's shows where they are now; another day's shows
 * its own rise and set times.
 */
export function SkyCard({
  weather,
  day: today,
  now,
  live,
}: {
  weather: Weather
  day: Accessor<WeatherDay | undefined>
  now: Accessor<number>
  live: Accessor<boolean>
}) {
  const timezone = weather.forecast((value) => value?.timezone ?? "UTC")
  const format = (seconds: number, pattern: string) =>
    weatherTime(seconds, timezone.peek(), pattern)
  // Another day is drawn as at its start, before sunrise, so nothing is placed on the paths.
  const at = createComputed(() => (live() ? now() : (today()?.time ?? 0) * 1000))
  const sun = createComputed(() => sunPosition(today(), at()))
  const moon = createComputed(() => {
    const day = today()
    if (!live())
      return day?.moonrise == null && day?.moonset == null
        ? { state: "unknown" as const }
        : { state: "down" as const, rise: day?.moonrise ?? null, set: day?.moonset ?? null }
    return weather.forecast()
      ? moonPosition(weather.forecast()!.days, now())
      : { state: "unknown" as const }
  })
  const path = moon((value): MoonPath =>
    value.state === "up" ? { state: "up", progress: value.progress } : { state: value.state },
  )
  const phase = today((day) => day?.moonPhase ?? null)
  // Times on another day than the one shown say which day.
  const moment = (seconds: number | null | undefined) => {
    if (seconds == null) return "—"
    timezone()
    const day = format(seconds, "%F"),
      time = format(seconds, "%H:%M"),
      current = at() / 1000
    if (day === format(current, "%F")) return time
    if (day === format(current - 86400, "%F")) return `${time} yesterday`
    if (day === format(current + 86400, "%F")) return `${time} tomorrow`
    return format(seconds, "%a %H:%M")
  }
  const sunTime = (pick: (day: WeatherDay) => number | null) =>
    createComputed(() => {
      const state = sun().state
      return state === "polar-day" || state === "polar-night"
        ? "—"
        : moment(today() ? pick(today()!) : null)
    })
  const event = (title: string, value: Accessor<string>, align: number) => (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={2}>
      <label class="muted" xalign={align} label={title} />
      <label class="tile-detail" xalign={align} label={value} />
    </box>
  )
  return (
    <box class="weather-section sky-card" orientation={Gtk.Orientation.VERTICAL} spacing={10}>
      <box spacing={8}>
        <label class="section-title" xalign={0} hexpand label="Sun & moon" />
        <label
          class="muted"
          label={today(
            (day) =>
              `${duration(day?.daylight ?? (day?.sunrise && day.sunset ? day.sunset - day.sunrise : null))} of daylight`,
          )}
        />
      </box>
      <SkyPath day={today} moon={path} now={at} />
      <label
        class="muted"
        xalign={0}
        visible={sun((value) => value.state.startsWith("polar") || value.state === "unknown")}
        label={sun((value) =>
          value.state === "polar-day"
            ? "The sun stays above the horizon all day"
            : value.state === "polar-night"
              ? "The sun stays below the horizon all day"
              : "Sun times unavailable",
        )}
      />
      <box homogeneous>
        {event(
          "Sunrise",
          sunTime((day) => day.sunrise),
          0,
        )}
        {event(
          "Sunset",
          sunTime((day) => day.sunset),
          1,
        )}
      </box>
      <box homogeneous>
        {event(
          "Moonrise",
          createComputed(() => {
            const value = moon()
            return value.state === "unknown" ? "—" : moment(value.rise)
          }),
          0,
        )}
        {event(
          "Moonset",
          createComputed(() => {
            const value = moon()
            return value.state === "unknown" ? "—" : moment(value.set)
          }),
          1,
        )}
      </box>
      <box class="moon-phase" spacing={10} visible={phase((value) => value !== null)}>
        <MoonDisc phase={phase} south={weather.location((city) => (city?.latitude ?? 0) < 0)} />
        <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} spacing={2} hexpand>
          <label
            class="tile-detail"
            xalign={0}
            label={phase((value) => (value === null ? "" : moonPhase(value).name))}
          />
          <label
            class="muted"
            xalign={0}
            label={phase((value) =>
              value === null
                ? ""
                : `${Math.round(moonPhase(value).illumination * 100)}% illuminated`,
            )}
          />
        </box>
        <box orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} spacing={2}>
          <label class="muted" xalign={1} label="Sunshine" />
          <label
            class="tile-detail"
            xalign={1}
            label={today((day) => duration(day?.sunshine ?? null))}
          />
        </box>
      </box>
    </box>
  )
}

export function NowcastCard({
  weather,
  now,
  when,
}: {
  weather: Weather
  now: Accessor<number>
  /** Further limits when the card shows, beyond precipitation being on its way. */
  when?: Accessor<boolean>
}) {
  const quarters = createComputed(() =>
    weather.forecast() ? forecastQuarters(weather.forecast()!, now()) : [],
  )
  const wet = quarters((items) => items.some((item) => (item.precipitation ?? 0) > 0))
  const snow = quarters((items) => {
    const falling = items.filter((item) => (item.precipitation ?? 0) > 0)
    return falling.length > 0 && falling.filter(frozen).length * 2 >= falling.length
  })
  const summary = createComputed(() => {
    const items = quarters()
    if (!items.length) return ""
    const kind = snow() ? "Snow" : "Rain"
    const timezone = weather.forecast()?.timezone ?? "UTC"
    const at = (seconds: number) => weatherTime(seconds, timezone, "%H:%M")
    const falling = (index: number) => (items[index]?.precipitation ?? 0) > 0
    // Each amount fell during the quarter hour before its time.
    if (!falling(0)) {
      const start = items.findIndex((item) => (item.precipitation ?? 0) > 0)
      return start < 0 ? "" : `${kind} starting around ${at(items[start].time - 900)}`
    }
    const stop = items.findIndex((item) => !(item.precipitation ?? 0))
    return stop < 0
      ? `${kind} continuing past ${at(items.at(-1)!.time)}`
      : `${kind} stopping around ${at(items[stop].time - 900)}`
  })
  return (
    <box
      class="weather-section nowcast-card"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={10}
      visible={createComputed(() => wet() && (when?.() ?? true))}
    >
      <box spacing={8}>
        <label class="section-title" xalign={0} hexpand label={summary} />
        <label class="muted" label="Next 2 hours" />
      </box>
      <NowcastBars quarters={quarters} snow={snow} now={now} summary={summary} />
    </box>
  )
}

/** Daytime and night side by side, as split at sunrise and sunset. */
export function DayPartsCard({
  parts,
}: {
  parts: Accessor<{ daytime: DayPart | null; night: DayPart | null }>
}) {
  const part = (title: string, pick: Accessor<DayPart | null>, night: boolean) => {
    const condition = pick((value) => weatherCondition(value?.code ?? null, !night))
    return (
      <box class="day-part" orientation={Gtk.Orientation.VERTICAL} spacing={6} hexpand>
        <label class="tile-title" xalign={0} label={title} />
        <box spacing={10}>
          <image
            iconName={condition((value) => value.icon)}
            pixelSize={32}
            css={condition((value) => {
              const { color, accent } = iconColors(value.icon)
              return `color: ${color}; -gtk-icon-palette: warning ${accent};`
            })}
          />
          <box orientation={Gtk.Orientation.VERTICAL} spacing={2}>
            <label
              class="tile-value"
              xalign={0}
              label={pick((value) => temperature(night ? value?.low : value?.high))}
            />
            <label class="tile-detail" xalign={0} label={condition((value) => value.text)} />
          </box>
        </box>
        <label
          class="muted"
          xalign={0}
          wrap
          label={pick((value) =>
            [
              `${measurement(value?.chance, "%")} chance`,
              value?.precipitation ? measurement(value.precipitation, " mm", 1) : "",
              value?.snowfall ? `${measurement(value.snowfall, " cm", 1)} snow` : "",
            ]
              .filter(Boolean)
              .join(" · "),
          )}
        />
      </box>
    )
  }
  return (
    <box
      class="weather-section day-parts"
      homogeneous
      spacing={16}
      visible={parts((value) => value.daytime !== null || value.night !== null)}
    >
      {part(
        "Daytime",
        parts((value) => value.daytime),
        false,
      )}
      {part(
        "Night",
        parts((value) => value.night),
        true,
      )}
    </box>
  )
}

/** One day's totals and extremes. */
export function DayTiles({
  day,
  hours,
  air,
}: {
  day: Accessor<WeatherDay | undefined>
  hours: Accessor<WeatherHour[]>
  /** The day's highest hourly European AQI, while the air quality forecast covers it. */
  air: Accessor<number | null>
}) {
  const range = (pick: (hour: WeatherHour) => number | null) =>
    hours((list) => {
      const values = list.map(pick).filter((value): value is number => value !== null)
      return values.length ? ([Math.min(...values), Math.max(...values)] as const) : null
    })
  const humidity = range((hour) => hour.humidity)
  const wet = hours((list) => list.filter((hour) => (hour.precipitation ?? 0) >= 0.1).length)
  return (
    <box class="weather-details" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
      {row(
        <PrecipitationTile
          summary={createComputed(() => {
            const value = day()
            if (!value) return null
            const count = wet()
            return {
              amount: value.precipitation,
              chance: value.chance,
              snowfall: value.snowfall,
              period: count
                ? `Over ${count} ${count === 1 ? "hour" : "hours"}`
                : value.precipitation
                  ? "Under an hour"
                  : "Dry all day",
            }
          })}
        />,
        <WindTile
          title="Strongest wind"
          speed={day((value) => value?.wind ?? null)}
          gusts={day((value) => value?.gusts ?? null)}
          direction={day((value) => value?.windDirection ?? null)}
          note={day((value) =>
            value?.windDirection == null ? "" : `Mostly from ${windDirection(value.windDirection)}`,
          )}
        />,
      )}
      {row(
        <UvTile
          uv={day((value) => value?.uv ?? null)}
          note={day((value) => (value?.uv == null ? "" : "Highest of the day"))}
        />,
        <Tile
          title="Sunshine"
          className="sunshine-tile"
          value={day((value) =>
            value?.sunshine == null ? "—" : (value.sunshine / 3600).toFixed(1),
          )}
          unit="h"
        >
          <Meter
            fraction={day((value) =>
              value?.sunshine == null || !value.daylight ? null : value.sunshine / value.daylight,
            )}
            tint={pageColors.sun}
          />
          <label
            class="muted"
            xalign={0}
            wrap
            label={day((value) => `of ${duration(value?.daylight ?? null)} daylight`)}
          />
        </Tile>,
      )}
      {row(
        <Tile
          title="Feels like"
          className="feels-tile"
          value={day((value) =>
            value?.feelsLow == null || value.feelsHigh == null
              ? "—"
              : `${temperature(value.feelsLow)} to ${temperature(value.feelsHigh)}`,
          )}
        >
          <label
            class="muted"
            xalign={0}
            wrap
            label={day(
              (value) => `Actual ${temperature(value?.low)} to ${temperature(value?.high)}`,
            )}
          />
        </Tile>,
        <Tile
          title="Humidity"
          className="humidity-tile"
          value={humidity((value) =>
            value ? `${Math.round(value[0])}–${Math.round(value[1])}` : "—",
          )}
          unit="%"
        >
          <label class="muted" xalign={0} wrap label="Lowest to highest" />
        </Tile>,
      )}
      <AirTile index={air} note="Peak" />
    </box>
  )
}
