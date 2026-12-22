import fewClouds from "inline:./icons/weather-few-clouds-two-tone-symbolic.svg"
import fewCloudsNight from "inline:./icons/weather-few-clouds-night-two-tone-symbolic.svg"
import showers from "inline:./icons/weather-showers-two-tone-symbolic.svg"
import snow from "inline:./icons/weather-snow-two-tone-symbolic.svg"
import storm from "inline:./icons/weather-storm-two-tone-symbolic.svg"
import { bundledIcons } from "./bundled-icons"

/** Makes the two-tone weather icons available by name. */
export const registerWeatherIcons = bundledIcons("weather-icons", {
  "weather-few-clouds-two-tone-symbolic": fewClouds,
  "weather-few-clouds-night-two-tone-symbolic": fewCloudsNight,
  "weather-showers-two-tone-symbolic": showers,
  "weather-snow-two-tone-symbolic": snow,
  "weather-storm-two-tone-symbolic": storm,
})
