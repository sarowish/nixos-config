import { Gtk } from "ags/gtk4"
import type { PanelFrame } from "./panel-arrival"
import { drawStill, point, rect, renderStill, widgetStill, type Still } from "./still"
import type { WeatherView } from "./WeatherPage"
import { arrived } from "./WeatherScene"

/** Draws the parts of a page while the panel opens or closes. */
export type PageArrival = {
  draw: (snapshot: Gtk.Snapshot, frame: PanelFrame) => void
  release?: () => void
}

type DrawChild = (child: Gtk.Widget, snapshot: Gtk.Snapshot) => void

// A row rises this far when it arrives and sinks this far when the panel closes.
const rowRise = 12
const rowSink = 6
// A card comes in this far from the right, in addition to the shift of all contents.
const cardDrift = 22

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
        const y = top - picture.top + (1 - shown) * rowRise + (1 - frame.contents) * rowSink
        drawStill(snapshot, picture.still, shown * frame.contents, frame.shift, y)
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
      for (const text of texts)
        drawStill(snapshot, text, frame.header * frame.contents, frame.shift)
      cards.forEach((card, index) => {
        const shown = frame.part(index)
        const x = frame.shift + (1 - shown) * cardDrift
        drawStill(snapshot, card, shown * frame.contents, x)
      })
    },
    release: () => weather.scene.releaseClouds(),
  }
}

/** The open page leaves as one picture over the sky, which is quicker to prepare than its parts. */
export function weatherDeparture(
  pages: Gtk.Widget,
  weather: WeatherView,
  drawChild: DrawChild,
): PageArrival {
  const page = rect(0, 0, pages.get_width(), weather.widget.get_height())
  drawChild(weather.widget, new Gtk.Snapshot())
  const sky = new Gtk.Snapshot()
  weather.scene.paint(sky, arrived)
  const behind: Still | null = renderStill(pages, sky.to_node(), page)
  const contents = widgetStill(weather.content, pages, page)
  return {
    draw(snapshot, frame) {
      drawStill(snapshot, behind)
      drawStill(snapshot, contents, frame.contents, frame.shift)
    },
  }
}
