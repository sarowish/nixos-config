import {
  createComputed,
  createEffect,
  createMemo,
  createState,
  For,
  This,
  type Accessor,
} from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { Notifications } from "../services/notifications"
import { notificationGroups, type NotificationEntry } from "../services/notification-state"
import { createLingering } from "../side-panel/lingering"
import { createRoomRow } from "../side-panel/RoomRow"
import NotificationCard from "./NotificationCard"
import { AppIcon } from "./NotificationArtwork"
import { repaintOnChange } from "../widgets/repaint"

const collapsedCount = 3
// The space between rows, also in .notification-list and .notification-messages.
const gap = 8

function sameItems<Item>(previous: Item[], next: Item[]) {
  return previous.length === next.length && previous.every((item, index) => item === next[index])
}

function HistoryGroup({
  groupKey,
  history,
  notifications,
  onChanged,
}: {
  groupKey: string
  history: Accessor<NotificationEntry[]>
  notifications: Notifications
  onChanged: () => void
}) {
  const [expanded, setExpanded] = createState(false)
  createEffect(() => {
    expanded()
    onChanged()
  })
  // A cleared group keeps its last messages while its row closes.
  let last: NotificationEntry[] = []
  const entries = createComputed(() => {
    const group = notificationGroups(history()).find((group) => group.key === groupKey)
    if (group) last = group.entries
    return last
  })
  const latest = createComputed(() => entries()[0])
  const several = createMemo(() => entries().length > 1)
  const hidden = createMemo(() => Math.max(0, entries().length - collapsedCount))
  const visible = createMemo(
    () =>
      entries()
        .slice(0, expanded() ? undefined : collapsedCount)
        .map((entry) => entry.id),
    { equals: sameItems },
  )
  const messages = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL })
  const { shown, remove } = createLingering(visible, () => messages.get_mapped())
  let hiddenBefore = 0
  const expand = (
    <button
      class="notification-group-expand"
      halign={Gtk.Align.START}
      label={createMemo(() => {
        // The line keeps its text while its row closes.
        hiddenBefore = hidden() || hiddenBefore
        return expanded() ? "Show less" : `${hiddenBefore} more`
      })}
      onClicked={() => setExpanded(!expanded.peek())}
    />
  ) as Gtk.Button
  const clear = () => notifications.clear(groupKey)
  return (
    <box class="notification-group" spacing={10}>
      <AppIcon entry={latest} />
      <box orientation={Gtk.Orientation.VERTICAL} spacing={4} hexpand>
        <box class="notification-group-header" spacing={8}>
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
        <box class="notification-messages" orientation={Gtk.Orientation.VERTICAL}>
          <This this={messages}>
            <For each={shown}>
              {(id) => {
                let last = entries.peek().find((entry) => entry.id === id)!
                const entry = createComputed(
                  () => (last = entries().find((entry) => entry.id === id) ?? last),
                )
                const card = (
                  <NotificationCard
                    entry={entry}
                    notifications={notifications}
                    dismissible={several}
                    onChanged={onChanged}
                  />
                ) as Gtk.Widget
                return createRoomRow(card, {
                  gap,
                  present: createMemo(() => visible().includes(id)),
                  arriving: messages.get_mapped(),
                  onSettled: (present) => {
                    if (!present) remove(id)
                    onChanged()
                  },
                })
              }}
            </For>
          </This>
          {createRoomRow(expand, {
            gap,
            present: createMemo(() => hidden() > 0),
            onSettled: onChanged,
          })}
        </box>
      </box>
    </box>
  )
}

function NotificationList({
  notifications,
  history,
}: {
  notifications: Notifications
  history: Accessor<NotificationEntry[]>
}) {
  const list = new Gtk.Box({
    css_classes: ["notification-list"],
    orientation: Gtk.Orientation.VERTICAL,
  })
  const repaint = repaintOnChange(list)
  // Popup expiry and hover publish snapshots too. Only changes to history
  // content or ordering need this repaint.
  const revision = createMemo(() =>
    history()
      .map(({ id, sequence }) => `${id}:${sequence}`)
      .join(","),
  )
  createEffect(() => {
    revision()
    repaint()
  })
  const keys = createMemo(() => notificationGroups(history()).map((group) => group.key), {
    equals: sameItems,
  })
  const { shown, remove } = createLingering(keys, () => list.get_mapped())
  return (
    <This this={list}>
      <For each={shown}>
        {(key) => {
          const group = (
            <HistoryGroup
              groupKey={key}
              history={history}
              notifications={notifications}
              onChanged={repaint}
            />
          ) as Gtk.Widget
          return createRoomRow(group, {
            gap,
            present: createMemo(() => keys().includes(key)),
            arriving: list.get_mapped(),
            onSettled: (present) => {
              if (!present) remove(key)
              repaint()
            },
          })
        }}
      </For>
    </This>
  )
}

/** The notifications in the panel, in a row that closes when there are none. */
export function NotificationSection({
  notifications,
  gap: sectionGap = 0,
}: {
  notifications: Notifications
  /** The space to the next section. */
  gap?: number
}) {
  // The last notifications stay in the list until the section has closed. Then it becomes empty, so
  // that the next one doesn't open the section with old messages in it.
  const [history, setHistory] = createState(notifications.snapshot.peek().history)
  const [filled, setFilled] = createState(history.peek().length > 0)
  createEffect(() => {
    const current = notifications.snapshot().history
    if (current.length > 0) setHistory(current)
    setFilled(current.length > 0)
  })
  const section = (
    <box class="notification-section" orientation={Gtk.Orientation.VERTICAL} spacing={8}>
      <box class="notification-heading" spacing={8}>
        <label class="section-title" xalign={0} label="Notifications" />
        <label class="notification-total" label={history((value) => `${value.length}`)} />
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
        <NotificationList notifications={notifications} history={history} />
      </scrolledwindow>
    </box>
  ) as Gtk.Box
  return createRoomRow(section, {
    gap: sectionGap,
    present: filled,
    onSettled: (present) => {
      if (!present) setHistory([])
    },
  })
}
