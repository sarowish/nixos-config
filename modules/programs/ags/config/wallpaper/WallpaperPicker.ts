import app from "ags/gtk4/app"
import { createEffect, createState, onCleanup } from "ags"
import { Astal, Gdk, Gtk } from "ags/gtk4"
import { timeout, type Timer } from "ags/time"
import Gio from "gi://Gio?version=2.0"
import GLib from "gi://GLib?version=2.0"
import Pango from "gi://Pango?version=1.0"
import { createWallpapers } from "../services/wallpapers"
import { createAccentPreview } from "../services/accent-preview"
import { createWallpaperImages, type WallpaperAnalysis } from "../services/wallpaper-images"
import { BlurBehind } from "../side-panel/BlurBehind"
import PopupWindow from "../widgets/PopupWindow"
import { belowButton, fromBottom, fromCenter } from "../widgets/popup-motion"
import { createContrastNumbers, ratingClass } from "./ContrastNumbers"
import { createWallpaperPreview } from "./WallpaperPreview"
import {
  contrastLabel,
  contrast,
  luminance,
  rgb,
  scoreAccent,
  type AccentSuggestion,
  type WallpaperOutput,
} from "../services/wallpaper-colors"

const previewLoading = "Loading fullscreen preview…"
const messageMs = 4000
// These have to match style.scss.
const cardRadius = 24
const colorCardRadius = 20
const cardPadding = 20
const scrollbarWidth = 17
const thumbnailPadding = 6
const thumbnailGap = 6

function label(text = "", className = "") {
  return new Gtk.Label({ label: text, xalign: 0, css_classes: className ? [className] : [] })
}

function button(text: string, action: () => void, className = "") {
  const widget = new Gtk.Button({ label: text, css_classes: className ? [className] : [] })
  widget.connect("clicked", action)
  return widget
}

// GTK's embedded editor has no options for how it looks.
function restyleColorEditor(widget: Gtk.Widget) {
  // Its eyedropper picks from the whole screen. The preview has one for the wallpaper.
  if (widget instanceof Gtk.Button && widget.icon_name === "color-select-symbolic") {
    widget.visible = false
    return
  }
  // The editor keeps wide empty margins inside itself. The card has its own padding.
  if (widget instanceof Gtk.Grid && widget.get_parent() instanceof Gtk.Overlay)
    widget.margin_start = widget.margin_end = 0
  // Lets the style round the corners of the color plane.
  if (widget.get_css_name() === "plane") widget.overflow = Gtk.Overflow.HIDDEN
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    restyleColorEditor(child)
}

