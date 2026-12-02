import assert from "node:assert/strict"
import test from "node:test"
import {
  airQualityLevel,
  dayHours,
  dayOf,
  dayParts,
  forecastDays,
  forecastHours,
  forecastQuarters,
  moonPhase,
  moonPosition,
  parseAirQuality,
  parseForecast,
  precipitationOutlook,
  pressureTendency,
  sunPosition,
  twilight,
  uvLevel,
  uvPosition,
  temperature,
  weatherBarCue,
  weatherCondition,
  weatherLocation,
  weatherLocations,
  weatherDaylight,
  weatherSceneKind,
  windDirection,
} from "../services/weather-state.ts"
import {
  celestialPositions,
  cloudLayerCount,
  lightningPulse,
  rainTiltDegrees,
  sceneFrameIntervalUs,
} from "../side-panel/weather-scene-math.ts"

function response() {
  return {
    timezone: "Asia/Tokyo",
    current: {
      time: 1795437000,
      temperature_2m: 12.4,
      apparent_temperature: null,
      weather_code: 0,
      is_day: 0,
      wind_speed_10m: 7,
    },
    hourly: {
      time: [1795431600, 1795435200, 1795438800],
      temperature_2m: [13, 12, null],
      precipitation_probability: [0, 10, null],
      weather_code: [0, 2, 3],
      is_day: [1, 0, 0],
    },
    daily: {
      time: [1795359600],
      temperature_2m_max: [15],
      temperature_2m_min: [8],
      weather_code: [2],
      sunrise: [1795383000],
      sunset: [1795419000],
    },
  }
}

test("weather preserves missing measurements instead of showing zero degrees or zero rain", () => {
  const forecast = parseForecast(response())
  assert.equal(forecast.current.temperature, 12.4)
  assert.equal(forecast.current.feelsLike, null)
  assert.equal(forecast.current.day, false)
  assert.equal(forecast.hours[2].chance, null)
  assert.equal(temperature(forecast.hours[2].temperature), "—")
  assert.equal(temperature(-2.3), "-2°")
  assert.equal(forecast.current.humidity, null)
  assert.equal(forecast.current.gusts, null)
  assert.equal(forecast.hours[0].precipitation, null)
  assert.equal(forecast.days[0].uv, null)
  // Forecasts cached before these measurements were requested still load.
  assert.deepEqual(forecast.quarters, [])
  assert.equal(forecast.current.pressure, null)
  assert.equal(forecast.hours[0].gusts, null)
  assert.equal(forecast.days[0].moonPhase, null)
})

test("incomplete forecast arrays and invalid timestamps cannot misalign measurements", () => {
  const missing = response()
  missing.hourly.weather_code.pop()
  assert.throws(() => parseForecast(missing), /Incomplete/)
  const invalid = response()
  invalid.daily.time[0] = null
  assert.throws(() => parseForecast(invalid), /time/)
  invalid.daily.time[0] = 1e30
  assert.throws(() => parseForecast(invalid), /time/)
  const optional = response()
  optional.hourly.precipitation = [0]
  assert.throws(() => parseForecast(optional), /Incomplete/)
  const timezone = response()
  timezone.timezone = "Not/A_Timezone"
  assert.throws(() => parseForecast(timezone), /time zone/)
})

test("detailed weather distinguishes precipitation amounts, probabilities and missing readings", () => {
  const data = response()
  Object.assign(data.current, {
    wind_gusts_10m: 18,
    wind_direction_10m: 0,
    relative_humidity_2m: 74,
  })
  data.hourly.precipitation = [0, 0.4, null]
  Object.assign(data.daily, {
    precipitation_sum: [3.2],
    precipitation_probability_max: [65],
    uv_index_max: [2.5],
    daylight_duration: [36000],
  })
  const forecast = parseForecast(data)
  assert.equal(forecast.current.gusts, 18)
  assert.equal(forecast.current.windDirection, 0)
  assert.equal(forecast.current.humidity, 74)
  assert.equal(forecast.hours[1].precipitation, 0.4)
  assert.equal(forecast.hours[1].chance, 10)
  assert.equal(forecast.hours[2].precipitation, null)
  assert.equal(forecast.days[0].precipitation, 3.2)
  assert.equal(forecast.days[0].chance, 65)
  assert.equal(forecast.days[0].uv, 2.5)
  assert.equal(forecast.days[0].daylight, 36000)
})

