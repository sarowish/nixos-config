import { createComputed, createEffect, createMemo, For, onCleanup, type Accessor } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import GLib from "gi://GLib?version=2.0"
import type { Notifications } from "../services/notifications"
import type { NotificationEntry } from "../services/notification-state"
import { cardCss } from "../services/strongest-color"
import {
  appIcon,
  createCardColors,
  createPicture,
  NotificationImage,
  PopupArtwork,
} from "./NotificationArtwork"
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
  const icon = appIcon(entry)
  const picture = createPicture({ entry, notifications, size: popup ? 88 : 58 })
  const text = (
    <box orientation={Gtk.Orientation.VERTICAL} spacing={2} hexpand>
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
          {NotificationImage({ picture, size: 58 })}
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
      columnSpacing={popup ? 7 : 8}
      rowSpacing={popup ? 7 : 8}
      minChildrenPerLine={1}
      maxChildrenPerLine={3}
      visible={actions((value) => value.length > 0)}
    >
      <For each={actions}>
        {(action: NotificationEntry["actions"][number], index) => (
          <Gtk.FlowBoxChild>
            <button
              // Clicking the card of a popup does the same as its first action.
              class={index((value) =>
                popup && value === 0 ? "notification-action main" : "notification-action",
              )}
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
      halign={Gtk.Align.END}
      valign={Gtk.Align.START}
      visible={popup ? createMemo(() => actions().length > 0) : (dismissible ?? false)}
      tooltipText="Dismiss notification"
      onClicked={() => notifications.dismiss(entry.peek().id)}
    >
      <image iconName="window-close-symbolic" pixelSize={12} />
    </button>
  ) as Gtk.Button
  return { entry, message, icon, picture, toggle, actionButtons, dismiss, actions }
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
  icon,
  picture,
  toggle,
  actionButtons,
  dismiss,
}: CardContent) {
  const { expanded, setExpanded, truncated } = message
  const colors = createCardColors(icon, picture)
  const more = (
    <button
      class="notification-expand"
      halign={Gtk.Align.START}
      visible={createComputed(() => truncated() && !expanded())}
      label="Show more"
      onClicked={(button: Gtk.Button) => {
        const focused = button.is_focus()
        setExpanded(true)
        if (focused) less.grab_focus()
      }}
    />
  ) as Gtk.Button
  // Above the text, where it stays on the screen however long the text is.
  const less = (
    <button
      class="notification-collapse"
      halign={Gtk.Align.END}
      visible={createComputed(() => truncated() && expanded())}
      label="Show less"
      onClicked={(button: Gtk.Button) => {
        const focused = button.is_focus()
        setExpanded(false)
        if (focused) more.grab_focus()
      }}
    />
  ) as Gtk.Button
  createEffect(() => {
    for (const button of [more, less])
      button.update_state([Gtk.AccessibleState.EXPANDED], [expanded()])
  })
  const illustrated = createComputed(() => icon() !== null || picture() !== null)
  // Critical cards have a colour that no app can change.
  const ownColors = createComputed(() => {
    const own = colors()
    return entry().critical ? null : own
  })

  return (
    <box
      class={createComputed(() =>
        [
          "NotificationCard popup-card SoftCard",
          ownColors() && "vivid",
          entry().critical && "critical",
          !illustrated() && "text-only",
        ]
          .filter(Boolean)
          .join(" "),
      )}
      css={ownColors((value) => (value ? cardCss(value) : ""))}
    >
      <PopupArtwork entry={entry} icon={icon} picture={picture} />
      <box
        class="notification-text"
        orientation={Gtk.Orientation.VERTICAL}
        valign={Gtk.Align.CENTER}
        hexpand
      >
        {less}
        <label
          class="notification-app"
          xalign={0}
          ellipsize={Pango.EllipsizeMode.END}
          label={entry((value) => value.app)}
          visible={illustrated((value) => !value)}
        />
        {toggle}
        {more}
        {actionButtons}
      </box>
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
