/** Types of the parts of noVNC 1.5 that the VNC surface uses; the package ships no declarations. */
declare module '@novnc/novnc/lib/rfb.js' {
  /** Raw byte channel noVNC accepts in place of a WebSocket URL. */
  export interface RfbChannel {
    binaryType: string
    protocol: string
    readonly readyState: string
    onopen: (() => void) | null
    onclose: ((event: unknown) => void) | null
    onerror: ((event: unknown) => void) | null
    onmessage: ((event: { readonly data: ArrayBuffer }) => void) | null
    send(data: ArrayBufferLike | ArrayBufferView): void
    close(): void
  }

  /** One RFB session drawn into a container element. */
  export default class RFB {
    constructor(target: HTMLElement, channel: RfbChannel, options?: { readonly shared?: boolean })
    /** Ignore the local mouse and keyboard. */
    viewOnly: boolean
    /** Scale the remote screen to the container. */
    scaleViewport: boolean
    /** Focus the screen when it is clicked. */
    focusOnClick: boolean
    /** End the session and remove the screen. */
    disconnect(): void
    addEventListener(type: 'connect' | 'disconnect' | 'securityfailure' | 'credentialsrequired', listener: (event: unknown) => void): void
  }
}
