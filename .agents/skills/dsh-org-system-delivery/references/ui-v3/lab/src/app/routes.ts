/** Canonical routes. Domain builders register screens on these (add sub-routes freely under them). */
export const ROUTES = {
  home: '/home', inbox: '/inbox', planner: '/planner', chat: '/chat', org: '/org', members: '/members', workforce: '/workforce',
  work: '/work', goals: '/goals', automations: '/automations', signals: '/signals', dashboards: '/dashboards', plugins: '/plugins', settings: '/settings',
  newSession: '/session/new', session: (id: string) => `/session/${id}`,
  welcome: '/entry/welcome', signIn: '/entry/sign-in', onboarding: '/entry/onboarding', newSpace: '/space/new',
  foundations: '/system/foundations', catalog: '/system/catalog',
} as const
