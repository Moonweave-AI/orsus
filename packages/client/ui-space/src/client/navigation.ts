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
/** What the Space panel's main area shows; search and project linking open over it. */
export type SpaceSurface = Exclude<SpaceDestination, 'search'> | 'page' | 'reference'