test("hourly forecasts use absolute instants even when the location is in another time zone", () => {
  const forecast = parseForecast(response())
  assert.deepEqual(
    forecastHours(forecast, 1795437000000).map((hour) => hour.time),
    [1795435200, 1795438800],
  )
  assert.deepEqual(forecastHours(forecast, 1795446000000), [])
  const start = 1795435200
  forecast.hours = Array.from({ length: 48 }, (_, index) => ({
    ...forecast.hours[0],
    time: start + index * 3600,
  }))
  assert.equal(forecastHours(forecast, (start + 1800) * 1000).length, 24)
  assert.equal(forecastHours(forecast, (start + 1800) * 1000).at(-1).time, start + 23 * 3600)
})

test("daily outlooks discard yesterday in the city's timezone, not the desktop's timezone", () => {
  const forecast = parseForecast(response())
  const days = ["2026-11-22T15:00:00Z", "2026-11-23T15:00:00Z", "2026-11-24T15:00:00Z"]
  forecast.days = days.map((time) => ({ ...forecast.days[0], time: Date.parse(time) / 1000 }))
  assert.deepEqual(
    forecastDays(forecast, Date.parse("2026-11-23T16:00:00Z")).map((day) => day.time),
    [Date.parse(days[1]) / 1000, Date.parse(days[2]) / 1000],
  )
})

test("the sun path handles nighttime, missing sun times and polar day/night without invented positions", () => {
  const day = { ...parseForecast(response()).days[0], sunrise: 1000, sunset: 2000, daylight: 1000 }
  assert.deepEqual(sunPosition(day, 1500000), { state: "day", progress: 0.5 })
  assert.deepEqual(sunPosition(day, 2000000), { state: "night", progress: 1 })
  assert.deepEqual(sunPosition(undefined, 1500000), { state: "unknown", progress: null })
  assert.deepEqual(sunPosition({ ...day, sunrise: null, sunset: null, daylight: 86400 }, 1500000), {
    state: "polar-day",
    progress: null,
  })
  assert.deepEqual(sunPosition({ ...day, sunrise: null, sunset: null, daylight: 0 }, 1500000), {
    state: "polar-night",
    progress: null,
  })
  const forecast = parseForecast(response())
  forecast.current.day = false
  forecast.days = [
    {
      ...day,
      time: Date.parse("2026-11-23T15:00:00Z") / 1000,
      sunrise: Date.parse("2026-11-23T21:00:00Z") / 1000,
      sunset: Date.parse("2026-11-24T08:00:00Z") / 1000,
      daylight: 39600,
    },
  ]
  assert.equal(weatherDaylight(forecast, Date.parse("2026-11-24T00:00:00Z")), true)
  forecast.current.day = true
  assert.equal(weatherDaylight(forecast, Date.parse("2026-11-24T09:00:00Z")), false)
  forecast.days[0].daylight = 86400
  assert.equal(weatherDaylight(forecast, Date.parse("2026-11-24T09:00:00Z")), true)
  forecast.days[0].time += 86400
  forecast.current.day = false
  assert.equal(weatherDaylight(forecast, Date.parse("2026-11-24T00:00:00Z")), false)
})

test("city search distinguishes identically named locations and rejects invalid coordinates", () => {
  const locations = weatherLocations({
    results: [
      {
        id: 1,
        name: "Cambridge",
        admin1: "England",
        country: "United Kingdom",
        latitude: 52.2,
        longitude: 0.12,
      },
      {
        id: 2,
        name: "Cambridge",
        admin1: "Massachusetts",
        country: "United States",
        latitude: 42.37,
        longitude: -71.11,
      },
    ],
  })
  assert.equal(locations[0].detail, "England, United Kingdom")
  assert.equal(locations[1].detail, "Massachusetts, United States")
  assert.deepEqual(weatherLocation(locations[0]), locations[0])
  assert.deepEqual(weatherLocations({}), [])
  assert.throws(() => weatherLocation({ id: 1, name: "Broken", latitude: 91, longitude: 0 }))
})

