import { Gtk } from "ags/gtk4"
import {
  wait,
  check,
  widgets,
  clickPopup,
  popupCard,
  popupButton,
  notify,
  type NotificationFixture,
} from "./harness"

export async function popupActions({ service, window }: NotificationFixture) {
  const invoked: { id: number; action: string }[] = []
  const invoke = service.invoke
  // Exercise the UI dispatch without launching a client or closing its card.
  service.invoke = (id, action) => {
    invoked.push({ id, action })
  }
  try {
    const plain = await notify("Click anywhere to dismiss", 0, 0, {}, [], "Plain notification")
    await wait(250)
    clickPopup(popupCard(window))
    check(
      !service.snapshot.peek().popups.some((entry) => entry.id === plain),
      "Clicking an actionless popup background must dismiss it",
    )
    await wait(250)

    const clickable = await notify("Actionful popup", 0, 0, {}, [
      "first",
      "First",
      "default",
      "Open",
      "other",
      "Other",
    ])
    await wait(250)
    const clickableCard = popupCard(window)
    const contentButton = popupButton(clickableCard, "notification-content")
    const dismissButton = popupButton(clickableCard, "notification-dismiss")
    check(dismissButton.get_mapped(), "Popups with actions must keep the dismiss button")
    clickPopup(clickableCard)
    check(
      invoked.length === 1 && invoked[0].id === clickable && invoked[0].action === "first",
      "Background clicks must invoke the first supplied action, even if default is later",
    )
    clickPopup(clickableCard, contentButton)
    contentButton.emit("clicked")
    const clickableBody = widgets(clickableCard).find((widget) =>
      widget.has_css_class("notification-body"),
    ) as Gtk.Label
    check(
      invoked.length === 2 && invoked[1].action === "first" && clickableBody.lines === 2,
      "Short content clicks must invoke the first action instead of expanding",
    )
    clickPopup(clickableCard, clickableBody)
    check(
      invoked.length === 2,
      "The body and its links must be excluded from background activation",
    )
    await notify(
      "Long actionable popup",
      clickable,
      0,
      {},
      ["first", "First"],
      "Long message content ".repeat(15),
    )
    await wait(250)
    check(
      popupButton(clickableCard, "notification-expand").get_mapped(),
      "Long content needs Show more",
    )
    contentButton.emit("clicked")
    check(
      invoked.length === 2 && Number(clickableBody.lines) === -1,
      "Content with an expansion control must still expand without invoking an action",
    )
    await notify("Actionful popup", clickable, 0, {}, [
      "second",
      "Second",
      "other",
      "Other",
      "default",
      "Open",
    ])
    await wait(250)
    clickPopup(clickableCard)
    check(
      invoked.length === 3 && invoked[2].action === "second",
      "A replacement must update which action its background invokes",
    )
    const otherButton = widgets(clickableCard).find(
      (widget) =>
        widget instanceof Gtk.Button &&
        widget.has_css_class("notification-action") &&
        widgets(widget).some((child) => child instanceof Gtk.Label && child.label === "Other"),
    ) as Gtk.Button
    clickPopup(clickableCard, otherButton)
    otherButton.emit("clicked")
    check(
      invoked.length === 4 && invoked[3].action === "other",
      "Action buttons must invoke only their own action",
    )
    clickPopup(clickableCard, dismissButton)
    dismissButton.emit("clicked")
    check(
      invoked.length === 4 &&
        !service.snapshot.peek().history.some((entry) => entry.id === clickable),
      "The dismiss button must remove the popup without invoking an action",
    )
    await wait(250)
    const changing = await notify("Actions removed", 0, 0)
    await wait(250)
    const changingCard = popupCard(window)
    await notify("Actions removed", changing, 0, {}, [], "Now dismissible by clicking")
    await wait(250)
    check(
      !popupButton(changingCard, "notification-dismiss").get_mapped(),
      "Removing actions on replacement must hide the dismiss button",
    )
    clickPopup(changingCard)
    check(
      invoked.length === 4 &&
        !service.snapshot.peek().history.some((entry) => entry.id === changing),
      "After actions are removed, background clicks must dismiss instead of invoking a stale action",
    )
  } finally {
    service.invoke = invoke
  }
}
