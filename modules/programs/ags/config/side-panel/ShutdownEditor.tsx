import {
  createComputed,
  createEffect,
  createMemo,
  createState,
  onCleanup,
  type Accessor,
} from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import { interval } from "ags/time"
import GLib from "gi://GLib?version=2.0"
import type { createPower } from "../services/power"
import {
  draftDeadline,
  formatDuration,
  isRestart,
  localDate,
  localDeadline,
  minutesUntil,
  parseDuration,
  shiftDraft,
  typedDeadline,
  type ShutdownDraft,
} from "../services/power-state"
import { createReadoutEntry } from "./ReadoutEntry"

const presets = [15, 30, 60, 120]

export function clockTime(when: number, format = "%H:%M") {
  return GLib.DateTime.new_from_unix_local(Math.floor(when / 1000)).format(format) ?? ""
}

/** The day of a deadline as it reads in a sentence: "today", "tomorrow" or "on Tue 29 Dec". */
function dayPhrase(when: number, now: number) {
  const day = localDate(when)
  if (day === localDate(now)) return "today"
  if (day === localDate(now, 1)) return "tomorrow"
  const sameYear = day.slice(0, 4) === localDate(now).slice(0, 4)
  return clockTime(when, sameYear ? "on %a %-d %b" : "on %a %-d %b %Y")
}

type Field = { reset: () => void; finish: () => boolean }

