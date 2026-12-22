import { createComputed, createEffect, createMemo, createState, For, This } from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { Notifications } from "../services/notifications"
import { notificationGroups } from "../services/notification-state"
import NotificationCard from "./NotificationCard"
import { AppIcon } from "./NotificationArtwork"
import { repaintOnChange } from "../widgets/repaint"

function HistoryGroup({
  groupKey,
  notifications,
  onChanged,
}: {
  groupKey: string
  notifications: Notifications
  onChanged: () => void
}) {
  const [expanded, setExpanded] = createState(true)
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
  const visible = createMemo(
    () => (expanded() ? entries() : entries().slice(0, 1)).map((entry) => entry.id),
    {
      equals: (previous, next) =>
        previous.length === next.length && previous.every((id, index) => id === next[index]),
    },
  )
  return (
    <box class="notification-group" orientation={Gtk.Orientation.VERTICAL} spacing={12}>
      <box spacing={8}>
        <button
          class="notification-group-toggle"
          hexpand
          tooltipText={expanded((value) =>
            value ? "Collapse app notifications" : "Expand app notifications",
          )}
          onClicked={() => setExpanded(!expanded.peek())}
        >
          <box spacing={8}>
            <AppIcon entry={latest} size={20} />
            <label
              class="notification-app-name"
              label={latest((value) => value.app)}
              tooltipText={latest((value) => value.app)}
              ellipsize={Pango.EllipsizeMode.END}
              xalign={0}
            />
            <label class="notification-count" label={entries((value) => `${value.length}`)} />
            <box hexpand />
          </box>
        </button>
        <button
          class="notification-clear"
          label="Clear"
          onClicked={() => notifications.clear(groupKey)}
        />
      </box>
      <box orientation={Gtk.Orientation.VERTICAL}>
        <box class="notification-group-entries" orientation={Gtk.Orientation.VERTICAL} spacing={14}>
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
                  onChanged={onChanged}
                />
              )
            }}
          </For>
        </box>
        <button
          class="notification-group-expand"
          visible={createComputed(() => entries().length > 1)}
          tooltipText={expanded((value) =>
            value ? "Collapse app notifications" : "Show older notifications",
          )}
          onClicked={() => setExpanded(!expanded.peek())}
        >
          <image
            iconName={expanded((value) => (value ? "pan-up-symbolic" : "pan-down-symbolic"))}
            pixelSize={12}
          />
        </button>
      </box>
    </box>
  )
}

function NotificationList({ notifications }: { notifications: Notifications }) {
  const list = new Gtk.Box({
    css_classes: ["notification-list"],
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 24,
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
