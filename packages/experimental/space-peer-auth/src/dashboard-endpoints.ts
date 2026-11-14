/** Exact unary dashboard routes that can carry a verified Space proof. */

/** Dashboard page routes. Each method is listed separately so a sibling method stays off the proof. */
export const dashboardPageEndpoints = [
  'dashboardPage/list',
  'dashboardPage/get',
  'dashboardPage/create',
  'dashboardPage/save',
  'dashboardPage/rewriteSummary',
] as const
