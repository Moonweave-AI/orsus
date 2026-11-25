/** Slot declaration for the resident profile page. */

/** Owner props of the resident profile slot. */
export interface ResidentProfileOwnerProps {
  /** The resident whose profile the page shows; a plain string because the controller's wire types are unbranded. */
  readonly residentId: string
  /** Return to the page that opened the profile. */
  readonly goBack?: (() => void) | undefined
  /** Circle label supplied by the owning organization page. */
  readonly circleName?: string | undefined
  /** Navigate to an authorized thread session supplied by the profile controller. */
  readonly openSession?: ((id: string) => void) | undefined
  /** Open a native Workspace conversation with a proposed charter prompt. */
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Profile and memory page of one resident agent. A page that knows a member is a resident renders this slot
     * with the resident id; without an occupant the slot renders nothing.
     */
    'resident.profile': { kind: 'single'; scope: 'root'; owner: ResidentProfileOwnerProps }
    /** Profile embedded in the Members & Agents directory. */
    'resident.profile.directory': { kind: 'single'; scope: 'root'; owner: ResidentProfileOwnerProps }
  }
}
