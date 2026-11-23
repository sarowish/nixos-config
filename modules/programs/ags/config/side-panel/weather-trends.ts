import {
  airQualityLevel,
  frozen,
  temperature,
  uvLevel,
  weatherCondition,
  windDescription,
  windDirection,
  type AirQuality,
  type WeatherDay,
  type WeatherHour,
} from "../services/weather-state"
import { airQualityColors, iconColors, uvColors, weatherColors } from "./weather-colors"
import { measurement, weatherTime } from "./weather-format"
import type { TrendColumn, TrendMetric, TrendSeries } from "./WeatherTrend"

export type TrendContext = { timezone: string; now: number; air: AirQuality | null }

const known = (values: (number | null)[]) => values.filter((value) => value !== null) as number[]

/** A value range with room for labels, never collapsing to a single value. */
function extent(values: (number | null)[], padding = 0.12): readonly [number, number] {
  const list = known(values)
  if (!list.length) return [0, 1]
  let low = Math.min(...list),
    high = Math.max(...list)
  if (high - low < 2) {
    low -= 1
    high += 1
  }
  const pad = (high - low) * padding
  return [low - pad, high + pad]
}
/** Zero-based range for bars, with a floor so small values stay small. */
const scale = (values: (number | null)[], floor: number) =>
  [0, Math.max(floor, ...known(values)) * 1.08] as const

const amount = (value: number) =>
  value === 0 ? "" : value < 0.95 ? value.toFixed(1) : value.toFixed(value < 10 ? 1 : 0)
const percentFooter = (value: number | null) =>
  value === null || value < 10
    ? undefined
    : { text: `${Math.round(value)}%`, color: weatherColors.rain }
const chance = (value: number | null) => `${measurement(value, "%")} chance`

function snowNote(value: { snowfall: number | null }) {
  return value.snowfall ? ` (${measurement(value.snowfall, " cm", 1)} snow)` : ""
}

function hourColumns(
  hours: WeatherHour[],
  context: TrendContext,
  detail: (
    hour: WeatherHour,
  ) => Pick<TrendColumn, "footer" | "direction"> & { description: string },
): TrendColumn[] {
  const format = (time: number, pattern: string) => weatherTime(time, context.timezone, pattern)
  return hours.map((hour, index) => {
    const condition = weatherCondition(hour.code, hour.day)
    const now = hour.time <= context.now / 1000 && context.now / 1000 < hour.time + 3600
    const midnight = index > 0 && format(hour.time, "%H") === "00"
    const extra = detail(hour)
    return {
      time: hour.time,
      heading: now ? "Now" : midnight ? format(hour.time, "%a") : format(hour.time, "%H:%M"),
      boundary: midnight && !now,
      icon: { name: condition.icon, ...iconColors(condition.icon) },
      footer: extra.footer,
      direction: extra.direction,
      description: `${now ? "Now" : format(hour.time, "%a %H:%M")} · ${condition.text} · ${extra.description}`,
    }
  })
}

function dayColumns(
  days: WeatherDay[],
  context: TrendContext,
  detail: (day: WeatherDay) => Pick<TrendColumn, "footer" | "direction"> & { description: string },
): TrendColumn[] {
  const format = (time: number, pattern: string) => weatherTime(time, context.timezone, pattern)
  const today = format(context.now / 1000, "%F")
  return days.map((day) => {
    const condition = weatherCondition(day.code)
    const current = format(day.time, "%F") === today
    const extra = detail(day)
    return {
      time: day.time,
      heading: current ? "Today" : format(day.time, "%a"),
      subheading: format(day.time, "%-d %b"),
      icon: { name: condition.icon, ...iconColors(condition.icon) },
      footer: extra.footer,
      direction: extra.direction,
      description: `${current ? "Today" : format(day.time, "%A %-d %B")} · ${condition.text} · ${extra.description}`,
    }
  })
}

function line(
  values: (number | null)[],
  color: TrendSeries["color"],
  format: (value: number) => string,
  label: "above" | "below" = "above",
  dashed = false,
): TrendSeries {
  return { kind: "line", values, color, format, label, dashed }
}
function bars(
  values: (number | null)[],
  color: TrendSeries["color"],
  format: (value: number) => string,
  caps?: (number | null)[],
): TrendSeries {
  return { kind: "bars", values, color, format, label: "above", caps }
}
const uvColor = (value: number) => uvColors[uvLevel(value).level]
const airColor = (value: number) => airQualityColors[airQualityLevel(value).level]
const rounded = (value: number) => `${Math.round(value)}`

