import type { Gtk } from "ags/gtk4"
import { fromCorner, leavingMs, popupFrame, type PopupFrame } from "../widgets/popup-motion"
import { Motion } from "./Motion"
import { arrivingMs, pageFrame, type PageFrame } from "./panel-arrival"
import type { PanelPage } from "./PanelPages"

/** Opens and closes the panel, and brings in the page in it along the way. */
export class PanelEntrance {
  private page: PanelPage = "controls"
  private arrived = 0
  private left = 0
  private arriving: Motion
  private leaving: Motion
  private unmapped: number

  constructor(
    private widget: Gtk.Widget,
    private onFrame: (panel: PopupFrame, page: PageFrame | null) => void,
    onSettled: (open: boolean) => void,
  ) {
    this.arriving = new Motion(widget, (ms, done) => {
      this.arrived = ms
      this.showFrame()
      if (done) onSettled(true)
    })
    this.leaving = new Motion(widget, (ms, done) => {
      this.left = ms
      this.showFrame()
      if (!done) return
      if (ms > 0) onSettled(false)
      // Opened again while it was closing: go on from what had arrived.
      else this.arriving.run(this.arrived, arrivingMs[this.page])
    })
    this.unmapped = widget.connect("unmap", () => {
      this.stop()
      this.arrived = this.left = 0
    })
  }

  /** Shows the first moment of the opening panel. Call this before the panel is shown. */
  prepare(page: PanelPage) {
    // A panel that is still closing comes back the way it was leaving.
    if (this.arrived === 0) this.page = page
    this.showFrame()
  }

  arrive() {
    if (this.left > 0) this.leaving.turn(0)
    else this.arriving.run(this.arrived, arrivingMs[this.page])
  }

  leave() {
    this.arriving.stop()
    this.leaving.run(this.left, leavingMs)
  }

  private showFrame() {
    const complete = this.arrived >= arrivingMs[this.page]
    this.onFrame(
      popupFrame(this.arrived, this.left, fromCorner),
      complete ? null : pageFrame(this.arrived),
    )
  }

  private stop() {
    this.arriving.stop()
    this.leaving.stop()
  }

  teardown() {
    this.stop()
    this.widget.disconnect(this.unmapped)
  }
}
