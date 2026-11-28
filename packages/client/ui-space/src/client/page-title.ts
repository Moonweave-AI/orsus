/** Display titles for Space pages whose stored title is empty. */

/**
 * Resolve the title shown for a page.
 * A page created without a name stores an empty title so that every locale shows its own placeholder.
 * @param title - stored page title.
 * @param placeholder - localized placeholder for an unnamed page.
 * @returns the stored title, or the placeholder when the stored title is blank.
 */
export function displayPageTitle(title: string, placeholder: string): string {
  return title.trim() === '' ? placeholder : title
}