export function createShutdownEditor({
  power,
  open,
  onClose,
}: {
  power: ReturnType<typeof createPower>
  open: Accessor<boolean>
  onClose: () => void
}) {
  const [now, setNow] = createState(Date.now())
  const [draft, setDraft] = createState<ShutdownDraft>({ kind: "duration", minutes: 60 })
  // Why the text being typed cannot be used yet, and the message shown once typing is done.
  const [problem, setProblem] = createState("")
  const [message, setMessage] = createState("")
  // A day chosen by hand stays when the time changes. Without one, a typed time means its next
  // occurrence, today or tomorrow.
  let day: string | null = null

  const deadline = createMemo(() => draftDeadline(draft(), now()))
  const today = createMemo(() => localDate(now()))
  const tomorrow = createMemo(() => localDate(now(), 1))
  const deadlineDay = createMemo(() => localDate(deadline()))
  const timeText = createMemo(() => clockTime(deadline()))
  const durationText = createMemo(() => {
    const minutes = minutesUntil(deadline(), now())
    return minutes > 0 ? formatDuration(minutes) : ""
  })
  const dateText = createMemo(() =>
    deadlineDay() === today() || deadlineDay() === tomorrow() ? "" : deadlineDay(),
  )
  const expired = createMemo(() => deadline() <= now())
  const restart = power.schedule(isRestart)
  const changed = createMemo(() => {
    const schedule = power.schedule()
    return !schedule || Math.floor(schedule.when / 60_000) !== Math.floor(deadline() / 60_000)
  })
  const enabled = createComputed(() => power.available() && !power.busy())
  const canSubmit = createMemo(() => enabled() && changed() && !expired() && !problem())

  const fields: Field[] = []
  function apply(next: ShutdownDraft, nextDay: string | null = null) {
    day = nextDay
    setProblem("")
    setMessage("")
    setDraft(next)
    for (const field of fields) field.reset()
  }

  // Shows a value of the draft and reads what is typed over it. The draft follows valid text at
  // once, while the text itself is only tidied up when typing is done.
  function connectField(entry: Gtk.Entry, value: Accessor<string>, read: (text: string) => void) {
    let edited = false
    let syncing = false
    function sync() {
      if (edited || entry.text === value.peek()) return
      syncing = true
      entry.text = value.peek()
      syncing = false
    }
    const field: Field = {
      reset() {
        edited = false
        sync()
      },
      finish() {
        if (edited && problem.peek() && entry.text.trim()) {
          setMessage(problem.peek())
          return false
        }
        if (edited) setProblem("")
        field.reset()
        return true
      },
    }
    fields.push(field)
    createEffect(() => {
      value()
      sync()
    })
    const handlers = [
      entry.connect("changed", () => {
        if (syncing) return
        edited = true
        for (const other of fields) if (other !== field) other.reset()
        setMessage("")
        try {
          read(entry.text.trim())
          setProblem("")
        } catch (cause) {
          setProblem(cause instanceof Error ? cause.message : String(cause))
        }
      }),
      entry.connect("activate", () => {
        if (field.finish()) confirm.grab_focus()
      }),
    ]
    const focus = new Gtk.EventControllerFocus()
    focus.connect("leave", () => void field.finish())
    entry.add_controller(focus)
    onCleanup(() => handlers.forEach((handler) => entry.disconnect(handler)))
  }

  function shift(minutes: number) {
    const next = shiftDraft(draft.peek(), minutes, Date.now())
    apply(next, day === null ? null : localDate(draftDeadline(next, Date.now())))
  }
  function pickDay(date: string) {
    try {
      apply({ kind: "time", when: localDeadline(date, timeText.peek()) }, date)
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : String(cause))
    }
  }
  function stepWithArrows(entry: Gtk.Entry) {
    const keys = new Gtk.EventControllerKey({ propagation_phase: Gtk.PropagationPhase.CAPTURE })
    keys.connect("key-pressed", (_keys, key) => {
      if (key !== Gdk.KEY_Up && key !== Gdk.KEY_Down) return false
      shift(key === Gdk.KEY_Up ? 1 : -1)
      return true
    })
    entry.add_controller(keys)
  }

  const time = createReadoutEntry({
    css_classes: ["shutdown-time"],
    placeholder_text: "HH:MM",
    width_chars: 5,
    max_width_chars: 5,
    xalign: 0.5,
    halign: Gtk.Align.CENTER,
    tooltip_text: "Scroll to change it by a minute",
  })
  time.update_property([Gtk.AccessibleProperty.LABEL], ["Shutdown time (24-hour HH:MM)"])
  connectField(time, timeText, (text) =>
    setDraft({ kind: "time", when: typedDeadline(text, day, Date.now()) }),
  )
  stepWithArrows(time)

  const duration = new Gtk.Entry({
    css_classes: ["shutdown-duration"],
    placeholder_text: "—",
    width_chars: 1,
    max_width_chars: 1,
    xalign: 0.5,
    tooltip_text: "Time until then, such as 45 min or 1 h 30 min",
  })
  duration.update_property([Gtk.AccessibleProperty.LABEL], ["Time until the shutdown"])
  // An entry keeps room for its widest expected text, which would leave a gap after "in".
  const fitDuration = () => {
    const text = duration.text || duration.placeholder_text!
    duration.width_request = duration.create_pango_layout(text).get_pixel_size()[0] + 16
  }
  duration.connect("changed", fitDuration)
  duration.connect("map", fitDuration)
  connectField(duration, durationText, (text) => {
    const minutes = parseDuration(text)
    day = null
    setDraft({ kind: "duration", minutes })
  })
  stepWithArrows(duration)

  const date = new Gtk.Entry({
    css_classes: ["shutdown-date"],
    placeholder_text: "Pick date",
    width_chars: 10,
    max_width_chars: 10,
    xalign: 0.5,
    tooltip_text: "Another date (YYYY-MM-DD)",
  })
  date.update_property([Gtk.AccessibleProperty.LABEL], ["Shutdown date (YYYY-MM-DD)"])
  connectField(date, dateText, (text) => {
    setDraft({ kind: "time", when: localDeadline(text, timeText.peek()) })
    day = text
  })
  createEffect(() => {
    if (dateText()) date.add_css_class("selected")
    else date.remove_css_class("selected")
  })
  const dateFocus = new Gtk.EventControllerFocus()
  dateFocus.connect("enter", () => (date.placeholder_text = "YYYY-MM-DD"))
  dateFocus.connect("leave", () => (date.placeholder_text = "Pick date"))
  date.add_controller(dateFocus)

  async function submit() {
    if (!canSubmit.peek()) return
    setMessage("")
    if (await power.scheduleShutdown(draftDeadline(draft.peek(), Date.now()))) onClose()
    else setMessage(power.error.peek())
  }
  async function cancelSchedule() {
    setMessage("")
    if (await power.cancelShutdown()) onClose()
    else setMessage(power.error.peek())
  }
  const confirm = (
    <button
      class="primary shutdown-confirm"
      hexpand
      sensitive={canSubmit}
      label={createMemo(() =>
        power.schedule()
          ? "Update"
          : `Shut down ${dayPhrase(deadline(), now())} at ${clockTime(deadline())}`,
      )}
      onClicked={() => void submit()}
    />
  ) as Gtk.Button

  createEffect(() => {
    if (!open()) return
    const opened = Date.now()
    setNow(opened)
    const schedule = power.schedule.peek()
    const scheduledDay = schedule && localDate(schedule.when)
    apply(
      schedule ? { kind: "time", when: schedule.when } : { kind: "duration", minutes: 60 },
      scheduledDay === localDate(opened) ? null : scheduledDay,
    )
    const timer = interval(1000, () => setNow(Date.now()))
    onCleanup(() => timer.cancel())
  })
  const choice = (selected: Accessor<boolean>, label: string, onClicked: () => void) => (
    <button
      class={selected((value) => (value ? "choice selected" : "choice"))}
      label={label}
      onClicked={onClicked}
    />
  )

  const widget = (
    <box class="shutdown-editor" orientation={Gtk.Orientation.VERTICAL} spacing={10}>
      <box spacing={4}>
        <button class="back-button" tooltipText="Back (Escape)" onClicked={onClose}>
          <image iconName="go-previous-symbolic" pixelSize={16} />
        </button>
        <label
          class="section-title"
          xalign={0}
          hexpand
          label={restart((value) => (value ? "Restart timer" : "Shutdown timer"))}
        />
      </box>
      <box orientation={Gtk.Orientation.VERTICAL} spacing={12} sensitive={enabled}>
        <box spacing={6}>
          <button
            class="shift-button"
            label="−5"
            tooltipText="Five minutes earlier"
            valign={Gtk.Align.CENTER}
            sensitive={createMemo(() => deadline() - 5 * 60_000 > now())}
            onClicked={() => shift(-5)}
          />
          <box orientation={Gtk.Orientation.VERTICAL} hexpand>
            <Gtk.EventControllerScroll
              flags={
                Gtk.EventControllerScrollFlags.VERTICAL | Gtk.EventControllerScrollFlags.DISCRETE
              }
              onScroll={(_controller, _dx, dy) => {
                if (dy) shift(dy < 0 ? 1 : -1)
                return true
              }}
            />
            {time}
            <box class="shutdown-remaining" halign={Gtk.Align.CENTER} spacing={2}>
              <label label="in" />
              {duration}
            </box>
          </box>
          <button
            class="shift-button"
            label="+5"
            tooltipText="Five minutes later"
            valign={Gtk.Align.CENTER}
            onClicked={() => shift(5)}
          />
        </box>
        <label
          class="error shutdown-error"
          wrap
          justify={Gtk.Justification.CENTER}
          visible={createMemo(() => Boolean(message()) || expired())}
          label={createMemo(() => message() || "This time has already passed.")}
        />
        <box homogeneous spacing={6}>
          {presets.map((minutes) =>
            choice(
              createMemo(() => {
                const value = draft()
                return value.kind === "duration" && value.minutes === minutes
              }),
              formatDuration(minutes),
              () => apply({ kind: "duration", minutes }),
            ),
          )}
        </box>
        <box homogeneous spacing={6}>
          {choice(
            createMemo(() => deadlineDay() === today()),
            "Today",
            () => pickDay(today.peek()),
          )}
          {choice(
            createMemo(() => deadlineDay() === tomorrow()),
            "Tomorrow",
            () => pickDay(tomorrow.peek()),
          )}
          {date}
        </box>
        <box homogeneous spacing={8}>
          <button
            visible={power.schedule(Boolean)}
            label={restart((value) => (value ? "Cancel restart" : "Cancel shutdown"))}
            onClicked={() => void cancelSchedule()}
          />
          {confirm}
        </box>
      </box>
    </box>
  ) as Gtk.Box

  return {
    widget,
    focus() {
      time.grab_focus()
      time.select_region(0, -1)
    },
  }
}
