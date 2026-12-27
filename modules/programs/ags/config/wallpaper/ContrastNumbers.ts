import { Gtk } from "ags/gtk4"
import { contrastLabel, type Contrast } from "../services/wallpaper-colors"

const ratingClasses = {
  Good: "good",
  Fair: "fair",
  "Weak in places": "weak",
  Unavailable: "unavailable",
} as const

/** The class that gives a widget the colour of a contrast rating. */
export function ratingClass(sample: Contrast | undefined) {
  return ratingClasses[contrastLabel(sample)]
}

/**
 * Shows how well an accent stands out on each monitor: the lowest contrast, and how much of the
 * wallpaper behind the bar reaches 4.5:1. The numbers keep their places while they change.
 */
export function createContrastNumbers() {
  const widget = new Gtk.Grid({
    column_spacing: 8,
    row_spacing: 1,
    valign: Gtk.Align.CENTER,
    visible: false,
    css_classes: ["contrast-numbers"],
  })
  let rows: { name: Gtk.Label; ratio: Gtk.Label; share: Gtk.Label }[] = []
  let stacked = false

  function clear() {
    while (widget.get_first_child()) widget.remove(widget.get_first_child()!)
  }
  function arrange() {
    clear()
    for (const [index, { name, ratio, share }] of rows.entries()) {
      const column = stacked ? 0 : index * 3
      const row = stacked ? index : 0
      name.margin_start = !stacked && index > 0 ? 10 : 0
      for (const [offset, label] of [name, ratio, share].entries())
        widget.attach(label, column + offset, row, 1, 1)
    }
  }

  return {
    widget,
    show(samples: [output: string, sample: Contrast][]) {
      if (samples.length !== rows.length) {
        rows = samples.map(() => ({
          name: new Gtk.Label({ xalign: 0 }),
          ratio: new Gtk.Label({ xalign: 1 }),
          share: new Gtk.Label({ xalign: 1, css_classes: ["contrast-share"] }),
        }))
        arrange()
      }
      for (const [index, [output, sample]] of samples.entries()) {
        const { name, ratio, share } = rows[index]
        name.label = output
        ratio.label = `${sample.weak.toFixed(2)}:1`
        ratio.css_classes = ["contrast-ratio", ratingClass(sample)]
        share.label = `${Math.round(sample.coverage * 100)}%`
      }
      widget.visible = samples.length > 0
    },
    /** Puts each monitor on its own line, instead of all of them next to each other. */
    stack(value: boolean) {
      if (value === stacked) return
      stacked = value
      arrange()
    },
  }
}
