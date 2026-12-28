import { Gtk } from "ags/gtk4"
import { wait, check, widgets, popupButton, notify, type NotificationFixture } from "./harness"

export async function historyControls({ service, historyWindow }: NotificationFixture) {
  const invoked: { id: number; action: string }[] = []
  const invoke = service.invoke
  // Exercise the UI dispatch without launching a client or closing its card.
  service.invoke = (id, action) => {
    invoked.push({ id, action })
  }
  try {
    historyWindow.present()
    const historyId = await notify(
      "History controls",
      0,
      0,
      {},
      ["open", "Open message"],
      "Short message",
    )
    await wait(250)
    const historyCard = widgets(historyWindow).find(
      (widget) =>
        widget.has_css_class("NotificationCard") &&
        widgets(widget).some(
          (child) =>
            child instanceof Gtk.Label &&
            child.has_css_class("notification-title") &&
            child.label === "History controls",
        ),
    )!
    check(historyCard, "The panel must contain the new history entry")
    const historyActions = widgets(historyCard).find((widget) =>
      widget.has_css_class("notification-actions"),
    )!
    const historyBody = widgets(historyCard).find((widget) =>
      widget.has_css_class("notification-body"),
    ) as Gtk.Label
    const historyExpand = popupButton(historyCard, "notification-expand")
    const beforeHistoryActions = invoked.length
    check(
      historyActions.get_mapped() && historyBody.lines === 2,
      "History actions must be visible before expanding the message",
    )
    check(!historyExpand.get_mapped(), "Short history entries must not offer unnecessary expansion")
    popupButton(historyCard, "notification-action").emit("clicked")
    check(
      invoked.length === beforeHistoryActions + 1 &&
        invoked.at(-1)?.id === historyId &&
        invoked.at(-1)?.action === "open",
      "A history action must invoke directly without expanding the message",
    )
    await notify(
      "History controls",
      historyId,
      0,
      {},
      ["open", "Open message details", "read", "Mark as read"],
      "A separate paragraph\n".repeat(8),
    )
    await wait(250)
    check(
      historyBody.get_layout().get_line_count() <= 2 &&
        historyExpand.get_mapped() &&
        historyExpand.label === "Expand",
      "Multiline history entries must stay compact and visibly offer expansion",
    )
    const [, historyActionBounds] = historyActions.compute_bounds(historyCard)
    const [, historyExpandBounds] = historyExpand.compute_bounds(historyCard)
    check(
      historyActionBounds.get_x() + historyActionBounds.get_width() <=
        historyExpandBounds.get_x() &&
        historyExpandBounds.get_x() + historyExpandBounds.get_width() <= historyCard.get_width(),
      "Wrapped history actions and expansion must fit beside each other without overlap",
    )
    historyExpand.emit("clicked")
    await wait(100)
    check(
      Number(historyBody.lines) === -1 &&
        historyBody.label.includes("\n") &&
        historyExpand.label === "Collapse" &&
        historyActions.get_mapped(),
      "History expansion must reveal original paragraphs while retaining actions and Collapse",
    )
    historyExpand.emit("clicked")
    await wait(100)
    check(
      Number(historyBody.lines) === 2 &&
        historyExpand.label === "Expand" &&
        historyActions.get_mapped(),
      "Collapsing history text must leave its actions visible",
    )
    const historyText = popupButton(historyCard, "notification-content")
    historyText.emit("clicked")
    check(
      Number(historyBody.lines) === -1 && historyExpand.label === "Collapse",
      "Clicking history text must still synchronize its expansion control",
    )
    historyText.emit("clicked")
    await notify("History controls", historyId, 0, {}, [], "Short replacement")
    await wait(250)
    check(
      !historyExpand.get_mapped() && !historyActions.get_mapped(),
      "Short replacements without actions must remove the history footer controls",
    )
    const tile = widgets(historyWindow).find((widget) =>
      widget.has_css_class("notification-group-icon"),
    )!
    check(
      tile.get_mapped() && tile.get_width() === tile.get_height(),
      `An app's icon must sit on a square tile: ${tile.get_width()}x${tile.get_height()}`,
    )
    await notify("History controls", historyId, 0, {}, [], "Without an icon", "")
    await wait(250)
    check(!tile.get_mapped(), "An app without an icon must not leave an empty tile")
    await notify(
      "History controls",
      historyId,
      0,
      {},
      [],
      "Long history without actions ".repeat(15),
    )
    await wait(250)
    check(
      historyExpand.get_mapped() && !historyActions.get_mapped(),
      "Long history entries without actions must still offer expansion",
    )
    historyExpand.emit("clicked")
    check(
      Number(historyBody.lines) === -1 &&
        service.snapshot.peek().history.some((entry) => entry.id === historyId) &&
        invoked.length === beforeHistoryActions + 1,
      "Actionless history expansion must neither dismiss nor invoke the notification",
    )
    popupButton(historyCard, "notification-dismiss").emit("clicked")
  } finally {
    service.invoke = invoke
  }
}
