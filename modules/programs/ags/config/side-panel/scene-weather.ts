import {
  dayOf,
  forecastHours,
  forecastToday,
  hourIntervals,
  moonPosition,
  sunPosition,
  twilight,
  weatherDaylight,
  type Forecast,
  type WeatherDay,
  type WeatherHour,
} from "../services/weather-state"
import type { SceneWeather } from "./sky"

function celestial(forecast: Forecast, south: boolean, day: WeatherDay | undefined, time: number) {
  const sun = sunPosition(day, time)
  const moon = moonPosition(forecast.days, time)
  return {
    sun: sun.state === "day" ? sun.progress : sun.state === "polar-day" ? 0.5 : null,
    twilight: twilight(day, time),
    moon: moon.state === "up" ? moon.progress : null,
    phase: day?.moonPhase ?? null,
    south,
  }
}

/** The weather at this moment. `south` is for places south of the equator. */
export function currentScene(forecast: Forecast, south: boolean, now: number): SceneWeather {
  const { code, wind, cloudCover } = forecast.current
  const hours = forecastHours(forecast, now, 3)
  const chances = hours.flatMap(({ chance }) => (chance === null ? [] : [chance]))
  return {
    code,
    day: weatherDaylight(forecast, now),
    wind,
    cloudCover,
    chance: chances.length ? Math.max(...chances) : null,
    intensity: hours[0]?.precipitation ?? null,
    ...celestial(forecast, south, forecastToday(forecast, now), now),
  }
}

export function hourScene(forecast: Forecast, south: boolean, hour: WeatherHour): SceneWeather {
  return {
    code: hour.code,
    day: hour.day,
    wind: hour.wind,
    cloudCover: hour.cloudCover,
    chance: hour.chance,
    intensity: hour.precipitation,
    ...celestial(forecast, south, dayOf(forecast, hour.time), hour.time * 1000),
  }
}

/** The weather of a whole day, with the sky around midday. */
export function dayScene(forecast: Forecast, south: boolean, day: WeatherDay): SceneWeather {
  const midday =
    day.sunrise && day.sunset && day.sunset > day.sunrise
      ? (day.sunrise + day.sunset) / 2
      : day.time + 12 * 3600
  const near = hourIntervals(forecast).reduce<WeatherHour | undefined>(
    (best, hour) =>
      !best || Math.abs(hour.time - midday) < Math.abs(best.time - midday) ? hour : best,
    undefined,
  )
  return {
    code: day.code,
    day: near?.day ?? true,
    wind: near?.wind ?? null,
    cloudCover: near?.cloudCover ?? null,
    chance: day.chance,
    intensity: near?.precipitation ?? null,
    ...celestial(forecast, south, day, midday * 1000),
  }
}
