/** Slot declaration for the resident profile page. */
import type { ReactNode } from 'react'

/** Lifecycle status reported by the owning Workforce directory. */
export type ResidentProfileLifecycle = 'assembly' | 'probation' | 'active' | 'improvement' | 'dormant' | 'offboarding' | 'archived'

/** An accepted Workforce probation awaiting the resident runtime transition. */
export interface ResidentActivationPending {
  /** Resume the recorded evaluation when the current caller can retry it. */
  readonly retry?: ((signal: AbortSignal) => Promise<boolean>) | undefined
}

/**
 * Owner props of the resident profile slot. The two-tab profile uses `residentId`, `goBack`, `openSession`,
 * `showInOrganization`, and `extraActions`; it ignores the other fields.
 */
export interface ResidentProfileOwnerProps {
  /** The resident whose profile the page shows; a plain string because the controller's wire types are unbranded. */
  readonly residentId: string
  /** Return to the page that opened the profile. */
  readonly goBack?: (() => void) | undefined
  /** Circle label supplied by the owning organization page. */
  readonly circleName?: string | undefined
  /** Open the autonomy tab when following a role's autonomy control. */
  readonly initialTab?: 'autonomy' | undefined
  /** Navigate to an authorized thread session supplied by the profile controller. */
  readonly openSession?: ((id: string) => void) | undefined
  /** Open a native Workspace conversation with a proposed charter prompt. */
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
  /** Reveal this resident's assignment in the organization chart when one is visible. */
  readonly showInOrganization?: (() => void) | undefined
  /** Open the native offboarding creator with this resident as the target. */
  readonly openOffboarding?: ((name: string) => void) | undefined
  /** Applied Workforce lifecycle state when supplied by the directory. */
  readonly lifecycle?: ResidentProfileLifecycle | undefined
  /** Find a recorded passing result if the resident runtime is still in probation. */
  readonly loadActivation?: ((signal: AbortSignal) => Promise<ResidentActivationPending | null>) | undefined
  /** Authorized profile actions supplied by the owning page. */
  readonly extraActions?: ReactNode
}

/** Target and verified Space lease for the charter editor in a native Conversation. */
export interface ResidentCharterOwnerProps {
  readonly residentId: string
  readonly accessSignal: AbortSignal
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * Profile of one resident agent. A page that knows a member is a resident renders this slot
     * with the resident id; without an occupant the slot renders nothing.
     */
    'resident.profile': { kind: 'single'; scope: 'root'; owner: ResidentProfileOwnerProps }
    /** Profile embedded in the Members & Agents directory. */
    'resident.profile.directory': { kind: 'single'; scope: 'root'; owner: ResidentProfileOwnerProps }
    /** Charter draft controls inside a native Conversation. This package registers no occupant. */
    'resident.charter.creator': { kind: 'single'; scope: 'root'; owner: ResidentCharterOwnerProps }
  }
}
