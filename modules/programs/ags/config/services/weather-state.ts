export type WeatherLocation = {
  id: number
  name: string
  detail: string
  latitude: number
  longitude: number
}
export type WeatherHour = {
  time: number
  temperature: number | null
  feelsLike: number | null
  humidity: number | null
  dewPoint: number | null
  /** Probability of precipitation, in percent. */
  chance: number | null
  /** Liquid-equivalent precipitation of the preceding hour, in millimetres. */
  precipitation: number | null
  /** Snowfall of the preceding hour, in centimetres. */
  snowfall: number | null
  code: number | null
  cloudCover: number | null
  pressure: number | null
  /** Metres. */
  visibility: number | null
  wind: number | null
  gusts: number | null
  windDirection: number | null
  uv: number | null
  day: boolean
}
export type WeatherDay = {
  time: number
  high: number | null
  low: number | null
  feelsHigh: number | null
  feelsLow: number | null
  code: number | null
  sunrise: number | null
  sunset: number | null
  /** Seconds. */
  daylight: number | null
  /** Seconds. */
  sunshine: number | null
  uv: number | null
  precipitation: number | null
  snowfall: number | null
  chance: number | null
  wind: number | null
  gusts: number | null
  windDirection: number | null
  moonrise: number | null
  moonset: number | null
  /** Fraction of the lunar cycle: 0 new, 0.5 full. */
  moonPhase: number | null
}
/** Precipitation in the 15 minutes before `time`. */
export type WeatherQuarter = {
  time: number
  precipitation: number | null
  snowfall: number | null
}
export type Forecast = {
  timezone: string
  current: {
    time: number
    temperature: number | null
    feelsLike: number | null
    wind: number | null
    gusts: number | null
    windDirection: number | null
    humidity: number | null
    dewPoint: number | null
    pressure: number | null
    visibility: number | null
    cloudCover: number | null
    uv: number | null
    code: number | null
    day: boolean
  }
  quarters: WeatherQuarter[]
  hours: WeatherHour[]
  days: WeatherDay[]
}

export const pollutants = [
  { key: "pm2_5", name: "PM₂.₅", label: "Fine particles" },
  { key: "pm10", name: "PM₁₀", label: "Coarse particles" },
  { key: "ozone", name: "O₃", label: "Ozone" },
  { key: "nitrogen_dioxide", name: "NO₂", label: "Nitrogen dioxide" },
  { key: "sulphur_dioxide", name: "SO₂", label: "Sulphur dioxide" },
] as const
export const pollenKinds = [
  { key: "alder", name: "Alder" },
  { key: "birch", name: "Birch" },
  { key: "grass", name: "Grass" },
  { key: "mugwort", name: "Mugwort" },
  { key: "olive", name: "Olive" },
  { key: "ragweed", name: "Ragweed" },
] as const
export type Pollutant = (typeof pollutants)[number]["key"]
export type PollenKind = (typeof pollenKinds)[number]["key"]
export type AirQuality = {
  time: number
  /** European Air Quality Index. */
  index: number | null
  pollutants: { key: Pollutant; index: number | null; concentration: number | null }[]
  pollen: { key: PollenKind; value: number | null }[]
  hours: { time: number; index: number | null }[]
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid weather response.")
  return value as Record<string, unknown>
}
const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null
const timestamp = (value: unknown) => {
  const result = number(value)
  // GTK's date formatter supports years 1–9999. Reject unusable cached instants.
  return result !== null && result >= -62135596800 && result <= 253402300799 ? result : null
}
const nonnegative = (value: unknown) => {
  const result = number(value)
  return result !== null && result >= 0 ? result : null
}
const percent = (value: unknown) => {
  const result = nonnegative(value)
  return result !== null && result <= 100 ? result : null
}
const fraction = (value: unknown) => {
  const result = nonnegative(value)
  return result !== null && result <= 1 ? result : null
}

