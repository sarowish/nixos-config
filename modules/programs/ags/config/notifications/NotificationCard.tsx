import {
  createBinding,
  createComputed,
  createEffect,
  createMemo,
  For,
  onCleanup,
  type Accessor,
} from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import GLib from "gi://GLib?version=2.0"
import type { Notifications } from "../services/notifications"
import type { NotificationEntry } from "../services/notification-state"
import { NotificationImage, PopupArtwork } from "./NotificationArtwork"
import { createNotificationText } from "./NotificationText"

type CardProps = {
  entry: Accessor<NotificationEntry>
  notifications: Notifications
  popup?: boolean
  // Whether a message in the panel has its own dismiss button. A message that is alone in its card
  // is dismissed with the card.
  dismissible?: Accessor<boolean>
  onChanged?: () => void
}

function createCardContent({
  entry,
  notifications,
  popup = false,
  dismissible,
  onChanged,
}: CardProps) {
  const message = createNotificationText({ entry, popup, onChanged })
  const { title, body, expanded, setExpanded, truncated } = message
  const actions = createMemo(() => entry().actions)
  const timestamp = createMemo(() => entry().timestamp)
  const receivedAt = createMemo(() =>
    GLib.DateTime.new_from_unix_local(Math.floor(timestamp() / 1000)),
  )
  const picture = NotificationImage({ entry, notifications, size: popup ? 64 : 58 })
  const text = (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={popup ? 0 : 2} hexpand>
      {popup ? (
        title
      ) : (
        <box spacing={8}>
          {title}
          <label
            class="notification-entry-time"
            valign={Gtk.Align.START}
            label={receivedAt((value) => value.format("%H:%M") ?? "")}
            tooltipText={receivedAt((value) => value.format("%c") ?? "")}
          />
          <label
            class="notification-urgency"
            valign={Gtk.Align.START}
            label="Critical"
            visible={entry((value) => value.critical)}
          />
          {/* Keeps the title clear of the dismiss button, which lies over this corner. */}
          <box hexpand widthRequest={dismissible?.((value) => (value ? 20 : 0)) ?? 0} />
        </box>
      )}
      {body}
    </box>
  ) as Gtk.Box
  const toggle = (
    <button
      class="notification-content"
      hexpand
      onClicked={() => {
        const action = actions.peek()[0]
        if (!popup || truncated.peek()) setExpanded(!expanded.peek())
        else if (action) notifications.invoke(entry.peek().id, action.id)
        else notifications.dismiss(entry.peek().id)
      }}
    >
      {popup ? (
        text
      ) : (
        <box spacing={10}>
          {picture}
          {text}
        </box>
      )}
    </button>
  ) as Gtk.Button
  createEffect(() => {
    if (popup && !truncated()) toggle.reset_state(Gtk.AccessibleState.EXPANDED)
    else toggle.update_state([Gtk.AccessibleState.EXPANDED], [expanded()])
  })
  const actionButtons = (
    <Gtk.FlowBox
      class="notification-actions"
      halign={Gtk.Align.START}
      selectionMode={Gtk.SelectionMode.NONE}
      columnSpacing={popup ? 14 : 8}
      rowSpacing={popup ? 4 : 8}
      minChildrenPerLine={1}
      maxChildrenPerLine={3}
      visible={actions((value) => value.length > 0)}
    >
      <For each={actions}>
        {(action: NotificationEntry["actions"][number]) => (
          <Gtk.FlowBoxChild>
            <button
              class="notification-action"
              onClicked={() => notifications.invoke(entry.peek().id, action.id)}
            >
              <label
                wrap
                wrapMode={Pango.WrapMode.WORD_CHAR}
                maxWidthChars={24}
                label={action.label || (action.id === "default" ? "Open" : action.id)}
              />
            </button>
          </Gtk.FlowBoxChild>
        )}
      </For>
    </Gtk.FlowBox>
  ) as Gtk.FlowBox
  const dismiss = (
    <button
      class="notification-dismiss"
      halign={popup ? Gtk.Align.FILL : Gtk.Align.END}
      valign={Gtk.Align.START}
      visible={popup ? createMemo(() => actions().length > 0) : (dismissible ?? false)}
      tooltipText="Dismiss notification"
      onClicked={() => notifications.dismiss(entry.peek().id)}
    >
      <image iconName="window-close-symbolic" pixelSize={12} />
    </button>
  ) as Gtk.Button
  return { entry, message, picture, toggle, actionButtons, dismiss, actions }
}

type CardContent = ReturnType<typeof createCardContent>

