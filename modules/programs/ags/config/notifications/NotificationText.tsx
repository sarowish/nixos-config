import {
  createComputed,
  createEffect,
  createMemo,
  createState,
  onCleanup,
  type Accessor,
} from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { NotificationEntry } from "../services/notification-state"
import { notificationMarkup } from "../services/notification-markup"

export function createNotificationText({
  entry,
  popup,
  onChanged,
}: {
  entry: Accessor<NotificationEntry>
  popup: boolean
  onChanged?: () => void
}) {
  const [expanded, setExpanded] = createState(false)
  const [truncated, setTruncated] = createState(false)
  if (onChanged)
    createEffect(() => {
      expanded()
      truncated()
      onChanged()
    })
  const bodyText = createMemo(() => entry().body)
  const version = createMemo(() => entry().sequence)
  const formatted = createMemo(() => notificationMarkup(bodyText()))
  // Pango's negative line limit applies per paragraph. A collapsed preview must
  // be one paragraph to stay bounded even when a sender includes many newlines.
  const preview = createMemo(() => notificationMarkup(bodyText().replace(/\r\n?|\n/g, " ")))
  if (popup)
    createEffect(() => {
      version()
      setExpanded(false)
    })
  const body = (
    <label
      class="notification-body"
      xalign={0}
      wrap
      wrapMode={Pango.WrapMode.WORD_CHAR}
      ellipsize={expanded((value) => (value ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END))}
      lines={expanded((value) => (value ? -1 : 2))}
      useMarkup
      label={createComputed(() => (!expanded() ? preview().markup : formatted().markup))}
      visible={entry((value) => Boolean(value.body))}
    />
  ) as Gtk.Label
  const title = (
    <label
      class="notification-title"
      hexpand={!popup}
      xalign={0}
      wrap
      maxWidthChars={36}
      lines={expanded((value) => (value ? -1 : 2))}
      ellipsize={expanded((value) => (value ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END))}
      wrapMode={Pango.WrapMode.WORD_CHAR}
      label={createComputed(() => {
        const summary = entry().summary
        return !expanded() ? summary.replace(/\r\n?|\n/g, " ") : summary
      })}
    />
  ) as Gtk.Label
  function observe(card: Gtk.Widget) {
    let lastTitle: Pango.Layout | undefined
    let lastBody: Pango.Layout | undefined
    let lastMeasure = ""
    function updateTruncation() {
      if (title.get_width() <= 0) return
      const titleLayout = title.get_layout()
      const bodyLayout = body.get_layout()
      const measure = [
        version.peek(),
        title.get_width(),
        body.get_width(),
        titleLayout.get_serial(),
        bodyLayout.get_serial(),
      ].join(":")
      if (lastTitle === titleLayout && lastBody === bodyLayout && lastMeasure === measure) return
      lastTitle = titleLayout
      lastBody = bodyLayout
      lastMeasure = measure
      function isLong(label: Gtk.Label, layout: Pango.Layout, value: string, markup: boolean) {
        const full = layout.copy()
        full.set_width(label.get_width() * Pango.SCALE)
        full.set_height(-1)
        full.set_ellipsize(Pango.EllipsizeMode.NONE)
        // Gtk.Label handles links, while Pango markup only needs their text.
        if (markup) full.set_markup(value.replace(/<\/?a(?:\s[^>]*)?>/g, ""), -1)
        else full.set_text(value, -1)
        return full.get_line_count() > 2
      }
      setTruncated(
        isLong(title, titleLayout, entry.peek().summary, false) ||
          (body.visible && isLong(body, bodyLayout, formatted.peek().markup, true)),
      )
    }
    // Observe completed layouts without requesting frames while the card is idle.
    let disconnectMeasure: (() => void) | undefined
    const mapped = card.connect_after("map", () => {
      disconnectMeasure?.()
      const clock = card.get_frame_clock()!
      const painted = clock.connect_after("after-paint", updateTruncation)
      disconnectMeasure = () => clock.disconnect(painted)
    })
    const unmapped = card.connect("unmap", () => {
      disconnectMeasure?.()
      disconnectMeasure = undefined
    })
    onCleanup(() => {
      card.disconnect(mapped)
      card.disconnect(unmapped)
      disconnectMeasure?.()
    })
  }
  return { title, body, expanded, setExpanded, truncated, observe }
}