export function weatherLocation(value: unknown): WeatherLocation {
  const data = object(value)
  const latitude = number(data.latitude),
    longitude = number(data.longitude)
  if (
    !Number.isSafeInteger(data.id) ||
    typeof data.name !== "string" ||
    !data.name ||
    latitude === null ||
    Math.abs(latitude) > 90 ||
    longitude === null ||
    Math.abs(longitude) > 180
  )
    throw new Error("Invalid weather location.")
  return {
    id: data.id as number,
    name: data.name,
    detail:
      typeof data.detail === "string"
        ? data.detail
        : [data.admin1, data.country].filter((value) => typeof value === "string").join(", "),
    latitude,
    longitude,
  }
}

export function weatherLocations(value: unknown): WeatherLocation[] {
  const results = object(value).results
  if (results === undefined) return []
  if (!Array.isArray(results)) throw new Error("Invalid location search response.")
  return results.map(weatherLocation)
}

/**
 * Reads Open-Meteo's column-oriented series into rows. Optional fields may be absent, as in
 * responses cached before they were requested, but never shorter than the time column.
 */
function rows(value: unknown, required: string[], optional: string[] = []) {
  const data = object(value)
  if (!Array.isArray(data.time) || !data.time.length) throw new Error("Missing forecast times.")
  const fields = [...required, ...optional]
  for (const field of fields)
    if (
      !(optional.includes(field) && data[field] === undefined) &&
      (!Array.isArray(data[field]) || data[field].length !== data.time.length)
    )
      throw new Error("Incomplete weather forecast.")
  return data.time.map((time, index) => {
    if (timestamp(time) === null) throw new Error("Invalid forecast time.")
    return Object.fromEntries([
      ["time", time],
      ...fields.map((field) => [field, (data[field] as unknown[] | undefined)?.[index]]),
    ]) as Record<string, unknown> & { time: number }
  })
}

function validTimezone(timezone: unknown): asserts timezone is string {
  if (typeof timezone !== "string" || !timezone) throw new Error("Invalid weather response.")
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone }).format(0)
  } catch {
    throw new Error("Invalid weather time zone.")
  }
}

/** The 15-minute nowcast is supplementary: malformed data leaves it empty, not the forecast. */
function quarters(value: unknown): WeatherQuarter[] {
  if (value === undefined) return []
  try {
    return rows(value, [], ["precipitation", "snowfall"]).map((row) => ({
      time: row.time,
      precipitation: nonnegative(row.precipitation),
      snowfall: nonnegative(row.snowfall),
    }))
  } catch {
    return []
  }
}

