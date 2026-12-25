/** Consumer-owned navigation for Markdown links. */
import { createContext, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { ImageLightboxLabels } from '../ImageLightbox.tsx'

/**
 * Handle one sanitized absolute HTTP(S) URL selected from Markdown.
 * @param href - destination URL.
 */
export type MarkdownExternalLinkHandler = (href: string) => void

/**
 * Filter or rewrite a link destination before an anchor is drawn.
 * Return `false` or `undefined` to refuse the address and render the link text as inert prose;
 * return `true` to keep `href`, or a sanitized URL string to replace it.
 * @param href - destination URL that passed baseline protocol checks.
 * @returns acceptance boolean, replacement URL string, or undefined to refuse.
 */
export type MarkdownUrlFilter = (href: string) => boolean | string | undefined

/** Optional metadata accompanying an interactive widget action prompt. */
export interface MarkdownActionPromptMeta {
  /** Human-readable label shown on the clicked action button. */
  readonly label?: string | undefined
  /** Optional identifier declared in the widget action spec. */
  readonly id?: string | undefined
}

/**
 * Handle an interactive follow-up action button click inside a rich Markdown widget.
 * @param prompt - Follow-up prompt text to prefill or submit in the enclosing conversation.
 * @param meta - Optional label and identifier metadata from the clicked action.
 */
export type MarkdownActionPromptHandler = (prompt: string, meta?: MarkdownActionPromptMeta) => void

/** Navigation capabilities supplied by the nearest Markdown owner. */
export interface MarkdownDelegate {
  /** Handle an authored internal fragment; return false to retain native fragment navigation. */
  readonly openInternalLink?: ((href: string) => boolean) | undefined
  /** Image previews for decoded local paths in this owner's workspace. */
  readonly fileImages?: {
    resolve: (path: string) => string | undefined
    labels: ImageLightboxLabels & { open: string; loading: string; failed: string }
  } | undefined
  /**
   * For text from outside: an absolute HTTP(S) image is not requested until the reader activates a button with this
   * label. Absent handlers draw such images directly.
   */
  readonly holdRemoteImages?: ((host: string, alt: string) => string) | undefined
  /** Ordinary HTTP(S) activation; absent handlers retain native anchor behavior. */
  readonly openExternalLink?: MarkdownExternalLinkHandler | undefined
  /**
   * Open a decoded local destination from settled Markdown; absent handlers leave plain text.
   * @param path - Absolute or workspace-relative file path.
   * @param options - First line to reveal when the destination specifies a line or range.
   */
  readonly openFile?: ((path: string, options?: { line?: number }) => void) | undefined
  /** Interactive follow-up prompt handler for rich widget action buttons. */
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
  /** Optional caller filter deciding whether a link destination may render as a live anchor. */
  readonly filterUrl?: MarkdownUrlFilter | undefined
}

const MarkdownDelegateContext = createContext<MarkdownDelegate>({})

/** Props for one Markdown navigation scope. */
export interface MarkdownDelegateProviderProps extends MarkdownDelegate {
  readonly children: ReactNode
}

/**
 * Scope Markdown navigation without threading callbacks through renderers.
 * Nested providers replace the enclosing capabilities. Handler changes reach cached links.
 * @param props - Child tree and its file, HTTP(S) link, and widget action handlers.
 * @returns the scoped child tree.
 */
export function MarkdownDelegateProvider({
  children,
  openExternalLink,
  openInternalLink,
  openFile,
  fileImages,
  onActionPrompt,
  holdRemoteImages,
  filterUrl,
}: MarkdownDelegateProviderProps): ReactNode {
  const delegate = useMemo(
    () => ({ openExternalLink, openInternalLink, openFile, fileImages, onActionPrompt, holdRemoteImages, filterUrl }),
    [openExternalLink, openInternalLink, openFile, fileImages, onActionPrompt, holdRemoteImages, filterUrl],
  )
  return (
    <MarkdownDelegateContext.Provider value={delegate}>
      {children}
    </MarkdownDelegateContext.Provider>
  )
}

/**
 * Read the nearest Markdown navigation capabilities.
 * @returns Owner callbacks, or an empty delegate outside a provider.
 */
export function useMarkdownDelegate(): MarkdownDelegate {
  return useContext(MarkdownDelegateContext)
}
