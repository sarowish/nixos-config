export type Coordinates = { latitude: number; longitude: number }

const radians = Math.PI / 180
// The sun rises and sets with its centre this far below the horizon, because of its own size and
// the refraction of the air.
const horizon = Math.sin(-0.833 * radians)

/**
 * The height of the sun at a place during one day, as a function of the minutes since midnight. It
 * is above 0 while the sun is up. The full range is -2 to 2, since it's a sine measured from the
 * horizon.
 *
 * Uses NOAA's solar equations (https://gml.noaa.gov/grad/solcalc/calcdetails.html) once for the
 * day's solar noon, which puts sunrise and sunset within a minute up to 60 degrees of latitude.
 */
export function sunHeight(
  { latitude, longitude }: Coordinates,
  date: { year: number; month: number; day: number },
  utcOffsetMinutes: number,
) {
  const noonUtc = Date.UTC(date.year, date.month - 1, date.day, 12) / 86_400_000
  const julianDay = noonUtc + 2_440_587.5 - longitude / 360
  const century = (julianDay - 2_451_545) / 36_525
  const meanLongitude = (280.46646 + century * (36_000.76983 + century * 0.0003032)) * radians
  const anomaly = (357.52911 + century * 35_999.05029) * radians
  const eccentricity = 0.016708634 - century * 0.000042037
  const center =
    Math.sin(anomaly) * 1.914602 +
    Math.sin(2 * anomaly) * 0.019993 +
    Math.sin(3 * anomaly) * 0.000289
  const node = (125.04 - 1934.136 * century) * radians
  const apparentLongitude = meanLongitude + (center - 0.00569 - 0.00478 * Math.sin(node)) * radians
  const obliquity = (23.4393 - 0.013 * century + 0.00256 * Math.cos(node)) * radians
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongitude))
  const y = Math.tan(obliquity / 2) ** 2
  // How far a sundial is ahead of a clock.
  const equationOfTime =
    (4 / radians) *
    (y * Math.sin(2 * meanLongitude) -
      2 * eccentricity * Math.sin(anomaly) +
      4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * meanLongitude) -
      0.5 * y * y * Math.sin(4 * meanLongitude) -
      1.25 * eccentricity * eccentricity * Math.sin(2 * anomaly))
  const solarNoon = 720 - 4 * longitude - equationOfTime + utcOffsetMinutes

  const middle = Math.sin(latitude * radians) * Math.sin(declination) - horizon
  const swing = Math.cos(latitude * radians) * Math.cos(declination)
  return (minute: number) => middle + swing * Math.cos(((minute - solarNoon) / 1440) * 2 * Math.PI)
}