function HistoryCardLayout({
  entry,
  message,
  toggle,
  actionButtons,
  dismiss,
  actions,
}: CardContent) {
  const { expanded, setExpanded, truncated } = message
  const expand = (
    <button
      class="notification-expand"
      halign={Gtk.Align.END}
      valign={Gtk.Align.CENTER}
      visible={truncated}
      label={expanded((value) => (value ? "Collapse" : "Expand"))}
      onClicked={() => setExpanded(!expanded.peek())}
    />
  ) as Gtk.Button
  createEffect(() => expand.update_state([Gtk.AccessibleState.EXPANDED], [expanded()]))
  const footer = (
    <box spacing={8} visible={createComputed(() => actions().length > 0 || truncated())}>
      <box hexpand>{actionButtons}</box>
      {expand}
    </box>
  ) as Gtk.Box

  return (
    <box
      class={entry((value) => `NotificationCard${value.critical ? " critical" : ""}`)}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
    >
      <Gtk.Overlay $={(overlay: Gtk.Overlay) => overlay.add_overlay(dismiss)}>{toggle}</Gtk.Overlay>
      {footer}
    </box>
  ) as Gtk.Box
}

function PopupCardLayout({
  entry,
  message,
  picture,
  toggle,
  actionButtons,
  dismiss,
  actions,
}: CardContent) {
  const { expanded, setExpanded, truncated } = message
  const more = (
    <button
      class="notification-expand"
      halign={Gtk.Align.END}
      valign={Gtk.Align.START}
      visible={createComputed(() => truncated() && !expanded())}
      label="Expand"
      onClicked={(button: Gtk.Button) => {
        const focused = button.is_focus()
        setExpanded(true)
        if (focused) less.grab_focus()
      }}
    />
  ) as Gtk.Button
  const less = (
    <button
      class="notification-collapse"
      halign={Gtk.Align.END}
      visible={createComputed(() => truncated() && expanded())}
      label="Collapse"
      onClicked={(button: Gtk.Button) => {
        const focused = button.is_focus()
        setExpanded(false)
        if (focused) more.grab_focus()
      }}
    />
  ) as Gtk.Button
  const artwork = PopupArtwork({ entry, picture, size: 64 }) as Gtk.Widget
  createEffect(() => {
    const alignment = expanded() ? Gtk.Align.START : Gtk.Align.CENTER
    artwork.valign = alignment
    toggle.valign = alignment
    for (const button of [more, less])
      button.update_state([Gtk.AccessibleState.EXPANDED], [expanded()])
  })
  const inset = (<box visible={createBinding(artwork, "visible")} />) as Gtk.Box
  // Share only the artwork width: the footer follows the text without changing
  // its centering or coupling wrapped text to another row's height measurement.
  const artworkColumn = new Gtk.SizeGroup({ mode: Gtk.SizeGroupMode.HORIZONTAL })
  artworkColumn.add_widget(artwork)
  artworkColumn.add_widget(inset)
  onCleanup(() => {
    artworkColumn.remove_widget(artwork)
    artworkColumn.remove_widget(inset)
  })
  const footer = (
    <box
      spacing={10}
      visible={createComputed(() => actions().length > 0 || (truncated() && !expanded()))}
    >
      {inset}
      <box spacing={14} hexpand>
        <box hexpand>{actionButtons}</box>
        {more}
      </box>
    </box>
  ) as Gtk.Box
  const content = (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={3} hexpand>
      <label
        class="notification-urgency"
        xalign={0}
        label="Critical"
        visible={entry((value) => value.critical)}
      />
      {less}
      <box orientation={Gtk.Orientation.VERTICAL} spacing={6}>
        <box spacing={10}>
          {artwork}
          {toggle}
        </box>
        {footer}
      </box>
    </box>
  ) as Gtk.Box

  return (
    <box
      class={entry((value) => `NotificationCard popup-card${value.critical ? " critical" : ""}`)}
      spacing={10}
    >
      {content}
      {dismiss}
    </box>
  ) as Gtk.Box
}

export default function NotificationCard(props: CardProps) {
  const { entry, notifications, popup = false } = props
  const content = createCardContent(props)
  const { actions } = content
  const card = popup ? PopupCardLayout(content) : HistoryCardLayout(content)
  // Gtk.Label handles links itself; no app launch is inferred from the body.
  content.message.observe(card)
  if (popup) {
    const click = new Gtk.GestureClick({
      button: Gdk.BUTTON_PRIMARY,
      propagation_phase: Gtk.PropagationPhase.BUBBLE,
    })
    click.connect("released", (_gesture, _press, x, y) => {
      if (!card.get_mapped()) return
      // Let content, links and explicit buttons handle their own clicks.
      for (
        let target = card.pick(x, y, Gtk.PickFlags.DEFAULT);
        target && target !== card;
        target = target.get_parent()
      )
        if (target instanceof Gtk.Button) return
      const action = actions.peek()[0]
      if (action) notifications.invoke(entry.peek().id, action.id)
      else notifications.dismiss(entry.peek().id)
    })
    card.add_controller(click)
    const motion = new Gtk.EventControllerMotion()
    motion.connect("enter", () => notifications.hover(entry.peek().id, true))
    motion.connect("leave", () => notifications.hover(entry.peek().id, false))
    card.add_controller(motion)
    onCleanup(() => notifications.hover(entry.peek().id, false))
  }
  return card
}
