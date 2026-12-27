import { Gdk, Gtk } from "ags/gtk4"
import GObject from "gi://GObject?version=2.0"

/** The space between two tiles, which is also the space between the tiles and the local time. */
export const tileGap = 6

/** Two columns of the same width. A last tile that would be alone in its row takes all of it. */
export const TileLayout = GObject.registerClass(
  class TileLayout extends Gtk.LayoutManager {
    private rows(widget: Gtk.Widget) {
      const tiles: Gtk.Widget[] = []
      for (let tile = widget.get_first_child(); tile; tile = tile.get_next_sibling())
        if (tile.should_layout()) tiles.push(tile)
      const rows: Gtk.Widget[][] = []
      for (let index = 0; index < tiles.length; index += 2) rows.push(tiles.slice(index, index + 2))
      return rows
    }

    private columnWidth(width: number) {
      return Math.floor((width - tileGap) / 2)
    }

    private rowHeight(row: Gtk.Widget[], width: number) {
      const tileWidth = row.length === 1 ? width : this.columnWidth(width)
      return Math.max(...row.map((tile) => tile.measure(Gtk.Orientation.VERTICAL, tileWidth)[1]))
    }

    vfunc_get_request_mode() {
      return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH
    }

    vfunc_measure(
      widget: Gtk.Widget,
      orientation: Gtk.Orientation,
      forSize: number,
    ): [number, number, number, number] {
      const rows = this.rows(widget)
      if (orientation === Gtk.Orientation.HORIZONTAL) {
        const width = Math.max(
          0,
          ...rows.map((row) => {
            const tile = Math.max(...row.map((child) => child.measure(orientation, -1)[0]))
            return row.length === 1 ? tile : 2 * tile + tileGap
          }),
        )
        return [width, width, -1, -1]
      }
      const width =
        forSize < 0 ? this.vfunc_measure(widget, Gtk.Orientation.HORIZONTAL, -1)[0] : forSize
      const height = rows.reduce(
        (sum, row, index) => sum + this.rowHeight(row, width) + (index ? tileGap : 0),
        0,
      )
      return [height, height, -1, -1]
    }

    vfunc_allocate(widget: Gtk.Widget, width: number) {
      let y = 0
      for (const row of this.rows(widget)) {
        const height = this.rowHeight(row, width)
        const tileWidth = row.length === 1 ? width : this.columnWidth(width)
        row.forEach((tile, column) => {
          // The second column ends exactly at the right edge.
          const x = column ? width - tileWidth : 0
          tile.size_allocate(new Gdk.Rectangle({ x, y, width: tileWidth, height }), -1)
        })
        y += height + tileGap
      }
    }
  },
)