export function parseForecast(value: unknown): Forecast {
  const data = object(value),
    current = object(data.current)
  if (timestamp(current.time) === null) throw new Error("Invalid weather response.")
  validTimezone(data.timezone)
  return {
    timezone: data.timezone,
    current: {
      time: current.time as number,
      temperature: number(current.temperature_2m),
      feelsLike: number(current.apparent_temperature),
      wind: nonnegative(current.wind_speed_10m),
      gusts: nonnegative(current.wind_gusts_10m),
      windDirection: number(current.wind_direction_10m),
      humidity: percent(current.relative_humidity_2m),
      dewPoint: number(current.dew_point_2m),
      pressure: nonnegative(current.pressure_msl),
      visibility: nonnegative(current.visibility),
      cloudCover: percent(current.cloud_cover),
      uv: nonnegative(current.uv_index),
      code: number(current.weather_code),
      day: current.is_day !== 0,
    },
    quarters: quarters(data.minutely_15),
    hours: rows(
      data.hourly,
      ["temperature_2m", "precipitation_probability", "weather_code", "is_day"],
      [
        "apparent_temperature",
        "relative_humidity_2m",
        "dew_point_2m",
        "precipitation",
        "snowfall",
        "cloud_cover",
        "pressure_msl",
        "visibility",
        "wind_speed_10m",
        "wind_gusts_10m",
        "wind_direction_10m",
        "uv_index",
      ],
    ).map((row) => ({
      time: row.time,
      temperature: number(row.temperature_2m),
      feelsLike: number(row.apparent_temperature),
      humidity: percent(row.relative_humidity_2m),
      dewPoint: number(row.dew_point_2m),
      chance: percent(row.precipitation_probability),
      precipitation: nonnegative(row.precipitation),
      snowfall: nonnegative(row.snowfall),
      code: number(row.weather_code),
      cloudCover: percent(row.cloud_cover),
      pressure: nonnegative(row.pressure_msl),
      visibility: nonnegative(row.visibility),
      wind: nonnegative(row.wind_speed_10m),
      gusts: nonnegative(row.wind_gusts_10m),
      windDirection: number(row.wind_direction_10m),
      uv: nonnegative(row.uv_index),
      day: row.is_day !== 0,
    })),
    days: rows(
      data.daily,
      ["temperature_2m_max", "temperature_2m_min", "weather_code", "sunrise", "sunset"],
      [
        "apparent_temperature_max",
        "apparent_temperature_min",
        "daylight_duration",
        "sunshine_duration",
        "uv_index_max",
        "precipitation_sum",
        "snowfall_sum",
        "precipitation_probability_max",
        "wind_speed_10m_max",
        "wind_gusts_10m_max",
        "wind_direction_10m_dominant",
        "moonrise",
        "moonset",
        "moon_phase",
      ],
    ).map((row) => ({
      time: row.time,
      high: number(row.temperature_2m_max),
      low: number(row.temperature_2m_min),
      feelsHigh: number(row.apparent_temperature_max),
      feelsLow: number(row.apparent_temperature_min),
      code: number(row.weather_code),
      sunrise: timestamp(row.sunrise),
      sunset: timestamp(row.sunset),
      daylight: nonnegative(row.daylight_duration),
      sunshine: nonnegative(row.sunshine_duration),
      uv: nonnegative(row.uv_index_max),
      precipitation: nonnegative(row.precipitation_sum),
      snowfall: nonnegative(row.snowfall_sum),
      chance: percent(row.precipitation_probability_max),
      wind: nonnegative(row.wind_speed_10m_max),
      gusts: nonnegative(row.wind_gusts_10m_max),
      windDirection: number(row.wind_direction_10m_dominant),
      moonrise: timestamp(row.moonrise),
      moonset: timestamp(row.moonset),
      moonPhase: fraction(row.moon_phase),
    })),
  }
}

export function parseAirQuality(value: unknown): AirQuality {
  const data = object(value),
    current = object(data.current)
  if (timestamp(current.time) === null) throw new Error("Invalid air quality response.")
  return {
    time: current.time as number,
    index: nonnegative(current.european_aqi),
    pollutants: pollutants.map(({ key }) => ({
      key,
      index: nonnegative(current[`european_aqi_${key}`]),
      concentration: nonnegative(current[key]),
    })),
    pollen: pollenKinds.map(({ key }) => ({ key, value: nonnegative(current[`${key}_pollen`]) })),
    hours:
      data.hourly === undefined
        ? []
        : rows(data.hourly, ["european_aqi"]).map((row) => ({
            time: row.time,
            index: nonnegative(row.european_aqi),
          })),
  }
}

const snowCodes = [71, 73, 75, 77, 85, 86]
const rainCodes = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82]
const stormCodes = [95, 96, 97, 99]

export function weatherCondition(code: number | null, day = true) {
  if (code === 0)
    return { text: "Clear", icon: day ? "weather-clear-symbolic" : "weather-clear-night-symbolic" }
  if (code === 1 || code === 2)
    return {
      text: code === 1 ? "Mostly clear" : "Partly cloudy",
      icon: day
        ? "weather-few-clouds-two-tone-symbolic"
        : "weather-few-clouds-night-two-tone-symbolic",
    }
  if (code === 3) return { text: "Overcast", icon: "weather-overcast-symbolic" }
  if (code === 45 || code === 48) return { text: "Fog", icon: "weather-fog-symbolic" }
  if ([51, 53, 55, 56, 57].includes(code ?? -1))
    return { text: "Drizzle", icon: "weather-showers-scattered-symbolic" }
  if (rainCodes.includes(code ?? -1))
    return { text: "Rain", icon: "weather-showers-two-tone-symbolic" }
  if (snowCodes.includes(code ?? -1))
    return { text: "Snow", icon: "weather-snow-two-tone-symbolic" }
  if (stormCodes.includes(code ?? -1))
    return { text: "Thunderstorms", icon: "weather-storm-two-tone-symbolic" }
  return { text: "Conditions unavailable", icon: "weather-overcast-symbolic" }
}

