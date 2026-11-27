import { createState } from "ags"
import type { Notifications } from "../services/notifications"
import { NotificationState, type NotificationSnapshot } from "../services/notification-state"

export function notificationFixture() {
  const [snapshot, setSnapshot] = createState<NotificationSnapshot>({ history: [], popups: [] })
  const [dnd, setDnd] = createState(false)
  const state = new NotificationState(setSnapshot, () => {})
  const notifications: Notifications = {
    snapshot,
    dnd,
    toggleDnd() {
      setDnd(!dnd.peek())
      state.setDnd(dnd.peek())
    },
    dismiss: (id) => state.dismiss(id),
    clear: (app) => state.clear(app),
    hover: (id, hovered) => state.hover(id, hovered, 0),
    setExpanded: (expanded) => state.setExpanded(expanded),
    invoke: () => {},
    retainImage: () => () => {},
  }
  return { state, notifications }
}
