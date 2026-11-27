import GLib from "gi://GLib?version=2.0"
import { Gtk } from "ags/gtk4"
import {
  wait,
  check,
  widgets,
  popupCard,
  blurCount,
  notify,
  closeNotification,
  type NotificationFixture,
} from "./harness"

export async function replacement({ service, window }: NotificationFixture) {
  // Discord shows a new notification and closes its previous ID, instead
  // of updating that ID. Exercise both orders, including the delayed
  // arrival observed in Vesktop after the old card has begun fading.
  for (const { closeFirst, delay } of [
    { closeFirst: false, delay: 0 },
    { closeFirst: true, delay: 0 },
    { closeFirst: true, delay: 85 },
  ]) {
    const keeper = await notify("Unrelated notification", 0, 0)
    await wait(250)
    const keeperCard = popupCard(window)
    const older = await notify(
      "Previous conversation message",
      0,
      0,
      {},
      // Wrapped actions keep this card taller than its successor even when
      // the thumbnail determines the compact text row's minimum height.
      closeFirst
        ? ["default", "Open", "reply", "Reply", "read", "Mark as read", "mute", "Mute"]
        : ["default", "Open"],
      closeFirst
        ? "Older content with enough words to fill the compact preview. ".repeat(8)
        : "Message",
    )
    await wait(250)
    const outgoing = popupCard(window)
    const [, original] = outgoing.compute_bounds(window)
    const [, keeperBounds] = keeperCard.compute_bounds(window)
    const originalHeight = window.get_height()
    let shifted = false
    let grew = false
    let movedSibling = false
    const observe = window.add_tick_callback(() => {
      grew ||= window.get_height() > originalHeight
      const [, sibling] = keeperCard.compute_bounds(window)
      movedSibling ||= sibling.get_y() !== keeperBounds.get_y()
      if (outgoing.get_mapped()) {
        const [placed, position] = outgoing.compute_bounds(window)
        if (placed && position.get_y() !== original.get_y()) shifted = true
      }
      return GLib.SOURCE_CONTINUE
    })
    const closeOld = () => closeNotification(older)
    if (closeFirst) {
      await closeOld()
      if (delay) await wait(delay)
    }
    const newer = await notify(
      "Next conversation message",
      0,
      0,
      {},
      ["default", "Open"],
      "Message",
    )
    if (!closeFirst) await closeOld()
    await wait(60)
    window.remove_tick_callback(observe)
    const incoming = popupCard(window)
    const entering = incoming.get_ancestor(Gtk.Revealer.$gtype) as Gtk.Revealer
    const [, incomingBounds] = incoming.compute_bounds(window)
    check(
      entering.reveal_child && !entering.child_revealed,
      "The incoming card must fade in while the outgoing snapshot fades out",
    )
    check(!shifted, "A closing popup must never be pushed down by its successor")
    check(!grew && !movedSibling, "Crossfading must not make extra room or displace another popup")
    check(
      incomingBounds.get_y() === original.get_y() && window.get_height() === originalHeight,
      "Back-to-back close and create must reuse one visual slot without growing the stack",
    )
    check(
      blurCount(window) === 2 &&
        widgets(window).some(
          (widget) => widget instanceof Gtk.Picture && widget.get_mapped() && widget.paintable,
        ),
      "The outgoing snapshot must crossfade over the incoming card without an extra blur",
    )
    check(
      !service.snapshot.peek().history.some((entry) => entry.id === older),
      "Visual replacement must still honor the client's close request",
    )
    await wait(220)
    check(
      !widgets(window).some(
        (widget) => widget instanceof Gtk.Picture && widget.get_mapped() && widget.paintable,
      ),
      "The outgoing frame must disappear after the crossfade",
    )
    if (closeFirst)
      check(
        window.get_height() < originalHeight,
        "A taller outgoing frame must release its space after fading",
      )
    service.dismiss(newer)
    service.dismiss(keeper)
    await wait(250)
  }
}