export const temperature = (value: number | null | undefined) =>
  value == null ? "—" : `${Math.round(value)}°`

/**
 * Every forecast hour as the hour that starts at its time. Open-Meteo reports precipitation and its
 * probability at the end of the hour it falls in; here each hour carries what falls during it, so
 * "14:00" means 14:00–15:00 for precipitation as it does for the time of day.
 */
export function hourIntervals(forecast: Forecast): WeatherHour[] {
  const rows = forecast.hours
  return rows.map((hour, index) => {
    const next = rows[index + 1]?.time === hour.time + 3600 ? rows[index + 1] : undefined
    return {
      ...hour,
      precipitation: next?.precipitation ?? null,
      snowfall: next?.snowfall ?? null,
      chance: next?.chance ?? null,
    }
  })
}

/** Hours from the current one onwards, as `hourIntervals`. */
export function forecastHours(forecast: Forecast, now: number, count = 24): WeatherHour[] {
  // Include the current hour; compare instants, not the computer's local clock.
  return hourIntervals(forecast)
    .filter((hour) => hour.time > now / 1000 - 3600 && hour.time < now / 1000 + count * 3600)
    .slice(0, count)
}

/** When a forecast day ends: the next day's start, which DST can put 23 or 25 hours later. */
function dayEnd(forecast: Forecast, day: WeatherDay) {
  return forecast.days.find((other) => other.time > day.time)?.time ?? day.time + 86400
}

/** The hours of one forecast day, as `hourIntervals`. */
export function dayHours(forecast: Forecast, day: WeatherDay): WeatherHour[] {
  const end = dayEnd(forecast, day)
  return hourIntervals(forecast).filter((hour) => hour.time >= day.time && hour.time < end)
}

/** The forecast day containing an instant, in seconds. */
export function dayOf(forecast: Forecast, time: number) {
  return forecast.days.filter((day) => day.time <= time).at(-1)
}

export type DayPart = {
  start: number
  end: number
  /** The most severe condition, as Open-Meteo summarises whole days. */
  code: number | null
  high: number | null
  low: number | null
  precipitation: number | null
  snowfall: number | null
  chance: number | null
}

/**
 * A day split at sunrise and sunset: daytime runs from sunrise to sunset, and the night from sunset
 * to the next sunrise, past midnight. Without both sun times, as in polar day or night, there is no
 * split.
 */
export function dayParts(forecast: Forecast, day: WeatherDay) {
  if (!day.sunrise || !day.sunset || day.sunset <= day.sunrise)
    return { daytime: null, night: null }
  const next = forecast.days.find((other) => other.time > day.time)
  const morning = next?.sunrise && next.sunrise > day.sunset ? next.sunrise : day.sunset + 12 * 3600
  const hours = hourIntervals(forecast)
  const part = (start: number, end: number): DayPart | null => {
    // An hour belongs to the part that holds most of it.
    const within = hours.filter((hour) => hour.time >= start - 1800 && hour.time < end - 1800)
    if (!within.length) return null
    const values = (pick: (hour: WeatherHour) => number | null) =>
      within.map(pick).filter((value): value is number => value !== null)
    const sum = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) : null)
    const codes = values((hour) => hour.code),
      temperatures = values((hour) => hour.temperature),
      chances = values((hour) => hour.chance)
    return {
      start,
      end,
      code: codes.length ? Math.max(...codes) : null,
      high: temperatures.length ? Math.max(...temperatures) : null,
      low: temperatures.length ? Math.min(...temperatures) : null,
      precipitation: sum(values((hour) => hour.precipitation)),
      snowfall: sum(values((hour) => hour.snowfall)),
      chance: chances.length ? Math.max(...chances) : null,
    }
  }
  return { daytime: part(day.sunrise, day.sunset), night: part(day.sunset, morning) }
}