export const hourlyMetrics: TrendMetric<WeatherHour, TrendContext>[] = [
  {
    id: "temperature",
    label: "Temperature",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        footer: percentFooter(hour.chance),
        description: `${temperature(hour.temperature)}, feels like ${temperature(hour.feelsLike)} · ${chance(hour.chance)}`,
      })),
      series: [
        line(
          hours.map((hour) => hour.temperature),
          weatherColors.temperature,
          temperature,
        ),
      ],
      domain: extent(hours.map((hour) => hour.temperature)),
      backdrop: { values: hours.map((hour) => hour.chance), max: 100, color: weatherColors.rain },
    }),
  },
  {
    id: "precipitation",
    label: "Precipitation",
    build: (hours, context) => {
      const values = hours.map((hour) => hour.precipitation)
      return {
        columns: hourColumns(hours, context, (hour) => ({
          footer: percentFooter(hour.chance),
          description: `${measurement(hour.precipitation, " mm", 1)}${snowNote(hour)} · ${chance(hour.chance)}`,
        })),
        series: [
          bars(values, weatherColors.rain, amount),
          // Snow-dominated hours are drawn over the rain bars in the snow colour.
          bars(
            hours.map((hour) => (frozen(hour) ? hour.precipitation : null)),
            weatherColors.snow,
            () => "",
          ),
        ],
        domain: scale(values, 2),
      }
    },
  },
  {
    id: "wind",
    label: "Wind",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        direction: hour.wind ? hour.windDirection : null,
        description:
          hour.wind === null
            ? "Wind unavailable"
            : `${measurement(hour.wind, " km/h")} from ${windDirection(hour.windDirection)} · gusts ${measurement(hour.gusts, " km/h")} · ${windDescription(hour.wind)}`,
      })),
      series: [
        bars(
          hours.map((hour) => hour.wind),
          weatherColors.wind,
          rounded,
          hours.map((hour) => hour.gusts),
        ),
      ],
      domain: scale([...hours.map((hour) => hour.wind), ...hours.map((hour) => hour.gusts)], 20),
    }),
  },
  {
    id: "feels-like",
    label: "Feels like",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        description: `Feels like ${temperature(hour.feelsLike)} · actual ${temperature(hour.temperature)}`,
      })),
      series: [
        line(
          hours.map((hour) => hour.feelsLike),
          weatherColors.feels,
          temperature,
        ),
      ],
      domain: extent(hours.map((hour) => hour.feelsLike)),
    }),
  },
  {
    id: "uv",
    label: "UV index",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        description:
          hour.uv === null
            ? "UV index unavailable"
            : `UV index ${measurement(hour.uv, "", 1)} · ${uvLevel(hour.uv).label}`,
      })),
      series: [
        bars(
          hours.map((hour) => hour.uv),
          uvColor,
          (value) => (value < 0.5 ? "" : rounded(value)),
        ),
      ],
      domain: scale(
        hours.map((hour) => hour.uv),
        6,
      ),
    }),
  },
  {
    id: "humidity",
    label: "Humidity",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        description: `${measurement(hour.humidity, "%")} humidity · dew point ${temperature(hour.dewPoint)}`,
      })),
      series: [
        line(
          hours.map((hour) => hour.humidity),
          weatherColors.humidity,
          (value) => `${Math.round(value)}%`,
        ),
      ],
      domain: [-8, 108],
    }),
  },
  {
    id: "clouds",
    label: "Cloud cover",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        description: `${measurement(hour.cloudCover, "%")} cloud cover`,
      })),
      series: [
        bars(
          hours.map((hour) => hour.cloudCover),
          weatherColors.cloud,
          (value) => `${Math.round(value)}`,
        ),
      ],
      domain: [0, 108],
    }),
  },
  {
    id: "pressure",
    label: "Pressure",
    build: (hours, context) => ({
      columns: hourColumns(hours, context, (hour) => ({
        description: `${measurement(hour.pressure, " hPa")} at sea level`,
      })),
      series: [
        line(
          hours.map((hour) => hour.pressure),
          weatherColors.pressure,
          rounded,
        ),
      ],
      domain: extent(
        hours.map((hour) => hour.pressure),
        0.2,
      ),
    }),
  },
  {
    id: "visibility",
    label: "Visibility",
    build: (hours, context) => {
      const values = hours.map((hour) => (hour.visibility === null ? null : hour.visibility / 1000))
      return {
        columns: hourColumns(hours, context, (hour) => ({
          description: `${distance(hour.visibility)} visibility`,
        })),
        series: [
          line(values, weatherColors.visibility, (value) => value.toFixed(value < 10 ? 1 : 0)),
        ],
        domain: scale(values, 10),
      }
    },
  },
  {
    id: "air-quality",
    label: "Air quality",
    build: (hours, context) => {
      const index = new Map(context.air?.hours.map((hour) => [hour.time, hour.index]))
      const values = hours.map((hour) => index.get(hour.time) ?? null)
      return {
        columns: hourColumns(hours, context, (hour) => {
          const value = index.get(hour.time) ?? null
          return {
            description:
              value === null
                ? "Air quality unavailable"
                : `European AQI ${Math.round(value)} · ${airQualityLevel(value).label}`,
          }
        }),
        series: [bars(values, airColor, rounded)],
        domain: scale(values, 60),
      }
    },
  },
]