test("night conditions, frozen precipitation and storms get their appropriate presentation", () => {
  assert.equal(weatherCondition(0, false).icon, "weather-clear-night-symbolic")
  assert.equal(weatherCondition(86).text, "Snow")
  assert.equal(weatherCondition(99).text, "Thunderstorms")
  assert.equal(weatherCondition(null).text, "Conditions unavailable")
  assert.equal(weatherSceneKind(0), "clear")
  assert.equal(weatherSceneKind(2), "partly-cloudy")
  assert.equal(weatherSceneKind(65), "rain")
  assert.equal(weatherSceneKind(86), "snow")
  assert.equal(weatherSceneKind(99), "storm")
  assert.equal(weatherCondition(97).text, "Thunderstorms")
  assert.equal(weatherSceneKind(97), "storm")
  assert.equal(weatherSceneKind(null), "unknown")
  assert.equal(windDirection(0), "N")
  assert.equal(windDirection(360), "N")
  assert.equal(windDirection(22.5), "NNE")
  assert.equal(windDirection(270), "W")
  assert.equal(windDirection(null), "—")
})

const hour = (time, values = {}) => ({
  time,
  temperature: null,
  feelsLike: null,
  humidity: null,
  dewPoint: null,
  chance: null,
  precipitation: 0,
  snowfall: 0,
  code: null,
  cloudCover: null,
  pressure: null,
  visibility: null,
  wind: null,
  gusts: null,
  windDirection: null,
  uv: null,
  day: true,
  ...values,
})

test("the nowcast covers the next two hours, excluding the quarter that has already passed", () => {
  const data = response()
  const start = 1795437000
  data.minutely_15 = {
    time: Array.from({ length: 10 }, (_, index) => start + index * 900),
    precipitation: [0.4, 0.1, 0, 0.2, 0, 0, 0, 0, 0, 0.3],
    snowfall: Array(10).fill(0),
  }
  const forecast = parseForecast(data)
  const quarters = forecastQuarters(forecast, (start + 60) * 1000)
  assert.equal(quarters.length, 8)
  assert.equal(quarters[0].time, start + 900)
  assert.equal(quarters.at(-1).time, start + 8 * 900)
  // The nowcast is supplementary: malformed quarters must not discard the forecast.
  data.minutely_15.precipitation.pop()
  assert.deepEqual(parseForecast(data).quarters, [])
})

test("hours carry the precipitation that falls during them, which Open-Meteo reports an hour later", () => {
  const forecast = parseForecast(response())
  const start = 1795435200
  // Reports for start … +2 h and +4 h: the +3 h report is missing.
  forecast.hours = [
    [0, 0],
    [1, 0.4],
    [2, 1.5],
    [4, 3],
  ].map(([offset, precipitation]) =>
    hour(start + offset * 3600, { precipitation, chance: precipitation * 50 }),
  )
  const hours = forecastHours(forecast, (start + 600) * 1000, 5)
  assert.deepEqual(
    hours.map((item) => [item.time - start, item.precipitation]),
    [
      [0, 0.4],
      [3600, 1.5],
      // Without the +3 h report, what falls from +2 h is unknown rather than taken from later.
      [7200, null],
      [14400, null],
    ],
  )
  assert.equal(hours[0].chance, 20)
})

