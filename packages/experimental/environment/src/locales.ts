/**
 * Localized user-facing diagnostics for remote and isolated environment connection failures.
 * @module @moonweaveai/orsus-experimental-environment/locales
 */

import type { Context } from '@moonweaveai/cordis'

/** Supported diagnostic locales for user-facing environment binding failures. */
export type EnvironmentLocale = 'en' | 'zh'

/** The last segment of a POSIX or Windows path, or the path itself when it names a root. */
function folderName(path: string): string {
  return path.split(/[\\/]/u).filter(segment => segment !== '').at(-1) ?? path
}

/**
 * Localized failure message templates for remote and isolated execution targets. Where a template has a second line,
 * the first line is the whole message for the reader and the rest is technical detail.
 */
export const ENVIRONMENT_LOCALES = {
  en: {
    folderMissing: (deviceLabel: string, workspacePath: string): string =>
      `The folder ${workspacePath} does not exist on ${deviceLabel}. Choose another folder to continue.`,
    ownerComputer: (ownerName: string): string => `${ownerName}'s computer`,
    remoteUnreachable: (deviceLabel: string, workspacePath: string, reason: string): string =>
      `${deviceLabel} cannot be reached right now, so the folder ${folderName(workspacePath)} is not available. Continue when the device is back, or choose another folder.\n${workspacePath}\n${reason}`,
    toolRefusedUnbound: (toolName: string, deviceLabel: string, workspacePath: string, reason?: string): string =>
      `${toolName} did not run, because the folder ${workspacePath} on ${deviceLabel} is not connected`
      + (reason !== undefined && reason.length > 0 ? `: ${reason}` : '. Try again when the device is back, or choose another folder.'),
  },
  zh: {
    folderMissing: (deviceLabel: string, workspacePath: string): string =>
      `${deviceLabel} 上没有文件夹 ${workspacePath}，请选择其他文件夹后继续。`,
    ownerComputer: (ownerName: string): string => `${ownerName} 的电脑`,
    remoteUnreachable: (deviceLabel: string, workspacePath: string, reason: string): string =>
      `连接不上 ${deviceLabel}，暂时无法使用文件夹 ${folderName(workspacePath)}。请在设备恢复后继续，或选择其他文件夹。\n${workspacePath}\n${reason}`,
    toolRefusedUnbound: (toolName: string, deviceLabel: string, workspacePath: string, reason?: string): string =>
      `${toolName} 没有运行，因为 ${deviceLabel} 上的文件夹 ${workspacePath} 还没有连接`
      + (reason !== undefined && reason.length > 0 ? `：${reason}` : '。请在设备恢复后重试，或选择其他文件夹。'),
  },
} as const

/**
 * Read the language of the person's interface, which the Web profile's locale plugin provides.
 * @param ctx - Host Cordis context.
 * @returns the interface language, or `'en'` in a profile without one.
 */
export function activeEnvironmentLocale(ctx: Context): EnvironmentLocale {
  return (ctx.get('interfaceLanguage' as string) as { current(): EnvironmentLocale } | undefined)?.current() ?? 'en'
}
