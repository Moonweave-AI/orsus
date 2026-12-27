/** Drawings of faces: a resting face is an image that holds its drawing, a moving one is the drawing itself. */

const read = new Map<string, SVGSVGElement>()

/**
 * Read the drawing of one face.
 * @param face - the face, or an element that holds one.
 * @returns the drawing.
 */
export function drawingOf(face: Element): SVGSVGElement {
  const shown = face.matches('img, svg') ? face : face.querySelector('img[src^="data:image/svg"], svg')
  if (shown === null) throw new Error('no face')
  if (!(shown instanceof HTMLImageElement)) return shown as SVGSVGElement
  // The attribute as written: the `src` property parses the whole address again on every read.
  const source = shown.getAttribute('src') ?? ''
  const known = read.get(source)
  if (known !== undefined) return known
  const host = document.createElement('div')
  host.innerHTML = decodeURIComponent(source.slice(source.indexOf(',') + 1))
  const drawing = host.querySelector('svg')
  if (drawing === null) throw new Error('the image holds no drawing')
  read.set(source, drawing)
  return drawing
}
