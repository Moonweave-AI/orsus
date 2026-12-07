/** Dependency-free IPC names shared with the sandboxed mandatory-update preload. */
export const MANDATORY_IPC = {
  status: 'orsus-desktop:mandatory-status', state: 'orsus-desktop:mandatory-state', action: 'orsus-desktop:mandatory-action',
} as const
