/**
 * What this build can actually collect.
 * Unverified WeChat key capture and unreviewed QQ protocol clients stay blocked.
 */

export interface CaptureCapability {
  readonly platform: 'wechat' | 'qq' | 'import'
  readonly os: NodeJS.Platform
  readonly arch: string
  readonly state: 'available' | 'blocked'
  readonly reason: string
}

/**
 * Report capture support for one host.
 * Archive import is available. Live WeChat and QQ capture are not bundled.
 * @param os - host platform.
 * @param arch - host architecture.
 * @returns one row per source kind.
 */
export function captureCapabilities(os: NodeJS.Platform, arch: string): CaptureCapability[] {
  const wechatReason = os === 'darwin'
    ? 'macOS WeChat key capture is blocked. It would change the client security settings, and no verified helper is bundled.'
    : os === 'linux' && arch === 'arm64'
      ? 'Linux arm64 WeChat capture is not implemented.'
      : 'No signed WeChat capture helper is bundled for this host. Import an authorized archive instead.'
  return [
    { platform: 'wechat', os, arch, state: 'blocked', reason: wechatReason },
    {
      platform: 'qq',
      os,
      arch,
      state: 'blocked',
      reason: 'QQ protocol clients are not bundled. NapCat and LuckyLilliaBot need a separate license review before they can ship.',
    },
    {
      platform: 'import',
      os,
      arch,
      state: 'available',
      reason: 'Authorized JSONL archives can be imported. Imported rows stay marked as history.',
    },
  ]
}
