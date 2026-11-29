/** Exact unary automation-editor routes that can carry a verified Space proof. */

/** Automation editor routes. Each method is listed separately so a sibling method stays off the proof. */
export const automationPageEndpoints = [
  'automationsPage/list',
  'automationsPage/listRevisions',
  'automationsPage/restoreRevision',
  'automationsPage/save',
  'automationsPage/deleteRule',
  'automationsPage/disable',
  'automationsPage/test',
  'automationsPage/history',
  'automationsPage/previewRunNow',
  'automationsPage/runNow',
] as const
