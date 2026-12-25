/** Whether the signed-in member may change anything in the Space. */

/** Workspace person records as the viewer checks read them. */
type PeopleRecords = readonly Readonly<Record<string, unknown>>[]
  | readonly { readonly self: boolean; readonly spaceRole?: string | undefined }[]

/**
 * The Sessions a signed-in viewer (`guest`) may act in through an approved edit request.
 * @param people - workspace person records, or nothing before they load.
 * @returns the granted Session ids, empty when none; undefined when the signed-in member is not a viewer.
 */
export function viewerSessionGrants(people: PeopleRecords): readonly string[] | undefined {
  const self = (people as readonly Readonly<Record<string, unknown>>[])
    .find(person => person['self'] === true && person['spaceRole'] === 'guest')
  if (self === undefined) return undefined
  const granted: unknown = self['grantedSessions']
  return Array.isArray(granted) ? granted.filter((id): id is string => typeof id === 'string') : []
}

/**
 * Whether the signed-in member is a viewer (`guest`) of the Space, whose changes the Host refuses. With a Session id,
 * whether they are a viewer of that Session: an approved edit request lets them act in it. Pages disable their editing
 * controls with this; the Host remains the authority.
 * @param people - workspace person records, or nothing before they load.
 * @param sessionId - Session the control acts in; omit it for anything a Session grant does not cover.
 * @returns true for a signed-in guest without a grant on that Session.
 */
export function isSpaceViewer(people: PeopleRecords, sessionId?: string): boolean {
  const granted = viewerSessionGrants(people)
  return granted !== undefined && (sessionId === undefined || !granted.includes(sessionId))
}