test("precipitation outlooks name the hour precipitation starts or stops", () => {
  const start = 1795435200
  const hours = (amounts, values = {}) =>
    amounts.map((precipitation, index) => hour(start + index * 3600, { precipitation, ...values }))
  assert.deepEqual(precipitationOutlook(hours([0, 0, 0])), { kind: "dry" })
  assert.deepEqual(precipitationOutlook(hours([0, 0, 1.2])), {
    kind: "starts",
    time: start + 2 * 3600,
    snow: false,
  })
  assert.deepEqual(precipitationOutlook(hours([0.5, 0.3, 0])), {
    kind: "stops",
    time: start + 2 * 3600,
    snow: false,
  })
  assert.deepEqual(precipitationOutlook(hours([0.5, 0.5], { snowfall: 0.5 })), {
    kind: "continues",
    snow: true,
  })
  assert.deepEqual(precipitationOutlook(hours([null, null])), { kind: "unknown" })
  // A trace below what the forecast resolves is not rain.
  assert.deepEqual(precipitationOutlook(hours([0.05])), { kind: "dry" })
})

test("pressure tendency compares with three hours earlier and needs that reading", () => {
  const start = 1795435200
  const hours = [1010, 1011, 1012, 1012.5].map((pressure, index) =>
    hour(start + index * 3600, { pressure }),
  )
  const now = (start + 3 * 3600 + 600) * 1000
  assert.deepEqual(pressureTendency(hours, now), { change: 2.5, trend: "rising" })
  hours[3].pressure = 1009.5
  assert.equal(pressureTendency(hours, now).trend, "steady")
  hours[3].pressure = 1008.9
  assert.equal(pressureTendency(hours, now).trend, "falling")
  hours[0].pressure = null
  assert.equal(pressureTendency(hours, now), null)
})

test("twilight peaks at sunrise and sunset and is absent at midday and in polar day or night", () => {
  const day = { ...parseForecast(response()).days[0], sunrise: 36000, sunset: 72000 }
  assert.equal(twilight(day, 36000 * 1000), 1)
  assert.equal(twilight(day, (72000 - 1800) * 1000), 0.5)
  assert.equal(twilight(day, (36000 - 1800) * 1000), 0.5)
  assert.equal(twilight(day, 54000 * 1000), 0)
  // Open-Meteo reports polar day and night with sunrise and sunset at the same instant.
  assert.equal(twilight({ ...day, sunset: 36000 }, 36000 * 1000), 0)
  assert.equal(twilight(undefined, 36000 * 1000), 0)
})

test("the moon can rise one day and set the next, and some days have no moonrise", () => {
  const day = (moonrise, moonset) => ({ ...parseForecast(response()).days[0], moonrise, moonset })
  const hourly = 3600
  // Rises at 22:00 the day before, sets at 11:00, rises again at 23:00 and sets at 12:00 the next day.
  const days = [
    day(22 * hourly, 10 * hourly),
    day(null, 35 * hourly),
    day(47 * hourly, 60 * hourly),
  ]
  assert.deepEqual(moonPosition(days, 30 * hourly * 1000), {
    state: "up",
    rise: 22 * hourly,
    set: 35 * hourly,
    progress: 8 / 13,
  })
  assert.deepEqual(moonPosition(days, 40 * hourly * 1000), {
    state: "down",
    rise: 47 * hourly,
    set: 60 * hourly,
  })
  assert.deepEqual(moonPosition(days, 70 * hourly * 1000), { state: "unknown" })
})

test("moon phases distinguish waxing from waning and name the principal phases", () => {
  assert.equal(moonPhase(0.01).name, "New moon")
  assert.equal(moonPhase(0.99).name, "New moon")
  assert.equal(moonPhase(0.12).name, "Waxing crescent")
  assert.equal(moonPhase(0.25).name, "First quarter")
  assert.equal(moonPhase(0.4).name, "Waxing gibbous")
  assert.equal(moonPhase(0.5).name, "Full moon")
  assert.equal(moonPhase(0.6).name, "Waning gibbous")
  assert.equal(moonPhase(0.75).name, "Last quarter")
  assert.equal(moonPhase(0.85).name, "Waning crescent")
  assert.equal(moonPhase(0.4).waxing, true)
  assert.equal(moonPhase(0.6).waxing, false)
  assert.equal(moonPhase(0.5).illumination, 1)
  assert.ok(Math.abs(moonPhase(0.25).illumination - 0.5) < 1e-9)
})

