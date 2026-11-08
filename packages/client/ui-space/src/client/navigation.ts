/** Navigation destinations shared by the store and its client surfaces. */
/** Space destinations that do not change the selected Session's working directory. */
export type SpaceDestination =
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