function calendarDate(timezone: string) {
  const format = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  return (seconds: number) => {
    const parts = format.formatToParts(seconds * 1000)
    return ["year", "month", "day"]
      .map((key) => parts.find((part) => part.type === key)!.value)
      .join("-")
  }
}

export function forecastDays(forecast: Forecast, now: number) {
  const date = calendarDate(forecast.timezone)
  const today = date(now / 1000)
  return forecast.days.filter((day) => date(day.time) >= today).slice(0, 7)
}

/** The forecast day that contains `now` in the location's time zone. */
export function forecastToday(forecast: Forecast, now: number) {
  const date = calendarDate(forecast.timezone)
  const today = date(now / 1000)
  return forecast.days.find((day) => date(day.time) === today)
}

/** Precipitation for the quarter hours that end after `now`, up to two hours ahead. */
export function forecastQuarters(forecast: Forecast, now: number) {
  return forecast.quarters
    .filter((quarter) => quarter.time > now / 1000 && quarter.time <= now / 1000 + 2 * 3600 + 900)
    .slice(0, 8)
}

export function sunPosition(day: WeatherDay | undefined, now: number) {
  if (day?.daylight != null && day.daylight >= 86399)
    return { state: "polar-day" as const, progress: null }
  if (day?.daylight === 0) return { state: "polar-night" as const, progress: null }
  if (!day?.sunrise || !day.sunset || day.sunset <= day.sunrise)
    return { state: "unknown" as const, progress: null }
  const time = now / 1000
  return {
    state: time >= day.sunrise && time < day.sunset ? ("day" as const) : ("night" as const),
    progress: Math.max(0, Math.min(1, (time - day.sunrise) / (day.sunset - day.sunrise))),
  }
}

/** How close `now` is to sunrise or sunset: 1 at either, fading to 0 an hour away. */
export function twilight(day: WeatherDay | undefined, now: number) {
  if (!day?.sunrise || !day.sunset || day.sunset <= day.sunrise) return 0
  const time = now / 1000
  const distance = Math.min(Math.abs(time - day.sunrise), Math.abs(time - day.sunset))
  return Math.max(0, 1 - distance / 3600)
}

/**
 * Where the moon is on its path across the sky. The moon rises about 50 minutes later each day,
 * so its rise and set often fall on different calendar days, and some days have neither.
 */
export function moonPosition(days: WeatherDay[], now: number) {
  const time = now / 1000
  const byTime = (a: number, b: number) => a - b
  const rises = days.flatMap((day) => (day.moonrise === null ? [] : [day.moonrise])).sort(byTime)
  const sets = days.flatMap((day) => (day.moonset === null ? [] : [day.moonset])).sort(byTime)
  const rise = rises.filter((value) => value <= time).at(-1)
  const set = rise === undefined ? undefined : sets.find((value) => value > rise)
  if (rise !== undefined && set !== undefined && time < set)
    return { state: "up" as const, rise, set, progress: (time - rise) / (set - rise) }
  const nextRise = rises.find((value) => value > time)
  if (nextRise === undefined) return { state: "unknown" as const }
  return {
    state: "down" as const,
    rise: nextRise,
    set: sets.find((value) => value > nextRise) ?? null,
  }
}

export function moonPhase(phase: number) {
  // About one day of the 29.5-day cycle on either side of each principal phase.
  const near = (target: number) => Math.abs(phase - target) < 0.034
  const name =
    near(0) || near(1)
      ? "New moon"
      : near(0.25)
        ? "First quarter"
        : near(0.5)
          ? "Full moon"
          : near(0.75)
            ? "Last quarter"
            : phase < 0.25
              ? "Waxing crescent"
              : phase < 0.5
                ? "Waxing gibbous"
                : phase < 0.75
                  ? "Waning gibbous"
                  : "Waning crescent"
  return { name, illumination: (1 - Math.cos(phase * 2 * Math.PI)) / 2, waxing: phase < 0.5 }
}