export const dailyMetrics: TrendMetric<WeatherDay, TrendContext>[] = [
  {
    id: "temperature",
    label: "Temperature",
    build: (days, context) => ({
      columns: dayColumns(days, context, (day) => ({
        footer: percentFooter(day.chance),
        description: `High ${temperature(day.high)} · low ${temperature(day.low)} · ${chance(day.chance)}`,
      })),
      series: [
        line(
          days.map((day) => day.high),
          weatherColors.temperature,
          temperature,
        ),
        line(
          days.map((day) => day.low),
          weatherColors.cold,
          temperature,
          "below",
          true,
        ),
      ],
      domain: extent([...days.map((day) => day.high), ...days.map((day) => day.low)], 0.05),
      backdrop: { values: days.map((day) => day.chance), max: 100, color: weatherColors.rain },
    }),
  },
  {
    id: "precipitation",
    label: "Precipitation",
    build: (days, context) => {
      const values = days.map((day) => day.precipitation)
      return {
        columns: dayColumns(days, context, (day) => ({
          footer: percentFooter(day.chance),
          description: `${measurement(day.precipitation, " mm", 1)}${snowNote(day)} · ${chance(day.chance)}`,
        })),
        series: [
          bars(values, weatherColors.rain, amount),
          bars(
            days.map((day) => (frozen(day) ? day.precipitation : null)),
            weatherColors.snow,
            () => "",
          ),
        ],
        domain: scale(values, 5),
      }
    },
  },
  {
    id: "wind",
    label: "Wind",
    build: (days, context) => ({
      columns: dayColumns(days, context, (day) => ({
        direction: day.wind ? day.windDirection : null,
        description:
          day.wind === null
            ? "Wind unavailable"
            : `Up to ${measurement(day.wind, " km/h")}, mostly from ${windDirection(day.windDirection)} · gusts ${measurement(day.gusts, " km/h")}`,
      })),
      series: [
        bars(
          days.map((day) => day.wind),
          weatherColors.wind,
          rounded,
          days.map((day) => day.gusts),
        ),
      ],
      domain: scale([...days.map((day) => day.wind), ...days.map((day) => day.gusts)], 20),
    }),
  },
  {
    id: "feels-like",
    label: "Feels like",
    build: (days, context) => ({
      columns: dayColumns(days, context, (day) => ({
        description: `Feels like up to ${temperature(day.feelsHigh)} · down to ${temperature(day.feelsLow)}`,
      })),
      series: [
        line(
          days.map((day) => day.feelsHigh),
          weatherColors.feels,
          temperature,
        ),
        line(
          days.map((day) => day.feelsLow),
          weatherColors.cold,
          temperature,
          "below",
          true,
        ),
      ],
      domain: extent(
        [...days.map((day) => day.feelsHigh), ...days.map((day) => day.feelsLow)],
        0.05,
      ),
    }),
  },
  {
    id: "uv",
    label: "UV index",
    build: (days, context) => ({
      columns: dayColumns(days, context, (day) => ({
        description:
          day.uv === null
            ? "UV index unavailable"
            : `UV index up to ${measurement(day.uv, "", 1)} · ${uvLevel(day.uv).label}`,
      })),
      series: [
        bars(
          days.map((day) => day.uv),
          uvColor,
          rounded,
        ),
      ],
      domain: scale(
        days.map((day) => day.uv),
        6,
      ),
    }),
  },
  {
    id: "sunshine",
    label: "Sunshine",
    build: (days, context) => {
      const hours = (value: number | null) => (value === null ? null : value / 3600)
      return {
        columns: dayColumns(days, context, (day) => ({
          description: `${duration(day.sunshine)} of sunshine in ${duration(day.daylight)} of daylight`,
        })),
        series: [
          bars(
            days.map((day) => hours(day.sunshine)),
            weatherColors.sun,
            (value) => (value < 0.05 ? "0h" : `${value.toFixed(value < 10 ? 1 : 0)}h`),
            days.map((day) => hours(day.daylight)),
          ),
        ],
        domain: scale(
          days.map((day) => hours(day.daylight)),
          8,
        ),
      }
    },
  },
]

export function distance(metres: number | null) {
  if (metres === null) return "—"
  const kilometres = metres / 1000
  return `${kilometres.toFixed(kilometres < 10 ? 1 : 0)} km`
}

export function duration(seconds: number | null) {
  if (seconds === null) return "—"
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
