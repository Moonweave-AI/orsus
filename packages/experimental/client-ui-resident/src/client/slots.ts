/** Slot declaration for the resident profile page. */

/** Owner props of the resident profile slot. */
export interface ResidentProfileOwnerProps {
  /** The resident whose profile the page shows; a plain string because the controller's wire types are unbranded. */
  readonly residentId: string
  /** Navigate to an authorized thread session supplied by the profile controller. */
  readonly openSession?: ((id: string) => void) | undefined
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Profile and memory page of one resident agent. A page that knows a member is a resident renders this slot
     * with the resident id; without an occupant the slot renders nothing.
     */
    'resident.profile': { kind: 'single'; scope: 'root'; owner: ResidentProfileOwnerProps }
  }
}
