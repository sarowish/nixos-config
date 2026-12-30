import { isGrey, type CoverColors } from "../services/strongest-color"

/**
 * The colours of a notification's card, or null for the accent. An app's icon decides, even if it's
 * in greys, so that all cards of an app look alike. `icon` is the colour of the icon, as hex, or
 * undefined without one.
 */
export function cardColors(
  icon: string | null | undefined,
  picture: CoverColors | null,
): CoverColors | null {
  if (icon === undefined) return picture
  return icon === null || isGrey(icon) ? null : { color: icon, dark: icon }
}
