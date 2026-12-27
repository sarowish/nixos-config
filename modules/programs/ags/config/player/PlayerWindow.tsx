import type { Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import type { createMpd } from "../services/mpd"
import PopupWindow, { above } from "../widgets/PopupWindow"
import Player from "./Player"

export default function PlayerWindow({
  anchor,
  mpd,
  open,
  onClose,
}: {
  anchor: Gtk.Widget
  mpd: ReturnType<typeof createMpd>
  open: Accessor<boolean>
  onClose: () => void
}) {
  return PopupWindow({
    place: above(anchor, { align: "start" }),
    child: Player({ mpd }),
    open,
    motion: "grow",
    onClose,
    name: "player",
    className: "Player",
  })
}
