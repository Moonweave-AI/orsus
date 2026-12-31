/**
 * The shared controls that the welcome page and the screen bar take from other Client packages. The Desktop bundle maps
 * the package entry of `@moonweaveai/orsus-client-ui-primitives` to this module, because it runs before the Client
 * packages have a `lib/`. A control missing here fails the build by name.
 */
export { ActivityGlyph } from '@moonweaveai/orsus-client-ui-primitives/src/ActivityGlyph.tsx'
export { ErrorBar } from '@moonweaveai/orsus-client-ui-primitives/src/ErrorBar.tsx'
export { MenuSurface } from '@moonweaveai/orsus-client-ui-primitives/src/MenuSurface.tsx'
export { parseGfm } from '@moonweaveai/orsus-client-ui-primitives/src/markdown/parse.ts'
export { StepList, StepPicture } from '@moonweaveai/orsus-client-ui-primitives/src/StepList.tsx'
