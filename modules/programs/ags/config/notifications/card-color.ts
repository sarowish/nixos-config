import { isGrey } from "../services/strongest-color"

/**
 * The colour of a notification's card, as hex, or null for the accent. An app's icon decides, even
 * if it's in greys, so that all cards of an app look alike. `icon` is the colour of the icon, or
 * undefined without one.
 */
export function cardColor(icon: string | null | undefined, picture: string | null) {
  if (icon === undefined) return picture
  return icon === null || isGrey(icon) ? null : icon
}
