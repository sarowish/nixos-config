import { Gtk, type Gdk } from "ags/gtk4"
import Graphene from "gi://Graphene?version=1.0"
import Gsk from "gi://Gsk?version=4.0"

/** A picture of something that is expensive to draw, to move or fade it cheaply. */
export type Still = { texture: Gdk.Texture; bounds: Graphene.Rect }

export const rect = (x: number, y: number, width: number, height: number) =>
  new Graphene.Rect().init(x, y, width, height)
export const point = (x: number, y: number) => new Graphene.Point().init(x, y)

/** Renders a node with the window's renderer, limited to `area`. */
export function renderStill(
  widget: Gtk.Widget,
  node: Gsk.RenderNode | null,
  area: Graphene.Rect,
): Still | null {
  const native = widget.get_native()
  const surface = native?.get_surface()
  const renderer = native?.get_renderer()
  if (!node || !surface || !renderer) return null
  const [visible, inside] = node.get_bounds().intersection(area)
  if (!visible || !inside) return null
  const bounds = inside.round_extents()
  const scale = surface.get_scale()
  const scaled = Gsk.TransformNode.new(node, new Gsk.Transform().scale(scale, scale)!)
  const texture = renderer.render_texture(
    scaled,
    rect(
      bounds.get_x() * scale,
      bounds.get_y() * scale,
      bounds.get_width() * scale,
      bounds.get_height() * scale,
    ),
  )
  return { texture, bounds }
}

/**
 * A picture of a widget as it was last drawn, positioned relative to `ancestor`. Parts outside
 * `area` are left out.
 */
export function widgetStill(widget: Gtk.Widget, ancestor: Gtk.Widget, area: Graphene.Rect) {
  if (!widget.get_mapped()) return null
  const [placed, bounds] = widget.compute_bounds(ancestor)
  if (!placed) return null
  const snapshot = new Gtk.Snapshot()
  snapshot.translate(point(bounds.get_x(), bounds.get_y()))
  new Gtk.WidgetPaintable({ widget })
    .get_current_image()
    .snapshot(snapshot, bounds.get_width(), bounds.get_height())
  return renderStill(widget, snapshot.to_node(), area)
}

export function drawStill(snapshot: Gtk.Snapshot, still: Still | null, opacity = 1, x = 0, y = 0) {
  if (!still || opacity <= 0) return
  snapshot.save()
  snapshot.translate(point(x, y))
  if (opacity < 1) snapshot.push_opacity(opacity)
  snapshot.append_texture(still.texture, still.bounds)
  if (opacity < 1) snapshot.pop()
  snapshot.restore()
}