test("UV and air quality use the published category boundaries", () => {
  assert.deepEqual(uvLevel(2.4), { level: 0, label: "Low" })
  assert.deepEqual(uvLevel(2.5), { level: 1, label: "Moderate" })
  assert.deepEqual(uvLevel(7.4), { level: 2, label: "High" })
  assert.deepEqual(uvLevel(10.4), { level: 3, label: "Very high" })
  assert.deepEqual(uvLevel(11), { level: 4, label: "Extreme" })
  // The rail marker sits in the band its category is drawn with, though the bands are uneven.
  const band = (uv) => Math.floor(uvPosition(uv) * 5 - 1e-9)
  assert.equal(band(2.4), 0)
  assert.equal(band(5), 1)
  assert.equal(band(7.4), 2)
  assert.equal(band(10), 3)
  assert.equal(band(13), 4)
  assert.equal(uvPosition(30), 1)
  assert.equal(airQualityLevel(20).label, "Good")
  assert.equal(airQualityLevel(21).label, "Fair")
  assert.equal(airQualityLevel(60).label, "Moderate")
  assert.equal(airQualityLevel(100).label, "Very poor")
  assert.deepEqual(airQualityLevel(130), { level: 5, label: "Extremely poor" })
})

test("air quality keeps each pollutant's index with its concentration and missing pollen as missing", () => {
  const air = parseAirQuality({
    current: {
      time: 1795437000,
      european_aqi: 28,
      european_aqi_pm2_5: 26,
      pm2_5: 8,
      european_aqi_nitrogen_dioxide: 28,
      nitrogen_dioxide: 16.3,
      grass_pollen: 0,
      birch_pollen: null,
    },
    hourly: { time: [1795435200], european_aqi: [30] },
  })
  assert.equal(air.index, 28)
  assert.deepEqual(
    air.pollutants.find((item) => item.key === "pm2_5"),
    {
      key: "pm2_5",
      index: 26,
      concentration: 8,
    },
  )
  assert.deepEqual(
    air.pollutants.find((item) => item.key === "ozone"),
    {
      key: "ozone",
      index: null,
      concentration: null,
    },
  )
  assert.equal(air.pollen.find((item) => item.key === "grass").value, 0)
  assert.equal(air.pollen.find((item) => item.key === "birch").value, null)
  assert.deepEqual(air.hours, [{ time: 1795435200, index: 30 }])
  assert.throws(() => parseAirQuality({ current: { european_aqi: 5 } }), /air quality/)
})

test("a day's hours run to the next day's start, so DST days keep their 23 or 25 hours", () => {
  const forecast = parseForecast(response())
  const start = 1795392000
  const day = (offset, values = {}) => ({ ...forecast.days[0], time: start + offset, ...values })
  // A 25-hour day, as when clocks go back.
  forecast.days = [day(0), day(25 * 3600)]
  forecast.hours = Array.from({ length: 30 }, (_, index) => hour(start + index * 3600))
  assert.equal(dayHours(forecast, forecast.days[0]).length, 25)
  assert.equal(dayHours(forecast, forecast.days[1]).at(0).time, start + 25 * 3600)
  assert.equal(dayOf(forecast, start + 24.5 * 3600), forecast.days[0])
  assert.equal(dayOf(forecast, start + 25 * 3600), forecast.days[1])
  assert.equal(dayOf(forecast, start - 1), undefined)
})