export function weatherDaylight(forecast: Forecast, now: number) {
  const day = forecastDays(forecast, now)[0]
  const sun = sunPosition(day && day.time <= now / 1000 ? day : undefined, now)
  return sun.state === "unknown"
    ? forecast.current.day
    : sun.state === "day" || sun.state === "polar-day"
}

export type WeatherSceneKind =
  "clear" | "partly-cloudy" | "overcast" | "fog" | "rain" | "snow" | "storm" | "unknown"

export function weatherSceneKind(code: number | null): WeatherSceneKind {
  if (code === 0) return "clear"
  if (code === 1 || code === 2) return "partly-cloudy"
  if (code === 3) return "overcast"
  if (code === 45 || code === 48) return "fog"
  if (rainCodes.includes(code ?? -1)) return "rain"
  if (snowCodes.includes(code ?? -1)) return "snow"
  if (stormCodes.includes(code ?? -1)) return "storm"
  return "unknown"
}

/** Whether precipitation is mostly snow, by liquid equivalent or, failing that, by the code. */
export function frozen(precipitation: {
  precipitation: number | null
  snowfall: number | null
  code?: number | null
}) {
  // Open-Meteo: 7 cm of snow is about 10 mm of water.
  if (precipitation.snowfall !== null && precipitation.precipitation)
    return (precipitation.snowfall * 10) / 7 >= precipitation.precipitation / 2
  return snowCodes.includes(precipitation.code ?? -1)
}

const wet = (hour: WeatherHour) => (hour.precipitation ?? 0) >= 0.1

/**
 * When precipitation starts or stops within the given hours from `forecastHours`, which begin
 * with the current one and carry what falls during each hour.
 */
export function precipitationOutlook(hours: WeatherHour[]) {
  if (!hours.some((hour) => hour.precipitation !== null)) return { kind: "unknown" as const }
  const first = hours.findIndex(wet)
  if (first < 0) return { kind: "dry" as const }
  const snow = frozen(hours[first])
  if (first > 0) return { kind: "starts" as const, time: hours[first].time, snow }
  const stop = hours.findIndex((hour) => !wet(hour))
  return stop < 0
    ? { kind: "continues" as const, snow }
    : { kind: "stops" as const, time: hours[stop].time, snow }
}

/** Change in sea-level pressure over the three hours up to `now`. */
export function pressureTendency(hours: WeatherHour[], now: number) {
  const time = now / 1000
  const latest = hours.filter((hour) => hour.time <= time && hour.pressure !== null).at(-1)
  const earlier = latest && hours.find((hour) => hour.time === latest.time - 3 * 3600)
  if (!latest || earlier?.pressure == null) return null
  const change = latest.pressure! - earlier.pressure
  return {
    change,
    trend:
      change >= 1 ? ("rising" as const) : change <= -1 ? ("falling" as const) : ("steady" as const),
  }
}

/** The first band whose exclusive upper limit exceeds `value`, or the open-ended last one. */
function band(value: number, bands: [number, string][], last: string) {
  const index = bands.findIndex(([limit]) => value < limit)
  return index < 0 ? { level: bands.length, label: last } : { level: index, label: bands[index][1] }
}

/** WHO UV index categories, applied to the index rounded to a whole number. */
export function uvLevel(uv: number) {
  return band(
    Math.round(uv),
    [
      [3, "Low"],
      [6, "Moderate"],
      [8, "High"],
      [11, "Very high"],
    ],
    "Extreme",
  )
}

/**
 * Position of a UV index along a rail of five equal bands, one per `uvLevel` category, so the
 * marker always sits in the band of the category it is labelled with.
 */
export function uvPosition(uv: number) {
  const limits = [0, 3, 6, 8, 11, 15]
  const { level } = uvLevel(uv)
  const within = (uv - limits[level]) / (limits[level + 1] - limits[level])
  return (level + Math.max(0, Math.min(1, within))) / 5
}

/** European Air Quality Index bands as published by Open-Meteo. */
export function airQualityLevel(index: number) {
  return band(
    index,
    [
      [20.5, "Good"],
      [40.5, "Fair"],
      [60.5, "Moderate"],
      [80.5, "Poor"],
      [100.5, "Very poor"],
    ],
    "Extremely poor",
  )
}