export function createWallpaperPicker(css: string, focusedOutput: () => string | undefined) {
  const overlayGroup = Symbol("wallpaper")
  const [open, setOpen] = createState(false)
  const wallpapers = createWallpapers()
  const theme = createAccentPreview(css)
  const images = createWallpaperImages()
  const saved = wallpapers.browsing
  let targetMonitor: Gdk.Monitor | undefined
  let cardSize = { width: 740, height: 400 }
  let thumbnailHeight = 160
  let pendingRefresh: (() => void) | undefined
  let selected = saved.selected
  let accent = theme.colors().accent
  let target = "DP-1"
  let loaded = false
  let changingSelection = false
  let scroll = saved.scroll
  let restoringScroll = false
  let openRequest = 0
  const pendingTicks = new Set<number>()
  let saveTimer: Timer | undefined
  let analysis: Gio.Cancellable | undefined
  let image: (WallpaperAnalysis & { path: string }) | undefined
  let analyzing = false
  let thumbnailRevision = 0
  let renderedPaths: string[] = []
  let openingPreview: Gio.Cancellable | undefined
  let preview: ReturnType<typeof createWallpaperPreview> | undefined
  let suggestions: AccentSuggestion[] = []
  let configured: AccentSuggestion | undefined
  let copyTimer: Timer | undefined
  let syncingColor = false
  let selectedColor: AccentSuggestion | undefined
  let hoveredColor: AccentSuggestion | undefined
  let focusedColor: AccentSuggestion | undefined
  const swatches: { color: AccentSuggestion; widget: Gtk.Button }[] = []

  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 14,
    css_classes: ["wallpaper-card"],
    width_request: 740,
    halign: Gtk.Align.CENTER,
    valign: Gtk.Align.CENTER,
    vexpand: false,
  })
  const search = new Gtk.SearchEntry({
    placeholder_text: "Search wallpapers",
    tooltip_text: "Ctrl+F searches. Down goes back to the wallpapers.",
    text: saved.search,
    hexpand: true,
    css_classes: ["wallpaper-search"],
  })
  const matchCount = label("", "wallpaper-count")
  const header = new Gtk.Box({ spacing: 12, css_classes: ["wallpaper-header"] })
  header.append(search)
  header.append(matchCount)
  card.append(header)

  const selection = new Gtk.SingleSelection({ autoselect: false, can_unselect: true })
  const factory = new Gtk.SignalListItemFactory()
  type Cell = {
    picture: Gtk.Picture
    badge: Gtk.Label
    view: Gtk.Widget
    path: string
    requested: string
    cancel?: Gio.Cancellable
  }
  const cells = new Map<Gtk.ListItem, Cell>()
  const factorySetup = factory.connect("setup", (_factory, item: Gtk.ListItem) => {
    const picture = new Gtk.Picture({
      width_request: 120,
      height_request: thumbnailHeight,
      overflow: Gtk.Overflow.HIDDEN,
      content_fit: Gtk.ContentFit.COVER,
      can_shrink: true,
      css_classes: ["thumbnail"],
    })
    const overlay = new Gtk.Overlay({ child: picture })
    const badge = label("", "applied-badge")
    badge.halign = Gtk.Align.START
    badge.valign = Gtk.Align.END
    badge.margin_start = badge.margin_bottom = 8
    overlay.add_overlay(badge)
    item.set_child(overlay)
    cells.set(item, { picture, badge, view: overlay, path: "", requested: "" })
  })
  function updateBadge(cell: Cell) {
    const names = Object.entries(wallpapers.current.peek())
      .filter(([, path]) => path === cell.path)
      .map(([name]) => name)
    cell.badge.label = names.join(", ")
    cell.badge.visible = names.length > 0
  }
  const factoryBind = factory.connect("bind", (_factory, item: Gtk.ListItem) => {
    const cell = cells.get(item)!
    cell.cancel?.cancel()
    const path = (item.get_item() as Gtk.StringObject).string
    cell.path = path
    cell.requested = ""
    thumbnailRevision++
    cell.picture.paintable = null
    item.get_child()!.tooltip_text = GLib.path_get_basename(path)
    updateBadge(cell)
  })
  const factoryUnbind = factory.connect("unbind", (_factory, item: Gtk.ListItem) => {
    const cell = cells.get(item)!
    cell.cancel?.cancel()
    cell.picture.paintable = null
    cell.path = ""
    cell.requested = ""
    thumbnailRevision++
  })
  const factoryTeardown = factory.connect("teardown", (_factory, item: Gtk.ListItem) => {
    cells.get(item)?.cancel?.cancel()
    cells.delete(item)
  })
  const grid = new Gtk.GridView({
    model: selection,
    factory,
    min_columns: 1,
    max_columns: 3,
    single_click_activate: false,
    css_classes: ["wallpaper-grid"],
  })
  grid.connect("activate", (_grid, position: number) => {
    const path = renderedPaths[position]
    if (!path) return
    changingSelection = true
    selection.selected = position
    changingSelection = false
    select(path)
    void startPreview()
  })
  const scroller = new Gtk.ScrolledWindow({
    child: grid,
    hscrollbar_policy: Gtk.PolicyType.NEVER,
    overlay_scrolling: false,
    height_request: 120,
    vexpand: true,
  })
  scroller.get_vscrollbar().add_css_class("wallpaper-scrollbar")
  card.append(scroller)
  let lastViewport = ""
  function updateThumbnails() {
    if (!open.peek() || !popup.window.visible) return
    const height = scroller.get_height()
    const viewport = `${thumbnailRevision}:${scroller.vadjustment.value}:${scroller.vadjustment.upper}:${height}:${scroller.get_width()}`
    if (!height || viewport === lastViewport) return
    lastViewport = viewport
    for (const cell of cells.values()) {
      const [valid, bounds] = cell.view.compute_bounds(scroller)
      // Gtk.GridView binds prefetched items too. Decode only the viewport and
      // one adjacent row, and cancel work as soon as it scrolls out of range.
      const visible =
        valid &&
        bounds.get_height() > 0 &&
        bounds.get_y() < height + bounds.get_height() &&
        bounds.get_y() + 2 * bounds.get_height() > 0
      if (!visible) {
        cell.cancel?.cancel()
        cell.requested = ""
        cell.picture.paintable = null
      } else if (cell.path && cell.requested !== cell.path) {
        const path = (cell.requested = cell.path)
        const cancel = (cell.cancel = new Gio.Cancellable())
        void images.thumbnail(path, cancel).then((texture) => {
          if (!cancel.is_cancelled() && cell.path === path) cell.picture.paintable = texture
        })
      }
    }
  }
  let thumbnailClock: Gdk.FrameClock | undefined
  let thumbnailPaint = 0
  function disconnectThumbnails() {
    if (thumbnailClock) thumbnailClock.disconnect(thumbnailPaint)
    thumbnailClock = undefined
  }
  scroller.connect("map", () => {
    lastViewport = ""
    thumbnailClock = scroller.get_frame_clock()!
    // Tick callbacks run before layout. Inspect visibility only after GTK has
    // allocated and painted the items, including when reopening a warm model.
    thumbnailPaint = thumbnailClock.connect("after-paint", updateThumbnails)
  })
  scroller.connect("unmap", () => {
    disconnectThumbnails()
    for (const cell of cells.values()) {
      cell.cancel?.cancel()
      cell.requested = ""
    }
  })

  const colorRow = new Gtk.Box({ spacing: 10 })
  const suggested = new Gtk.Box({ spacing: 9 })
  const shortlist = new Gtk.Box({ spacing: 9 })
  shortlist.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }))
  shortlist.append(
    new Gtk.Image({
      icon_name: "user-bookmarks-symbolic",
      pixel_size: 16,
      tooltip_text: "Colors that you saved for this wallpaper",
    }),
  )
  const palette = new Gtk.Box({ spacing: 14, css_classes: ["accent-palette"] })
  palette.append(suggested)
  palette.append(shortlist)
  const paletteScroller = new Gtk.ScrolledWindow({
    child: palette,
    hscrollbar_policy: Gtk.PolicyType.EXTERNAL,
    vscrollbar_policy: Gtk.PolicyType.NEVER,
    propagate_natural_width: true,
    min_content_width: 60,
    hexpand: true,
    css_classes: ["accent-scroller"],
  })
  const paletteWheel = new Gtk.EventControllerScroll({
    flags: Gtk.EventControllerScrollFlags.VERTICAL,
    propagation_phase: Gtk.PropagationPhase.CAPTURE,
  })
  paletteWheel.connect("scroll", (_controller, _dx: number, dy: number) => {
    paletteScroller.hadjustment.value += dy * 78
    return true
  })
  paletteScroller.add_controller(paletteWheel)
  colorRow.append(paletteScroller)
  // GTK's replacement dialog only returns a committed color; this editor supports live preview.
  const colorEditor = new Gtk.ColorChooserWidget({ show_editor: true, use_alpha: false })
  restyleColorEditor(colorEditor)
  // GTK only rebuilds the color plane's gradient while it is mapped.
  colorEditor.connect("map", syncColorEditor)
  const [colorOpen, setColorOpen] = createState(false)
  const custom = new Gtk.ToggleButton({
    sensitive: false,
    valign: Gtk.Align.CENTER,
    css_classes: ["custom-accent"],
    tooltip_text: "Choose any color as the accent",
  })
  const customLabel = new Gtk.Box({ spacing: 6 })
  customLabel.append(label("Custom"))
  customLabel.append(new Gtk.Image({ icon_name: "pan-down-symbolic", pixel_size: 16 }))
  custom.set_child(customLabel)
  custom.connect("toggled", () => {
    if (custom.active) preview?.stopSampling(true)
    setColorOpen(custom.active)
  })
  createEffect(() => {
    custom.active = colorOpen()
  })
  colorRow.append(custom)
  const colorCard = new Gtk.Box({ css_classes: ["color-picker-card"] })
  colorCard.append(colorEditor)
  const blurredColorCard = new BlurBehind()
  blurredColorCard.setup(colorCard, colorCardRadius)
  let colorBelow = false
  PopupWindow({
    name: "wallpaper-color-picker",
    overlayGroup,
    className: "WallpaperColorPicker",
    child: blurredColorCard,
    open: colorOpen,
    growth: () => (colorBelow ? belowButton : fromBottom),
    onClose: () => setColorOpen(false),
    place(width, height) {
      const parent = custom.get_root() as Astal.Window | null
      const monitor = parent?.gdkmonitor
      if (!parent || !monitor) return
      const [valid, bounds] = custom.compute_bounds(parent)
      if (!valid) return
      const geometry = monitor.get_geometry()
      const parentX =
        parent.anchor & Astal.WindowAnchor.LEFT
          ? parent.margin_left
          : (geometry.width - parent.get_width()) / 2
      const parentY =
        parent.anchor & Astal.WindowAnchor.TOP
          ? parent.margin_top
          : (geometry.height - parent.get_height()) / 2
      // The preview's bar is hardly taller than the button. The popup has to clear all of it.
      const inPreview = parent !== popup.window
      const top = inPreview ? parentY : parentY + bounds.get_y()
      const below = top + (inPreview ? parent.get_height() : bounds.get_height()) + 8
      colorBelow = below + height <= geometry.height - 8
      return {
        monitor,
        x: Math.max(
          8,
          Math.min(
            parentX + bounds.get_x() + bounds.get_width() - width,
            geometry.width - width - 8,
          ),
        ),
        y: Math.max(8, colorBelow ? below : top - height - 8),
      }
    },
  })
  const colorChanged = colorEditor.connect("notify::rgba", () => {
    if (syncingColor || !configured || image?.path !== selected) return
    const { red, green, blue } = colorEditor.get_rgba()
    const value = `#${[red, green, blue]
      .map((channel) =>
        Math.round(channel * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`
    if (value !== accent) showAccent(scoreAccent(value, image.histograms, primary()), false)
  })
  const hex = label()
  hex.selectable = true
  hex.visible = false
  hex.add_css_class("accent-hex")
  const colorStyle = new Gtk.CssProvider()
  let paletteCss = ""
  const display = Gdk.Display.get_default()!
  Gtk.StyleContext.add_provider_for_display(
    display,
    colorStyle,
    Gtk.STYLE_PROVIDER_PRIORITY_USER + 2,
  )
  const colorValue = new Gtk.Box({
    spacing: 0,
    valign: Gtk.Align.CENTER,
    css_classes: ["accent-value"],
  })
  colorValue.append(hex)
  colorRow.append(colorValue)
  const copy = button("Copy", () => {
    copyTimer?.cancel()
    try {
      Gdk.Display.get_default()!.get_clipboard().set(accent)
      copy.label = "Copied"
      showMessage(`${accent} copied. Set it in colors.nix to keep it.`)
    } catch {
      copy.label = "Failed"
      showMessage("Could not copy. Select the hex value to copy it manually.")
    }
    copyTimer = timeout(1500, () => {
      copyTimer = undefined
      copy.label = "Copy"
    })
  })
  copy.tooltip_text = "Copy the color. Set it in colors.nix to keep it as your accent."
  const copyLabel = copy.get_child()
  if (copyLabel instanceof Gtk.Label) copyLabel.width_chars = 6
  colorValue.append(copy)
  const bookmark = new Gtk.ToggleButton({
    icon_name: "bookmark-new-symbolic",
    css_classes: ["bookmark-color"],
    sensitive: false,
  })
  bookmark.connect("clicked", () => {
    const color = accent.toLowerCase()
    if (savedColors().includes(color)) wallpapers.removeColor(selected, color)
    else wallpapers.addColor(selected, color)
  })
  colorValue.append(bookmark)
  card.append(colorRow)

  const bottom = new Gtk.Box({ spacing: 10 })
  const details = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 2,
    hexpand: true,
    valign: Gtk.Align.CENTER,
  })
  const filename = label("", "wallpaper-name")
  filename.ellipsize = Pango.EllipsizeMode.MIDDLE
  // Shows the size of the wallpaper, or a message for a while.
  const about = label("", "muted")
  about.ellipsize = Pango.EllipsizeMode.END
  const numbers = createContrastNumbers()
  const facts = new Gtk.Box({ spacing: 14 })
  facts.append(about)
  facts.append(numbers.widget)
  details.append(filename)
  details.append(facts)
  bottom.append(details)
  const previewButton = button("Preview", () => void startPreview())
  previewButton.tooltip_text = "Space or double-click previews a wallpaper."
  bottom.append(previewButton)
  const split = new Gtk.Box({ css_classes: ["monitor-apply"] })
  const applyOne = button("Apply to DP-1", () => void apply(target))
  split.append(applyOne)
  const monitorChoices = new Gio.Menu()
  const monitorAction = Gio.SimpleAction.new_stateful(
    "monitor",
    new GLib.VariantType("s"),
    new GLib.Variant("s", target),
  )
  const monitorActions = new Gio.SimpleActionGroup()
  monitorActions.add_action(monitorAction)
  const monitorMenu = new Gtk.PopoverMenu({
    css_classes: ["SoftMenu"],
    menu_model: monitorChoices,
    has_arrow: false,
  })
  monitorAction.connect("activate", (_action, value) => {
    if (!value) return
    target = value.get_string()[0]
    monitorAction.set_state(value)
    monitorMenu.popdown()
    updateButtons()
  })
  split.append(
    new Gtk.MenuButton({
      icon_name: "pan-down-symbolic",
      direction: Gtk.ArrowType.UP,
      popover: monitorMenu,
      tooltip_text: "Choose a monitor",
    }),
  )
  bottom.append(split)
  const applyAll = button("Apply to all", () => void apply(), "apply-all")
  applyAll.tooltip_text = "Enter applies the selected wallpaper to all monitors."
  bottom.append(applyAll)
  card.append(bottom)
  const [description, setDescription] = createState("")
  const [message, setMessage] = createState("")
  let messageTimer: Timer | undefined
  function showMessage(text: string, lasting = false) {
    messageTimer?.cancel()
    messageTimer = undefined
    setMessage(text)
    if (!text || lasting) return
    messageTimer = timeout(messageMs, () => {
      messageTimer = undefined
      setMessage("")
    })
  }

  const blurredCard = new BlurBehind()
  blurredCard.setup(card, cardRadius)
  const popup = PopupWindow({
    name: "wallpaper-picker",
    className: "WallpaperPicker",
    overlayGroup,
    child: blurredCard,
    open,
    growth: fromCenter,
    onClose: () => {
      // The preview shows the bar, whose popups open above it like above any other wallpaper.
      if (!preview) hide()
    },
    canDismiss: () => !colorOpen.peek() && !monitorMenu.visible,
    onOpenSettled: () => {
      const refresh = pendingRefresh
      pendingRefresh = undefined
      refresh?.()
    },
    size: () => cardSize,
    place(width, height) {
      const monitor = targetMonitor
      if (!monitor || !monitors().includes(monitor)) return
      const geometry = monitor.get_geometry()
      const x = Math.max(0, Math.round((geometry.width - width) / 2))
      const y = Math.max(0, Math.round((geometry.height - height) / 2))
      return { monitor, x, y }
    },
  })
  popup.window.insert_action_group("wallpaper", monitorActions)

  function monitors() {
    return app.get_monitors()
  }
  function outputs(): WallpaperOutput[] {
    return monitors()
      .map((monitor) => {
        const geometry = monitor.get_geometry()
        const bar = app.get_window(`bar-${monitor.connector}`)
        return {
          name: monitor.connector ?? "",
          width: geometry.width,
          height: geometry.height,
          barHeight: bar?.get_height() || 30,
          margin: 8,
        }
      })
      .filter((output) => output.name !== "")
  }
  function primary() {
    return outputs().some((output) => output.name === "DP-1") ? "DP-1" : (outputs()[0]?.name ?? "")
  }
  function remember() {
    saveTimer?.cancel()
    saveTimer = timeout(250, () => {
      wallpapers.save({ selected, search: search.text, scroll })
      saveTimer = undefined
    })
  }
  function updateButtons() {
    const current = wallpapers.current.peek()
    const available = Boolean(selected) && !wallpapers.busy.peek()
    const names = outputs().map((output) => output.name)
    applyOne.label = `Apply to ${target}`
    applyOne.sensitive = available && names.includes(target) && current[target] !== selected
    applyAll.sensitive =
      available && names.length > 0 && !names.every((name) => current[name] === selected)
    previewButton.sensitive =
      Boolean(image?.path === selected) && !openingPreview && !preview?.loading && !analyzing
    copy.sensitive = Boolean(configured)
    custom.sensitive = Boolean(configured) && !analyzing
    // These still describe the previous wallpaper until the next one is ready.
    const outdated = analyzing || Boolean(preview?.loading)
    for (const widget of [about, numbers.widget]) {
      if (outdated) widget.add_css_class("outdated")
      else widget.remove_css_class("outdated")
    }
    updateBookmark()
    preview?.update()
  }
  function savedColors() {
    return wallpapers.colors.peek()[selected] ?? []
  }
  function updateBookmark() {
    const saved = savedColors().includes(accent.toLowerCase())
    bookmark.sensitive = Boolean(configured) && !analyzing
    bookmark.active = saved
    bookmark.icon_name = saved ? "user-bookmarks-symbolic" : "bookmark-new-symbolic"
    bookmark.tooltip_text = saved
      ? "Remove this color from this wallpaper's saved colors"
      : "Save this color as an accent candidate for this wallpaper"
  }
  function resetCopyFeedback() {
    copyTimer?.cancel()
    copyTimer = undefined
    copy.label = "Copy"
  }
  function showNumbers() {
    const color = hoveredColor ?? focusedColor ?? selectedColor
    if (!color) return
    const main = primary()
    const samples = Object.entries(color.outputs).sort(
      ([first], [second]) => Number(second === main) - Number(first === main),
    )
    numbers.show(samples)
    numbers.widget.tooltip_text = [
      ...samples.map(
        ([output, sample]) =>
          `${output}: ${contrastLabel(sample)}. The lowest contrast behind the bar is ${sample.weak.toFixed(2)}:1, and ${Math.round(sample.coverage * 100)}% reaches 4.5:1.`,
      ),
      "The numbers assume this wallpaper on every monitor.",
      ...(samples.length > 1 ? [`Suggestions are chosen for ${main} first.`] : []),
    ].join("\n")
  }
  function syncColorEditor() {
    syncingColor = true
    try {
      // set_rgba can skip the editor when GTK's cached swatch already matches.
      colorEditor.activate_action(
        "color.customize",
        new GLib.Variant("(dddd)", [...rgb(accent), 1]),
      )
    } finally {
      syncingColor = false
    }
  }
  function updateColorStyle() {
    const brightness = luminance(rgb(accent))
    const textColor = contrast(brightness, 0) >= contrast(brightness, 1) ? "#000000" : "#ffffff"
    // A distinct selector makes GTK refresh the label immediately when its color changes.
    hex.name = `wallpaper-accent-${accent.slice(1)}`
    colorStyle.load_from_string(`
      ${paletteCss}
      #${hex.name} {
        background-color: ${accent}; color: ${textColor};
      }
    `)
  }
  function showAccent(color: AccentSuggestion, updateEditor = true) {
    if (accent !== color.hex) resetCopyFeedback()
    // The numbers follow the latest change, even while another swatch has the focus.
    hoveredColor = focusedColor = undefined
    accent = color.hex
    hex.label = accent
    updateColorStyle()
    hex.visible = true
    if (updateEditor && colorEditor.get_mapped()) syncColorEditor()
    if ([configured, ...suggestions].some((item) => item?.hex === accent))
      custom.remove_css_class("chosen")
    else custom.add_css_class("chosen")
    for (const swatch of swatches) {
      swatch.widget.label = swatch.color.hex === accent ? "✓" : ""
      if (swatch.color.hex === accent) swatch.widget.add_css_class("chosen")
      else swatch.widget.remove_css_class("chosen")
    }
    selectedColor = color
    showNumbers()
    updateBookmark()
    preview?.updateAccent()
  }
  function colorOption(color: AccentSuggestion, description: string) {
    const swatch = button("", () => showAccent(color), "swatch")
    swatch.tooltip_text = `${description}: ${color.hex}${color.source && color.source.hex !== color.hex ? ` · Based on ${color.source.hex}` : ""}`
    const motion = new Gtk.EventControllerMotion()
    motion.connect("enter", () => {
      hoveredColor = color
      showNumbers()
    })
    motion.connect("leave", () => {
      hoveredColor = undefined
      showNumbers()
    })
    swatch.add_controller(motion)
    const focus = new Gtk.EventControllerFocus()
    focus.connect("enter", () => {
      focusedColor = color
      showNumbers()
    })
    focus.connect("leave", () => {
      focusedColor = undefined
      showNumbers()
    })
    swatch.add_controller(focus)
    const colorClass = `wallpaper-color-${color.hex.slice(1)}`
    swatch.add_css_class(colorClass)
    const underline = new Gtk.Box({
      halign: Gtk.Align.CENTER,
      css_classes: ["contrast-underline", ratingClass(color.outputs[primary()])],
    })
    const option = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 7,
      css_classes: ["swatch-option"],
    })
    option.append(swatch)
    option.append(underline)
    swatches.push({ color, widget: swatch })
    return option
  }
  function renderPalette() {
    hoveredColor = focusedColor = undefined
    while (suggested.get_first_child()) suggested.remove(suggested.get_first_child()!)
    // The separator and the bookmark in front of the saved colors stay.
    const bookmarkIcon = shortlist.get_first_child()!.get_next_sibling()!
    while (bookmarkIcon.get_next_sibling()) shortlist.remove(bookmarkIcon.get_next_sibling()!)
    const colors = savedColors()
    shortlist.visible = colors.length > 0
    swatches.length = 0
    for (const [index, color] of [configured, ...suggestions].entries()) {
      if (!color) continue
      const description = color.source
        ? {
            wallpaper: "From wallpaper",
            adjusted: "Adjusted wallpaper color",
            companion: "Companion color",
          }[color.source.kind]
        : "Configured accent"
      const option = colorOption(color, description)
      if (index === 0) option.add_css_class("configured")
      suggested.append(option)
    }
    const wallpaper = selected
    for (const value of colors) {
      const color = scoreAccent(value, image?.path === selected ? image.histograms : [], primary())
      const option = colorOption(color, "Saved color")
      const swatch = option.get_first_child()!
      swatch.sensitive = Boolean(configured) && image?.path === selected
      swatch.tooltip_text += " · Right-click or Delete to remove"
      const context = new Gtk.GestureClick({
        button: Gdk.BUTTON_SECONDARY,
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
      })
      context.connect("pressed", (gesture) => {
        gesture.set_state(Gtk.EventSequenceState.CLAIMED)
        wallpapers.removeColor(wallpaper, value)
      })
      option.add_controller(context)
      const keys = new Gtk.EventControllerKey()
      keys.connect("key-pressed", (_controller, key: number) => {
        if (key !== Gdk.KEY_Delete && key !== Gdk.KEY_KP_Delete) return false
        wallpapers.removeColor(wallpaper, value)
        return true
      })
      option.add_controller(keys)
      shortlist.append(option)
    }
    paletteCss = swatches
      .map(
        ({ color }) =>
          `button.wallpaper-color-${color.hex.slice(1)} { background-color: ${color.hex}; }`,
      )
      .join("\n")
    updateColorStyle()
    const chosen = [configured, ...suggestions].find((color) => color?.hex === accent)
    if (chosen) showAccent(chosen)
    else if (configured && image?.path === selected)
      showAccent(scoreAccent(accent, image.histograms, primary()))
    updateBookmark()
  }
  function showFacts(text: string, rated = false) {
    setDescription(text)
    if (!rated) numbers.show([])
  }
  async function analyze() {
    resetCopyFeedback()
    setColorOpen(false)
    analysis?.cancel()
    const cancel = (analysis = new Gio.Cancellable())
    analyzing = true
    const path = selected
    const previousAccent = image?.path === path ? accent : undefined
    suggestions = []
    configured = undefined
    selectedColor = undefined
    hex.label = ""
    hex.visible = false
    renderPalette()
    filename.label = path ? GLib.path_get_basename(path) : "No wallpaper selected"
    filename.tooltip_text = path
    updateButtons()
    if (!path) {
      analyzing = false
      updateButtons()
      const query = search.text.trim()
      showFacts(query ? `No matches for "${query}".` : `No wallpapers in ${wallpapers.directory}.`)
      return
    }
    if (!description.peek()) setDescription("Checking contrast behind the bar…")
    try {
      const colors = theme.colors()
      const result = await images.analyze(path, outputs(), primary(), colors, cancel)
      if (cancel.is_cancelled() || selected !== path) return
      image = { path, ...result }
      suggestions = result.suggestions
      configured = result.configured
      accent = previousAccent ?? suggestions[0]?.hex ?? colors.accent
      renderPalette()
      showFacts(`${result.width} × ${result.height}`, true)
      updateButtons()
    } catch (cause) {
      if (!cancel.is_cancelled()) {
        console.error("Wallpaper analysis:", cause)
        showFacts("Could not analyze this image. Try another one.")
        preview?.showProblem("Could not analyze this image. Try another one.")
      }
    } finally {
      if (analysis === cancel) {
        analyzing = false
        updateButtons()
      }
    }
  }
  function select(path: string) {
    if (path === selected && image?.path === path) return
    if (openingPreview || preview) endPreview(false)
    selected = path
    remember()
    if (open.peek()) void analyze()
    updateButtons()
  }
  function renderFiles() {
    if (!loaded) return
    const query = search.text.trim().toLowerCase()
    const paths = wallpapers.files
      .peek()
      .filter((path) => GLib.path_get_basename(path).toLowerCase().includes(query))
    matchCount.label = String(paths.length)
    matchCount.visible = query !== ""
    const preferred = selected || wallpapers.current.peek()[primary()]
    const path = paths.includes(preferred) ? preferred : (paths[0] ?? "")
    changingSelection = true
    if (
      paths.length !== renderedPaths.length ||
      paths.some((path, index) => path !== renderedPaths[index])
    ) {
      renderedPaths = paths
      selection.model = Gtk.StringList.new(paths)
    }
    selection.selected = path ? paths.indexOf(path) : Gtk.INVALID_LIST_POSITION
    changingSelection = false
    select(path)
  }
  selection.connect("notify::selected-item", () => {
    if (!changingSelection)
      select((selection.selected_item as Gtk.StringObject | null)?.string ?? "")
  })
  function cancelScrollRestore() {
    for (const tick of pendingTicks) scroller.remove_tick_callback(tick)
    pendingTicks.clear()
    restoringScroll = false
  }
  search.connect("search-changed", () => {
    cancelScrollRestore()
    scroll = 0
    scroller.vadjustment.value = 0
    renderFiles()
    remember()
  })
  scroller.vadjustment.connect("value-changed", () => {
    if (open.peek() && loaded && !restoringScroll) {
      scroll = scroller.vadjustment.value
      remember()
    }
  })

  async function apply(output?: string) {
    if (await wallpapers.apply(selected, output))
      showMessage(
        `Wallpaper applied to ${output ?? "all monitors"}. Your configured accent is unchanged.`,
      )
  }
  function endPreview(showPicker = true) {
    if (message.peek() === previewLoading) showMessage("")
    setColorOpen(false)
    openingPreview?.cancel()
    openingPreview = undefined
    const previous = preview
    preview = undefined
    previous?.dispose()
    if (previous && showPicker && popup.showImmediate()) {
      setOpen(true)
      previewButton.grab_focus()
    }
    updateButtons()
  }
  async function startPreview() {
    setColorOpen(false)
    if (!selected || preview || openingPreview) return
    const monitor = monitors().find((candidate) => candidate.connector === target) ?? monitors()[0]
    const bar = app.get_window(`bar-${monitor?.connector}`) as Astal.Window | null
    if (!monitor || !bar?.get_child()) {
      showMessage("The bar is unavailable for preview.")
      return
    }
    const cancel = (openingPreview = new Gio.Cancellable())
    updateButtons()
    showMessage(previewLoading, true)
    try {
      const geometry = monitor.get_geometry()
      const texture = await images.preview(
        selected,
        Math.max(geometry.width, geometry.height) * monitor.get_scale_factor(),
        cancel,
      )
      if (cancel.is_cancelled() || !open.peek()) return
      preview = createWallpaperPreview({
        monitor,
        bar,
        texture,
        path: selected,
        paths: renderedPaths,
        images,
        colors: {
          palette: paletteScroller,
          custom,
          value: colorValue,
          numbers,
          current: () => accent,
          select: (hex, updateEditor) => {
            if (image?.path === selected)
              showAccent(scoreAccent(hex, image.histograms, primary()), updateEditor)
          },
          ready: () => !analyzing && image?.path === selected,
          editorOpen: () => colorOpen.peek(),
          closeEditor: () => setColorOpen(false),
        },
        setTheme: (color) => theme.set(color),
        onSelect: (path) => {
          selected = path
          changingSelection = true
          selection.selected = renderedPaths.indexOf(path)
          changingSelection = false
          remember()
          void analyze()
        },
        onClose: () => endPreview(),
        onLoadingChanged: updateButtons,
      })
      preview.present()
      pendingRefresh = undefined
      popup.hideImmediate()
      setOpen(false)
    } catch (cause) {
      if (!cancel.is_cancelled()) {
        console.error("Wallpaper preview:", cause)
        showMessage("Could not open the fullscreen preview.")
      }
      if (openingPreview === cancel) endPreview(false)
    } finally {
      if (openingPreview === cancel) {
        openingPreview = undefined
        if (message.peek() === previewLoading) showMessage("")
      }
      updateButtons()
    }
  }

  function hide(immediate = false) {
    const wasOpen = open.peek()
    const wasActive = wasOpen || Boolean(preview || openingPreview)
    pendingRefresh = undefined
    resetCopyFeedback()
    openRequest++
    analysis?.cancel()
    cancelScrollRestore()
    setColorOpen(false)
    if (monitorMenu.visible) monitorMenu.popdown()
    endPreview(false)
    const hadPendingSave = Boolean(saveTimer)
    saveTimer?.cancel()
    saveTimer = undefined
    if (wasActive || hadPendingSave) wallpapers.save({ selected, search: search.text, scroll })
    if (immediate) popup.hideImmediate()
    if (wasOpen) setOpen(false)
  }
  function focusGrid() {
    grid.grab_focus()
    if (selection.selected !== Gtk.INVALID_LIST_POSITION)
      grid.scroll_to(selection.selected, Gtk.ListScrollFlags.FOCUS, null)
  }
  function hasFocus(widget: Gtk.Widget) {
    // Wrapping internal grid rows can defer their teardown until JS garbage collection.
    return Boolean(widget.get_state_flags() & Gtk.StateFlags.FOCUS_WITHIN)
  }
  const keys = new Gtk.EventControllerKey({ propagation_phase: Gtk.PropagationPhase.CAPTURE })
  keys.connect(
    "key-pressed",
    (_controller, key: number, _code: number, state: Gdk.ModifierType) => {
      if (!open.peek()) return false
      if (key === Gdk.KEY_Escape) {
        if (colorOpen.peek()) setColorOpen(false)
        else if (monitorMenu.visible) monitorMenu.popdown()
        else hide()
        return true
      }
      if (colorOpen.peek() || monitorMenu.visible) return false
      const browsing = hasFocus(grid)
      const searching = hasFocus(search)
      const modifiers =
        state &
        (Gdk.ModifierType.CONTROL_MASK |
          Gdk.ModifierType.ALT_MASK |
          Gdk.ModifierType.SUPER_MASK |
          Gdk.ModifierType.HYPER_MASK |
          Gdk.ModifierType.META_MASK)
      if (modifiers === Gdk.ModifierType.CONTROL_MASK && (key === Gdk.KEY_f || key === Gdk.KEY_F)) {
        search.grab_focus()
        search.select_region(0, -1)
        return true
      }
      if (browsing && !modifiers) {
        const character = String.fromCodePoint(Gdk.keyval_to_unicode(key))
        if (/^[\p{L}\p{N}]$/u.test(character)) {
          search.grab_focus()
          search.text = character
          search.set_position(-1)
          return true
        }
      }
      if (key === Gdk.KEY_Down && searching) {
        focusGrid()
        return true
      }
      if (key === Gdk.KEY_space && browsing) {
        void startPreview()
        return true
      }
      if ((key === Gdk.KEY_Return || key === Gdk.KEY_KP_Enter) && (searching || browsing)) {
        renderFiles()
        if (applyAll.sensitive) void apply()
        return true
      }
      return false
    },
  )
  popup.window.add_controller(keys)
  createEffect(() => {
    wallpapers.files()
    renderFiles()
  })
  createEffect(() => {
    wallpapers.colors()
    renderPalette()
    updateButtons()
  })
  createEffect(() => {
    wallpapers.current()
    wallpapers.busy()
    for (const cell of cells.values()) updateBadge(cell)
    updateButtons()
  })
  createEffect(() => {
    about.label =
      wallpapers.error() || (wallpapers.busy() ? "Applying wallpaper…" : message() || description())
    about.tooltip_text = about.label
  })

  function show(requestedMonitor?: Gdk.Monitor) {
    const request = ++openRequest
    const monitor =
      requestedMonitor ??
      monitors().find((candidate) => candidate.connector === focusedOutput()) ??
      monitors().find((candidate) => candidate.connector === "DP-1") ??
      monitors()[0]
    if (!monitor) return
    targetMonitor = monitor
    target = monitor.connector ?? target
    const geometry = monitor.get_geometry()
    const desiredWidth = Math.min(1280, geometry.width - 80)
    const desiredHeight = Math.min(1144, geometry.height - 80)
    card.width_request = desiredWidth
    card.height_request = desiredHeight
    const [minWidth] = card.measure(Gtk.Orientation.HORIZONTAL, -1)
    const width = Math.max(desiredWidth, minWidth)
    const [minHeight] = card.measure(Gtk.Orientation.VERTICAL, width)
    const height = Math.max(desiredHeight, minHeight)
    cardSize = { width, height }
    const gridWidth = width - 2 * cardPadding - scrollbarWidth
    const columns = Math.max(1, Math.floor(gridWidth / 290))
    grid.min_columns = 1
    grid.max_columns = columns
    grid.min_columns = columns
    const columnWidth = (gridWidth - thumbnailGap * (columns - 1)) / columns
    thumbnailHeight = Math.round(((columnWidth - 2 * thumbnailPadding) * 9) / 16)
    for (const cell of cells.values()) cell.picture.height_request = thumbnailHeight
    monitorChoices.remove_all()
    monitorAction.set_state(new GLib.Variant("s", target))
    for (const output of outputs()) {
      const item = Gio.MenuItem.new(
        `${output.name}${output.name === primary() ? " · Main" : ""}`,
        null,
      )
      item.set_action_and_target_value("wallpaper.monitor", new GLib.Variant("s", output.name))
      monitorChoices.append_item(item)
    }
    const restore = scroll
    const warm = loaded
    restoringScroll = !warm
    const sync = () => {
      void (async () => {
        await wallpapers.refresh()
        if (request !== openRequest || !open.peek()) return
        loaded = true
        // File-version checks invalidate replaced images without dropping warm caches.
        for (const cell of cells.values()) {
          cell.cancel?.cancel()
          cell.requested = ""
        }
        thumbnailRevision++
        const previousAnalysis = analysis
        const browsing = hasFocus(grid)
        renderFiles()
        if (browsing) focusGrid()
        if (analysis === previousAnalysis) void analyze()
        if (!open.peek() || warm) return
        // Wait for the new model's allocations before restoring the adjustment.
        let frames = 0
        const tick = scroller.add_tick_callback(() => {
          if (++frames < 2) return true
          pendingTicks.delete(tick)
          scroller.vadjustment.value = Math.min(
            restore,
            Math.max(0, scroller.vadjustment.upper - scroller.vadjustment.page_size),
          )
          scroll = scroller.vadjustment.value
          restoringScroll = false
          return false
        })
        // A hidden window may not produce a frame before shutdown.
        pendingTicks.add(tick)
      })()
    }
    pendingRefresh = warm ? sync : undefined
    setOpen(true)
    grid.grab_focus()
    if (!warm) sync()
  }
  onCleanup(() => {
    colorEditor.disconnect(colorChanged)
    messageTimer?.cancel()
    hide(true)
    for (const signal of [factorySetup, factoryBind, factoryUnbind, factoryTeardown])
      factory.disconnect(signal)
    for (const cell of cells.values()) cell.cancel?.cancel()
    cells.clear()
    grid.model = null
    grid.factory = null
    disconnectThumbnails()
    blurredCard.teardown()
    blurredColorCard.teardown()
    Gtk.StyleContext.remove_provider_for_display(display, colorStyle)
  })
  return {
    open(monitor: Gdk.Monitor) {
      hide(true)
      show(monitor)
    },
    toggle() {
      if (open.peek() || preview || openingPreview) hide()
      else show()
    },
    close: () => hide(),
    endPreview,
    reloadCss(next: string) {
      theme.reload(next)
      if (loaded && (open.peek() || preview)) void analyze()
    },
  }
}