test("daytime runs from sunrise to sunset and the night on to the next sunrise", () => {
  const forecast = parseForecast(response())
  const start = 1795392000,
    h = 3600
  const day = (offset, sunrise, sunset) => ({
    ...forecast.days[0],
    time: start + offset * h,
    sunrise: start + sunrise * h,
    sunset: start + sunset * h,
  })
  forecast.days = [day(0, 7, 17), day(24, 31, 41)]
  forecast.hours = Array.from({ length: 48 }, (_, index) =>
    hour(start + index * h, {
      temperature: index,
      code: index === 20 ? 61 : index === 12 ? 3 : 0,
      // Reported at the end of the hour it fell in, as Open-Meteo does.
      precipitation: index === 21 ? 2 : index === 8 ? 0.5 : 0,
    }),
  )
  const { daytime, night } = dayParts(forecast, forecast.days[0])
  assert.equal(daytime.low, 7)
  assert.equal(daytime.high, 16)
  assert.equal(daytime.code, 3)
  assert.equal(daytime.precipitation, 0.5)
  // The night crosses midnight and ends at the next day's sunrise.
  assert.equal(night.low, 17)
  assert.equal(night.high, 30)
  assert.equal(night.code, 61)
  assert.equal(night.precipitation, 2)
  // An hour belongs to the part holding most of it: after a 06:24 sunrise, 06:00–07:00 is
  // mostly daytime, and after a 06:36 one it is not.
  forecast.days[0].sunrise = start + 6.4 * h
  assert.equal(dayParts(forecast, forecast.days[0]).daytime.low, 6)
  forecast.days[0].sunrise = start + 6.6 * h
  assert.equal(dayParts(forecast, forecast.days[0]).daytime.low, 7)
  // Polar day or night has no sunrise and sunset to split at.
  assert.deepEqual(dayParts(forecast, { ...forecast.days[0], sunrise: null }), {
    daytime: null,
    night: null,
  })
})

test("bar weather cues surface only actionable nowcast, air quality, daytime UV, or feels-like extremes", () => {
  // 12:00 Asia/Tokyo, with midnight, sunrise (06:00) and sunset (16:30) on the same civil day.
  const start = Date.parse("2026-11-24T03:00:00Z") / 1000
  const make = (overrides = {}) => {
    const forecast = parseForecast(response())
    forecast.current = {
      ...forecast.current,
      temperature: 14,
      feelsLike: 12,
      uv: 4,
      day: true,
      ...overrides.current,
    }
    forecast.days = [
      {
        ...forecast.days[0],
        time: Date.parse("2026-11-23T15:00:00Z") / 1000,
        sunrise: start - 6 * 3600,
        sunset: start + 4.5 * 3600,
        daylight: 10.5 * 3600,
      },
    ]
    forecast.quarters = overrides.quarters ?? []
    return forecast
  }
  const quarter = (index, precipitation, snowfall = 0) => ({
    time: start + (index + 1) * 900,
    precipitation,
    snowfall,
  })
  const air = (index) => ({ time: start, index, pollutants: [], pollen: [], hours: [] })

  assert.equal(weatherBarCue(make(), air(45), start * 1000), null)

  // Imminent rain uses the quarter's start time (time - 900), not its end time.
  assert.deepEqual(
    weatherBarCue(make({ quarters: [quarter(0, 0), quarter(1, 0.3)] }), air(90), start * 1000),
    { kind: "rain", text: "rain 15m" },
  )
  // Frozen precipitation starting exactly an hour away formats as 1h; past an hour stays quiet.
  assert.deepEqual(
    weatherBarCue(
      make({
        quarters: [
          quarter(0, 0),
          quarter(1, 0),
          quarter(2, 0),
          quarter(3, 0),
          quarter(4, 0.4, 0.4),
        ],
      }),
      null,
      start * 1000,
    ),
    { kind: "snow", text: "snow 1h" },
  )
  assert.equal(
    weatherBarCue(
      make({
        quarters: [
          quarter(0, 0),
          quarter(1, 0),
          quarter(2, 0),
          quarter(3, 0),
          quarter(4, 0),
          quarter(5, 0.4),
        ],
      }),
      null,
      start * 1000,
    ),
    null,
  )
  // Active precipitation stopping soon reports when it ends; endless precipitation falls through.
  assert.deepEqual(
    weatherBarCue(
      make({ quarters: [quarter(0, 0.4), quarter(1, 0.2), quarter(2, 0)] }),
      null,
      start * 1000,
    ),
    { kind: "rain", text: "ends 30m" },
  )
  assert.deepEqual(
    weatherBarCue(make({ quarters: [quarter(0, 0.4), quarter(1, 0.4)] }), air(72), start * 1000),
    { kind: "air", text: "AQI 72", level: 3 },
  )

  // Priority: Poor+ AQI > High+ daytime UV > >= 4 °C rounded feels-like gap.
  assert.deepEqual(
    weatherBarCue(make({ current: { uv: 8, feelsLike: 8 } }), air(72), start * 1000),
    {
      kind: "air",
      text: "AQI 72",
      level: 3,
    },
  )
  assert.deepEqual(
    weatherBarCue(make({ current: { uv: 7.4, feelsLike: 8 } }), air(55), start * 1000),
    {
      kind: "uv",
      text: "UV 7",
      level: 2,
    },
  )
  // Stale daytime UV must not surface after sunset.
  assert.deepEqual(
    weatherBarCue(make({ current: { uv: 8, feelsLike: 10 } }), null, (start + 6 * 3600) * 1000),
    { kind: "feels-cold", text: "feels 10°" },
  )
  // Feels-like compares rounded temperatures so 14.4° vs 10.6° (14° vs 11°) stays quiet.
  assert.equal(
    weatherBarCue(make({ current: { temperature: 14.4, feelsLike: 10.6 } }), null, start * 1000),
    null,
  )
  assert.deepEqual(
    weatherBarCue(make({ current: { temperature: 28, feelsLike: 32 } }), null, start * 1000),
    { kind: "feels-warm", text: "feels 32°" },
  )
})