/** Beaufort scale description for a 10-metre wind speed in km/h. */
export function windDescription(speed: number) {
  return band(
    Math.round(speed),
    [
      [2, "Calm"],
      [6, "Light air"],
      [12, "Light breeze"],
      [20, "Gentle breeze"],
      [29, "Moderate breeze"],
      [39, "Fresh breeze"],
      [50, "Strong breeze"],
      [62, "Near gale"],
      [75, "Gale"],
      [89, "Strong gale"],
      [103, "Storm"],
      [118, "Violent storm"],
    ],
    "Hurricane force",
  ).label
}

export function visibilityDescription(metres: number) {
  return band(
    metres,
    [
      [1000, "Fog"],
      [4000, "Poor"],
      [10000, "Moderate"],
      [20000, "Good"],
    ],
    "Excellent",
  ).label
}

export function windDirection(degrees: number | null) {
  if (degrees === null || !Number.isFinite(degrees)) return "—"
  const points = [
    "N",
    "NNE",
    "NE",
    "ENE",
    "E",
    "ESE",
    "SE",
    "SSE",
    "S",
    "SSW",
    "SW",
    "WSW",
    "W",
    "WNW",
    "NW",
    "NNW",
  ]
  return points[Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16]
}

export type WeatherBarCue =
  | { kind: "rain" | "snow" | "feels-cold" | "feels-warm"; text: string }
  | { kind: "air" | "uv"; text: string; level: number }

/**
 * Optional secondary cue for the bar weather widget. Surfaces only actionable changes or
 * extremes, in priority order: precipitation starting or stopping within an hour, poor air
 * quality, high daytime UV, or a feels-like gap of at least 4 °C.
 */
export function weatherBarCue(
  forecast: Forecast,
  airQuality: AirQuality | null,
  now: number,
): WeatherBarCue | null {
  const quarters = forecastQuarters(forecast, now)
  const wetQuarter = (quarter: WeatherQuarter) => (quarter.precipitation ?? 0) > 0
  const mostlySnow = (items: WeatherQuarter[]) =>
    items.length > 0 && items.filter(frozen).length * 2 >= items.length
  const withinHour = (seconds: number) => {
    const minutes = Math.max(1, Math.round((seconds - now / 1000) / 60))
    return minutes <= 60 ? (minutes === 60 ? "1h" : `${minutes}m`) : null
  }
  if (quarters.length) {
    if (!wetQuarter(quarters[0])) {
      const start = quarters.findIndex(wetQuarter)
      if (start > 0) {
        const span = withinHour(quarters[start].time - 900)
        if (span) {
          const snow = mostlySnow(quarters.slice(start).filter(wetQuarter))
          return { kind: snow ? "snow" : "rain", text: `${snow ? "snow" : "rain"} ${span}` }
        }
      }
    } else {
      const stop = quarters.findIndex((quarter) => !wetQuarter(quarter))
      if (stop > 0) {
        const span = withinHour(quarters[stop].time - 900)
        if (span) {
          const snow = mostlySnow(quarters.slice(0, stop))
          return { kind: snow ? "snow" : "rain", text: `ends ${span}` }
        }
      }
    }
  }
  if (airQuality?.index != null) {
    const { level } = airQualityLevel(airQuality.index)
    if (level >= 3) return { kind: "air", text: `AQI ${Math.round(airQuality.index)}`, level }
  }
  if (forecast.current.uv != null && weatherDaylight(forecast, now)) {
    const { level } = uvLevel(forecast.current.uv)
    if (level >= 2) return { kind: "uv", text: `UV ${Math.round(forecast.current.uv)}`, level }
  }
  if (forecast.current.temperature != null && forecast.current.feelsLike != null) {
    const difference =
      Math.round(forecast.current.feelsLike) - Math.round(forecast.current.temperature)
    if (Math.abs(difference) >= 4)
      return {
        kind: difference < 0 ? "feels-cold" : "feels-warm",
        text: `feels ${temperature(forecast.current.feelsLike)}`,
      }
  }
  return null
}
