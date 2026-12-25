/** Apple device detection for hiddenInset-titlebar layout variants and key symbols. */

/**
 * Whether the client runs in the macOS desktop shell: the Electron preload
 * marks `<html>` with `data-platform="darwin"`; plain web never sets it.
 * Read at render time — the mark may arrive as late as DOMContentLoaded.
 * @returns true only inside the macOS Electron shell.
 */
export function isDarwinDesktop(): boolean {
  return document.documentElement.dataset.platform === 'darwin'
}

/**
 * Whether the visiting device labels its keys with macOS symbols. The desktop shell's mark wins over the browser's name.
 * @returns true on Mac, iPhone and iPad.
 */
export function isAppleDevice(): boolean {
  return /darwin|mac|iphone|ipad/iu.test(document.documentElement.dataset.platform ?? navigator.platform)
}