test("weather scene separates daytime sun and moon when their arcs coincide", () => {
  const width = 400
  const coinciding = celestialPositions(width, 0.5, 0.52)
  assert.ok(coinciding.sun && coinciding.moon)
  assert.ok(coinciding.sun.x >= width * 0.64, "Sun should stay clear of the left-aligned hero text")
  const gap = Math.hypot(coinciding.moon.x - coinciding.sun.x, coinciding.moon.y - coinciding.sun.y)
  assert.ok(gap >= 78, `Coinciding sun and moon should not overlap (gap=${gap})`)
  assert.ok(coinciding.moon.y >= 100, "Offset moon must remain below the header")

  const apart = celestialPositions(width, 0.1, 0.9)
  assert.ok(apart.sun && apart.moon)
  assert.ok(Math.hypot(apart.moon.x - apart.sun.x, apart.moon.y - apart.sun.y) >= 70)
})

test("weather scene aligns rain tilt with wind velocity, varies lightning strikes and throttles static skies", () => {
  assert.ok(rainTiltDegrees(46, 290) < rainTiltDegrees(76, 290))
  assert.ok(Math.abs(rainTiltDegrees(100, 100) - 45) < 1e-6)
  assert.equal(rainTiltDegrees(50, 0), 0)

  const quiet = lightningPulse(1)
  const primary = lightningPulse(3.68)
  const secondary = lightningPulse(3.96)
  const nextStrike = lightningPulse(14.68)
  assert.equal(quiet.intensity, 0)
  assert.ok(primary.intensity > 0.8)
  assert.ok(secondary.intensity > 0.5 && secondary.intensity < primary.intensity)
  assert.notEqual(primary.seed, nextStrike.seed)

  assert.equal(cloudLayerCount("clear", 0), 0)
  assert.ok(cloudLayerCount("partly-cloudy", 0.5) >= 4)
  assert.equal(cloudLayerCount("overcast", 0.95), 7)

  // Clear cloudless skies throttle to 10 fps, while transitions and active weather run at 30 fps.
  assert.equal(sceneFrameIntervalUs("clear", 0, false, false), 100_000)
  assert.equal(sceneFrameIntervalUs("clear", 0, false, true), 33_333)
  assert.equal(sceneFrameIntervalUs("partly-cloudy", 0.5, false, false), 33_333)
  assert.equal(sceneFrameIntervalUs("overcast", 0.9, true, false), null)
  assert.equal(sceneFrameIntervalUs("unknown", 0, false, false), null)
})
