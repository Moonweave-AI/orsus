/** Navigation destinations shared by the store and its client surfaces. */
/** Space destinations that do not change the selected Session's working directory. */
export type SpaceDestination =
  | 'all'
  | 'create'
  | 'settings-folders'
  | 'members-invite'
  | 'home'
  | 'search'
  | 'inbox'
  | 'tasks'
  | 'members'
  | 'mounts'
  | 'settings'
  | 'trash'
  | 'templates'
  | 'external'
  | 'agent'
  | 'help'
/** What the Space panel's main area shows; search and project linking open over it, and files have their own panel. */
export type SpaceSurface = Exclude<SpaceDestination, 'search' | 'mounts'> | 'page' | 'reference'

/**
 * Choose the surface shown after the acting person changes. A surface bound to
 * the previous person's selection becomes the landing, and the invitation form
 * closes to the member list. The open page is checked again after the refresh.
 * @param surface - the previous person's surface; absent reads as the open page.
 * @returns the surface the next person starts on.
 */
export function surfaceForNextActor(surface: SpaceSurface | undefined): SpaceSurface | undefined {
  switch (surface) {
    case 'agent':
    case 'external':
    case 'reference': return 'home'
    case 'members-invite': return 'members'
    default: return surface
  }
}
