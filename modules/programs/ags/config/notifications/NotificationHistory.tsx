import { createComputed, createEffect, createMemo, createState, For, This } from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { Notifications } from "../services/notifications"
import { notificationGroups } from "../services/notification-state"
import NotificationCard from "./NotificationCard"
import { AppIcon } from "./NotificationArtwork"
import { repaintOnChange } from "../widgets/repaint"

const collapsedCount = 3

function HistoryGroup({
  groupKey,
  notifications,
  onChanged,
}: {
  groupKey: string
  notifications: Notifications
  onChanged: () => void
}) {
  const [expanded, setExpanded] = createState(false)
  createEffect(() => {
    expanded()
    onChanged()
  })
  const entries = createComputed(
    () =>
      notificationGroups(notifications.snapshot().history).find((group) => group.key === groupKey)
        ?.entries ?? [],
  )
  const first = entries.peek()[0]
  const latest = createComputed(() => entries()[0] ?? first)
  const several = createMemo(() => entries().length > 1)
  const hidden = createMemo(() => Math.max(0, entries().length - collapsedCount))
  const visible = createMemo(
    () =>
      entries()
        .slice(0, expanded() ? undefined : collapsedCount)
        .map((entry) => entry.id),
    {
      equals: (previous, next) =>
        previous.length === next.length && previous.every((id, index) => id === next[index]),
    },
  )
  const clear = () => notifications.clear(groupKey)
  return (
    <box class="notification-group" orientation={Gtk.Orientation.VERTICAL} spacing={8}>
      <box class="notification-group-header" spacing={8}>
        <AppIcon entry={latest} size={16} />
        <label
          class="notification-app-name"
          label={latest((value) => value.app)}
          tooltipText={latest((value) => value.app)}
          ellipsize={Pango.EllipsizeMode.END}
          xalign={0}
          hexpand
        />
        <button class="notification-clear" label="Clear" visible={several} onClicked={clear} />
        <button
          class="close-button"
          tooltipText="Dismiss notification"
          visible={several((value) => !value)}
          onClicked={clear}
        >
          <image iconName="window-close-symbolic" pixelSize={12} />
        </button>
      </box>
      <box orientation={Gtk.Orientation.VERTICAL} spacing={8}>
        <For each={visible}>
          {(id) => {
            const initial = entries.peek().find((entry) => entry.id === id)!
            const entry = createComputed(
              () => entries().find((entry) => entry.id === id) ?? initial,
            )
            return (
              <NotificationCard
                entry={entry}
                notifications={notifications}
                dismissible={several}
                onChanged={onChanged}
              />
            )
          }}
        </For>
      </box>
      <button
        class="notification-group-expand"
        halign={Gtk.Align.START}
        visible={hidden((value) => value > 0)}
        label={createMemo(() => (expanded() ? "Show less" : `${hidden()} more`))}
        onClicked={() => setExpanded(!expanded.peek())}
      />
    </box>
  )
}

function NotificationList({ notifications }: { notifications: Notifications }) {
  const list = new Gtk.Box({
    css_classes: ["notification-list"],
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
  })
  const repaint = repaintOnChange(list)
  // Popup expiry and hover publish snapshots too. Only changes to history
  // content or ordering need this repaint.
  const revision = createMemo(() =>
    notifications
      .snapshot()
      .history.map(({ id, sequence }) => `${id}:${sequence}`)
      .join(","),
  )
  createEffect(() => {
    revision()
    repaint()
  })
  const keys = createMemo(
    () => notificationGroups(notifications.snapshot().history).map((group) => group.key),
    {
      equals: (previous, next) =>
        previous.length === next.length && previous.every((key, index) => key === next[index]),
    },
  )
  return (
    <This this={list}>
      <For each={keys}>
        {(key) => <HistoryGroup groupKey={key} notifications={notifications} onChanged={repaint} />}
      </For>
    </This>
  )
}

export function NotificationSection({ notifications }: { notifications: Notifications }) {
  return (
    <box
      class="notification-section"
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      visible={notifications.snapshot((value) => value.history.length > 0)}
    >
      <box class="notification-heading" spacing={8}>
        <label class="section-title" xalign={0} label="Notifications" />
        <label
          class="notification-total"
          label={notifications.snapshot((value) => `${value.history.length}`)}
        />
        <box hexpand />
        <button
          class="notification-clear"
          label="Clear all"
          onClicked={() => notifications.clear()}
        />
      </box>
      <scrolledwindow
        class="notification-scroller"
        hscrollbarPolicy={Gtk.PolicyType.NEVER}
        overlayScrolling={false}
        propagateNaturalHeight
      >
        <NotificationList notifications={notifications} />
      </scrolledwindow>
    </box>
  )
}
