import GLib from "gi://GLib?version=2.0"
import { Gtk } from "ags/gtk4"
import {
  wait,
  check,
  widgets,
  clickPopup,
  popupButton,
  notify,
  type NotificationFixture,
} from "./harness"

export async function content({ service, window }: NotificationFixture) {
  const musicHints = { transient: new GLib.Variant("b", true) }
  const music = await notify("Stopped", 0, 0, musicHints, [], "")
  await wait(250)
  const stoppedHeight = window.get_height()
  const musicCard = widgets(window).find((widget) => widget.has_css_class("NotificationCard"))!
  const artwork = widgets(musicCard).find((widget) => widget.has_css_class("notification-artwork"))!
  const musicContent = popupButton(musicCard, "notification-content")
  const [, stoppedText] = musicContent.compute_bounds(musicCard)
  const [, stoppedArtwork] = artwork.compute_bounds(musicCard)
  check(
    stoppedArtwork.get_height() > stoppedText.get_height() &&
      Math.abs(
        stoppedText.get_y() +
          stoppedText.get_height() / 2 -
          stoppedArtwork.get_y() -
          stoppedArtwork.get_height() / 2,
      ) <= 1,
    "A short popup's text must be vertically centered beside its artwork",
  )
  await notify(
    "A song title that wraps onto a second line",
    music,
    0,
    musicHints,
    [],
    "Artist with a long name\nAlbum with a long name",
  )
  await wait(250)
  check(
    window.get_height() > stoppedHeight,
    "Replacing stopped with music taller than its thumbnail must grow the popup",
  )
  const [musicPlaced, musicBounds] = musicCard.compute_bounds(window)
  check(
    musicPlaced && musicBounds.get_y() + musicBounds.get_height() <= window.get_height(),
    "A replacement's bottom border must stay inside the popup surface",
  )
  const musicScroll = window.child as Gtk.ScrolledWindow
  check(
    musicScroll.vadjustment.upper <= musicScroll.vadjustment.page_size,
    "A short music notification must fit without scrolling",
  )
  await notify("Stopped", music, 0, musicHints, [], "")
  await wait(250)
  check(
    window.get_height() === stoppedHeight,
    "Replacing music with stopped must shrink the popup again",
  )
  await notify("Stopped", music, 0, musicHints, [], "")
  await notify(
    "A song title that wraps onto a second line",
    music,
    0,
    musicHints,
    [],
    "Artist — Album",
  )
  await wait(250)
  const [, rapidBounds] = musicCard.compute_bounds(window)
  check(
    rapidBounds.get_y() + rapidBounds.get_height() <= window.get_height() &&
      window.get_height() >= stoppedHeight,
    "Back-to-back music updates must fit the final notification including its border",
  )
  await notify(
    "Long music information",
    music,
    0,
    musicHints,
    [],
    "Album information\n".repeat(300),
  )
  await wait(250)
  const musicBody = widgets(musicCard).find((widget) =>
    widget.has_css_class("notification-body"),
  ) as Gtk.Label
  const musicToggle = popupButton(musicCard, "notification-expand")
  check(
    musicBody.get_layout().get_line_count() <= 2,
    "Collapsed previews must stay within two lines even across many paragraphs",
  )
  check(
    musicToggle.get_mapped() && musicToggle.label === "Expand",
    "Long actionless popups must offer Expand",
  )
  const [, moreBounds] = musicToggle.compute_bounds(musicCard)
  const [, previewBounds] = musicBody.compute_bounds(musicCard)
  const [, previewArtwork] = artwork.compute_bounds(musicCard)
  check(
    moreBounds.get_y() >= previewArtwork.get_y() + previewArtwork.get_height() &&
      moreBounds.get_y() >= previewBounds.get_y() + previewBounds.get_height(),
    "Expand must sit below both the artwork and the text preview",
  )
  check(
    Math.abs(
      moreBounds.get_x() +
        moreBounds.get_width() -
        previewBounds.get_x() -
        previewBounds.get_width(),
    ) <= 1,
    "Expand without actions must align with the right edge of the text",
  )
  musicToggle.grab_focus()
  clickPopup(musicCard, musicToggle)
  musicToggle.emit("clicked")
  await wait(250)
  const musicLess = popupButton(musicCard, "notification-collapse")
  check(
    service.snapshot.peek().popups.some((entry) => entry.id === music) &&
      musicLess.get_mapped() &&
      !musicToggle.get_mapped(),
    "Expand must expand an actionless popup without dismissing it",
  )
  check(musicLess.is_focus(), "Expanding must retain keyboard focus on Collapse")
  const [, lessBounds] = musicLess.compute_bounds(musicCard)
  const [, bodyBounds] = musicBody.compute_bounds(musicCard)
  check(lessBounds.get_y() < bodyBounds.get_y(), "Collapse must remain above long expanded text")
  const [, expandedText] = musicContent.compute_bounds(musicCard)
  const [, expandedArtwork] = artwork.compute_bounds(musicCard)
  check(
    Math.abs(expandedArtwork.get_y() - expandedText.get_y()) <= 1,
    "Expanded artwork must stay at the top beside the title instead of floating down the body",
  )
  check(
    window.get_height() <= window.gdkmonitor.get_geometry().height - 24 &&
      musicScroll.vadjustment.upper > musicScroll.vadjustment.page_size,
    "Content larger than the screen must remain height-bounded and scrollable",
  )
  musicLess.emit("clicked")
  await wait(150)
  check(
    musicBody.get_layout().get_line_count() <= 2 &&
      musicToggle.get_mapped() &&
      !musicLess.get_mapped(),
    "Collapse must restore the compact preview",
  )
  check(musicToggle.is_focus(), "Collapsing must return keyboard focus to Expand")
  clickPopup(musicCard, musicContent)
  musicContent.emit("clicked")
  await wait(100)
  check(
    service.snapshot.peek().popups.some((entry) => entry.id === music) &&
      musicBody.lines === -1 &&
      musicLess.get_mapped(),
    "Long actionless popup text must expand instead of dismissing the notification",
  )
  musicContent.emit("clicked")
  await wait(100)
  check(
    service.snapshot.peek().popups.some((entry) => entry.id === music) &&
      Number(musicBody.lines) === 2 &&
      musicToggle.get_mapped(),
    "Expanded actionless popup text must collapse instead of dismissing the notification",
  )
  musicContent.emit("clicked")
  await notify("Stopped", music, 0, musicHints, [], "")
  await wait(250)
  check(
    window.get_height() === stoppedHeight,
    "Collapsing and replacing long content must reclaim the popup height",
  )
  check(
    !musicToggle.get_mapped(),
    "Short replacement text must not retain an unnecessary Expand control",
  )
  check(musicBody.lines === 2, "Replacement content must start collapsed again")
  service.dismiss(music)
  await wait(250)
}
