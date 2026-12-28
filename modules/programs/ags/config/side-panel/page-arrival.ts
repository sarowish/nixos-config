import { Gtk } from "ags/gtk4"
import type { PageFrame } from "./panel-arrival"
import { drawStill, rect, widgetStill, type Still } from "./still"
import type { WeatherView } from "./WeatherPage"

/** Draws the parts of a page while the panel opens. */
export type PageArrival = {
  draw: (snapshot: Gtk.Snapshot, frame: PageFrame) => void
  release?: () => void
}

type DrawChild = (child: Gtk.Widget, snapshot: Gtk.Snapshot) => void

// A row or card rises this far to its place.
const partRise = 12

/** The rows come in one after another. They move as pictures, because the panel also scales them. */
export function controlsArrival(
  pages: Gtk.Widget,
  controls: Gtk.Widget,
  rows: () => Gtk.Widget[],
  drawChild: DrawChild,
): PageArrival {
  const area = rect(0, 0, pages.get_width(), pages.get_height())
  const pictures = new Map<Gtk.Widget, { still: Still | null; top: number }>()
  return {
    draw(snapshot, frame) {
      const shownRows = rows().filter((row) => row.get_mapped() && row.get_height() > 0)
      if (shownRows.some((row) => !pictures.has(row))) drawChild(controls, new Gtk.Snapshot())
      shownRows.forEach((row, index) => {
        const top = row.compute_bounds(pages)[1].get_y()
        let picture = pictures.get(row)
        if (!picture) pictures.set(row, (picture = { still: widgetStill(row, pages, area), top }))
        const shown = frame.part(index)
        // A row also moves when a notification arrives or leaves in the meantime.
        const y = top - picture.top + (1 - shown) * partRise
        drawStill(snapshot, picture.still, shown, 0, y)
      })
    },
  }
}

/** The page's texts and cards come in one after another over the sky and its moving clouds. */
export function weatherArrival(
  pages: Gtk.Widget,
  weather: WeatherView,
  drawChild: DrawChild,
): PageArrival {
  const page = rect(0, 0, pages.get_width(), weather.widget.get_height())
  const [, view] = weather.scroll.compute_bounds(pages)
  const visible = view.intersection(page)[1] ?? rect(0, 0, 0, 0)
  drawChild(weather.widget, new Gtk.Snapshot())
  weather.scene.holdClouds()
  const stills = (widgets: Gtk.Widget[], area: typeof page) =>
    widgets.map((widget) => widgetStill(widget, pages, area))
  const texts = [
    ...stills(weather.header, page),
    ...stills([...weather.details, weather.temperature], visible),
  ]
  const cards = stills(weather.cards(), visible)
  return {
    draw(snapshot, frame) {
      weather.scene.paint(snapshot, frame.entrance)
      for (const text of texts) drawStill(snapshot, text, frame.header)
      cards.forEach((card, index) => {
        const shown = frame.part(index)
        drawStill(snapshot, card, shown, 0, (1 - shown) * partRise)
      })
    },
    release: () => weather.scene.releaseClouds(),
  }
}
