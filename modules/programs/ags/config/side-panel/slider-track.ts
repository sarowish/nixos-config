import type { Gtk } from "ags/gtk4"

export type Color = [number, number, number, number]

/** The height of the sliders' tracks, also `$slider-height` in style.scss. */
export const trackHeight = 28
export const trackRadius = trackHeight / 2

export function color(widget: Gtk.Widget): Color {
  const value = widget.get_color()
  return [value.red, value.green, value.blue, value.alpha]
}

export const mix = (a: Color, b: Color, amount: number) =>
  a.map((value, index) => value + (b[index] - value) * amount) as Color

export const faded = ([red, green, blue, alpha]: Color, amount: number): Color => [
  red,
  green,
  blue,
  alpha * amount,
]

/** The empty part of a track: hardly visible, with a hint of the colour that fills it. */
export const trackColor = (fill: Color, foreground: Color) =>
  faded(mix(fill, foreground, 0.5), 0.14)
