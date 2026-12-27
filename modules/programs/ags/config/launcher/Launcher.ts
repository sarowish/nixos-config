import app from "ags/gtk4/app"
import { createState, onCleanup } from "ags"
import { Gdk, Gtk } from "ags/gtk4"
import GLib from "gi://GLib?version=2.0"
import Pango from "gi://Pango?version=1.0"
import { createApplications } from "../services/applications"
import {
  deleteWordBackRange,
  extractAccentColor,
  highlightMarkup,
  pageSelection,
  stepSelection,
  type LauncherMatch,
} from "../services/launcher-state"
import { textColor } from "../services/strongest-color"
import { BlurBehind } from "../side-panel/BlurBehind"
import PopupWindow from "../widgets/PopupWindow"
import { fromTop } from "../widgets/popup-motion"
import { repaintOnChange } from "../widgets/repaint"

const VISIBLE_ROWS = 9
const CARD_WIDTH = 520
// 9 rows of 52px + 12px below the list.
const LIST_HEIGHT = 480
// The corners of the card in launcher/style.scss.
const CARD_RADIUS = 24

export function createLauncher({
  initialCss,
  focusedOutput,
  windowAppIds,
}: {
  initialCss: string
  focusedOutput: () => string | undefined
  windowAppIds: () => string[]
}) {
  const applications = createApplications()
  const [open, setOpen] = createState(false)
  let matchColor = textColor(extractAccentColor(initialCss))
  let targetMonitor: Gdk.Monitor | null = null
  let matches: LauncherMatch[] = []
  let matchById = new Map<string, LauncherMatch>()
  let openIds = new Set<string>()
  let focusIdleId: number | undefined

  const entry = new Gtk.Entry({
    placeholder_text: "Search apps",
    hexpand: true,
    css_classes: ["launcher-search"],
  })

  const countLabel = new Gtk.Label({
    visible: false,
    halign: Gtk.Align.END,
    valign: Gtk.Align.CENTER,
    css_classes: ["launcher-count"],
  })

  const header = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 12,
    css_classes: ["launcher-header"],
  })
  header.append(entry)
  header.append(countLabel)

  const selection = new Gtk.SingleSelection({
    model: Gtk.StringList.new([]),
    autoselect: true,
    can_unselect: false,
  })

  const factory = new Gtk.SignalListItemFactory()
  const setup = factory.connect("setup", (_factory, object) => {
    const item = object as Gtk.ListItem
    const rail = new Gtk.Box({
      valign: Gtk.Align.FILL,
      css_classes: ["launcher-rail"],
    })
    const nameLabel = new Gtk.Label({
      xalign: 0,
      use_markup: true,
      ellipsize: Pango.EllipsizeMode.END,
      css_classes: ["launcher-name"],
    })
    const subtitleLabel = new Gtk.Label({
      xalign: 0,
      use_markup: true,
      ellipsize: Pango.EllipsizeMode.END,
      css_classes: ["launcher-subtitle"],
    })
    const textBox = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      hexpand: true,
      valign: Gtk.Align.CENTER,
      spacing: 1,
      css_classes: ["launcher-row-text"],
    })
    textBox.append(nameLabel)
    textBox.append(subtitleLabel)

    const row = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 10,
      css_classes: ["launcher-row"],
    })
    const click = new Gtk.GestureClick({ button: Gdk.BUTTON_PRIMARY })
    click.connect("pressed", (gesture) => {
      gesture.set_state(Gtk.EventSequenceState.CLAIMED)
      if (item.position !== Gtk.INVALID_LIST_POSITION) {
        selection.selected = item.position
        repaint()
      }
    })
    click.connect("released", (_gesture, _nPress, x, y) => {
      if (row.contains(x, y)) launchAt(item.position)
    })
    row.add_controller(click)
    row.append(rail)
    row.append(textBox)
    row.append(new Gtk.Box({ valign: Gtk.Align.CENTER, css_classes: ["launcher-open"] }))
    item.child = row
  })

  const bind = factory.connect("bind", (_factory, object) => {
    const item = object as Gtk.ListItem
    const id = (item.item as Gtk.StringObject | null)?.string
    const match = id ? matchById.get(id) : undefined
    const row = item.child as Gtk.Box | null
    if (!match || !row) return

    const openDot = row.get_last_child() as Gtk.Box
    const textBox = openDot.get_prev_sibling() as Gtk.Box
    const nameLabel = textBox.get_first_child() as Gtk.Label
    const subtitleLabel = textBox.get_last_child() as Gtk.Label

    nameLabel.set_markup(highlightMarkup(match.app.name, match.nameIndices, matchColor))
    if (match.app.subtitle) {
      subtitleLabel.set_markup(
        highlightMarkup(match.app.subtitle, match.subtitleIndices, matchColor),
      )
      subtitleLabel.visible = true
    } else {
      subtitleLabel.set_markup("")
      subtitleLabel.visible = false
    }
    openDot.visible = openIds.has(match.app.id)
    repaint()
  })

  const list = new Gtk.ListView({
    model: selection,
    factory,
    // Keep single_click_activate off: GTK4's built-in mode selects rows on hover.
    single_click_activate: false,
    can_focus: false,
    css_classes: ["launcher-list"],
  })

  const scroll = new Gtk.ScrolledWindow({
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
    overlay_scrolling: true,
    can_focus: false,
    vexpand: true,
    css_classes: ["launcher-scroll"],
    child: list,
  })

  const empty = new Gtk.Label({
    label: "No matching apps",
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    vexpand: true,
    css_classes: ["launcher-empty"],
  })

  const body = new Gtk.Stack({
    hhomogeneous: true,
    vhomogeneous: true,
    height_request: LIST_HEIGHT,
    css_classes: ["launcher-body"],
  })
  body.add_named(scroll, "results")
  body.add_named(empty, "empty")

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    width_request: CARD_WIDTH,
    css_classes: ["launcher-card"],
  })
  card.append(header)
  card.append(body)
  const blurred = new BlurBehind()
  blurred.setup(card, CARD_RADIUS)
  const repaint = repaintOnChange(card)
  const vadjustment = scroll.get_vadjustment()
  const scrolled = vadjustment.connect("value-changed", () => repaint())

  function cancelFocusIdle() {
    if (focusIdleId === undefined) return
    GLib.source_remove(focusIdleId)
    focusIdleId = undefined
  }

  function close() {
    cancelFocusIdle()
    if (open.peek()) setOpen(false)
  }

  function scrollTo(position: number) {
    if (position < 0 || position >= matches.length) return
    list.scroll_to(position, Gtk.ListScrollFlags.NONE, null)
  }

  function updateResults() {
    const query = entry.text
    const filtering = query.trim().length > 0
    matches = applications.search(query)
    matchById = new Map(matches.map((match) => [match.app.id, match]))

    countLabel.label = `${matches.length}`
    countLabel.visible = filtering

    selection.model = Gtk.StringList.new(matches.map((match) => match.app.id))
    if (matches.length > 0) {
      selection.selected = 0
      body.visible_child_name = "results"
      scrollTo(0)
    } else {
      body.visible_child_name = "empty"
    }
    repaint()
  }

  function moveSelection(delta: number) {
    if (matches.length === 0) return
    const current = selection.selected === Gtk.INVALID_LIST_POSITION ? -1 : selection.selected
    const next = stepSelection(current, delta, matches.length)
    if (next < 0) return
    selection.selected = next
    scrollTo(next)
    repaint()
  }

  function jumpSelection(delta: number) {
    if (matches.length === 0) return
    const current = selection.selected === Gtk.INVALID_LIST_POSITION ? 0 : selection.selected
    const next = pageSelection(current, delta, matches.length)
    if (next < 0) return
    selection.selected = next
    scrollTo(next)
    repaint()
  }

  function launchAt(position: number) {
    const match = matches[position]
    if (!match) return
    close()
    applications.launch(match.app)
  }

  function launchSelected() {
    if (matches.length === 0) return
    const index = selection.selected === Gtk.INVALID_LIST_POSITION ? 0 : selection.selected
    launchAt(index)
  }

  const keyController = new Gtk.EventControllerKey({
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  const keyPressed = keyController.connect("key-pressed", (_controller, key, _keycode, state) => {
    const mods = state & Gtk.accelerator_get_default_mod_mask()
    const ctrl = mods === Gdk.ModifierType.CONTROL_MASK
    const shift = mods === Gdk.ModifierType.SHIFT_MASK
    const plain = mods === 0

    if (key === Gdk.KEY_Escape) {
      close()
      return true
    }
    if (key === Gdk.KEY_Return || key === Gdk.KEY_KP_Enter) {
      launchSelected()
      return true
    }
    if (
      (plain && (key === Gdk.KEY_Down || key === Gdk.KEY_KP_Down || key === Gdk.KEY_Tab)) ||
      (ctrl && (key === Gdk.KEY_n || key === Gdk.KEY_N))
    ) {
      moveSelection(1)
      return true
    }
    if (
      (plain && (key === Gdk.KEY_Up || key === Gdk.KEY_KP_Up)) ||
      key === Gdk.KEY_ISO_Left_Tab ||
      (shift && key === Gdk.KEY_Tab) ||
      (ctrl && (key === Gdk.KEY_p || key === Gdk.KEY_P))
    ) {
      moveSelection(-1)
      return true
    }
    if (plain && (key === Gdk.KEY_Page_Down || key === Gdk.KEY_KP_Page_Down)) {
      jumpSelection(VISIBLE_ROWS)
      return true
    }
    if (plain && (key === Gdk.KEY_Page_Up || key === Gdk.KEY_KP_Page_Up)) {
      jumpSelection(-VISIBLE_ROWS)
      return true
    }
    if (ctrl && (key === Gdk.KEY_w || key === Gdk.KEY_W)) {
      const [hasSelection] = entry.get_selection_bounds()
      if (hasSelection) {
        entry.delete_selection()
      } else {
        const [start, end] = deleteWordBackRange(entry.text, entry.get_position())
        if (start < end) entry.delete_text(start, end)
      }
      return true
    }
    if (ctrl && (key === Gdk.KEY_u || key === Gdk.KEY_U)) {
      const pos = entry.get_position()
      if (pos > 0) entry.delete_text(0, pos)
      return true
    }
    if (ctrl && (key === Gdk.KEY_k || key === Gdk.KEY_K)) {
      const pos = entry.get_position()
      entry.delete_text(pos, -1)
      return true
    }
    if (ctrl && (key === Gdk.KEY_h || key === Gdk.KEY_H)) {
      const [hasSelection] = entry.get_selection_bounds()
      if (hasSelection) {
        entry.delete_selection()
      } else {
        const pos = entry.get_position()
        if (pos > 0) entry.delete_text(pos - 1, pos)
      }
      return true
    }
    return false
  })
  card.add_controller(keyController)

  const changed = entry.connect("changed", () => {
    if (open.peek()) updateResults()
  })

  function resolveMonitor(explicit?: Gdk.Monitor): Gdk.Monitor | undefined {
    if (explicit) return explicit
    const monitors = app.get_monitors()
    const focused = focusedOutput()
    if (focused) {
      const matched = monitors.find((monitor) => monitor.connector === focused)
      if (matched) return matched
    }
    return monitors[0]
  }

  const popup = PopupWindow({
    name: "launcher",
    className: "Launcher",
    open,
    onClose: close,
    child: blurred,
    motion: "grow",
    growth: fromTop,
    place(width, height) {
      const monitors = app.get_monitors()
      const monitor =
        targetMonitor && monitors.includes(targetMonitor) ? targetMonitor : resolveMonitor()
      if (!monitor) return
      const screen = monitor.get_geometry()
      const x = Math.round((screen.width - width) / 2)
      const y = Math.round(
        Math.max(16, Math.min(screen.height - height - 16, screen.height * 0.23)),
      )
      return { monitor, x, y }
    },
  })

  function focusEntry() {
    cancelFocusIdle()
    entry.grab_focus()
    focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      focusIdleId = undefined
      if (open.peek()) entry.grab_focus()
      return GLib.SOURCE_REMOVE
    })
  }

  const mapped = popup.window.connect_after("map", () => {
    if (open.peek()) focusEntry()
  })

  function show(monitor?: Gdk.Monitor) {
    const resolved = resolveMonitor(monitor)
    if (!resolved) return
    targetMonitor = resolved
    const screen = resolved.get_geometry()
    card.width_request = Math.min(CARD_WIDTH, screen.width - 80)
    body.height_request = Math.min(LIST_HEIGHT, Math.max(280, screen.height - 160))
    applications.refresh()
    openIds = applications.openIds(windowAppIds())
    if (entry.text) entry.text = ""
    updateResults()
    setOpen(true)
    focusEntry()
  }

  function toggle(monitor?: Gdk.Monitor) {
    if (open.peek()) close()
    else show(monitor)
  }

  function reloadCss(css: string) {
    matchColor = textColor(extractAccentColor(css))
    if (open.peek()) updateResults()
  }

  onCleanup(() => {
    cancelFocusIdle()
    vadjustment.disconnect(scrolled)
    popup.window.disconnect(mapped)
    keyController.disconnect(keyPressed)
    entry.disconnect(changed)
    factory.disconnect(setup)
    factory.disconnect(bind)
    blurred.teardown()
  })

  return {
    toggle,
    close,
    reloadCss,
  }
}
