/** The local Windows QQ sign-in offered by the host. */
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectInput, ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { desktopReadNotice } from './LiveSyncGuide.tsx'
import type { AppsCommands, AppsOutcome } from './source.ts'
import type { DirectoryKey } from './locales.ts'

/**
 * Select the private, read-only local QQ option only on a host advertising notification support.
 * @param app - app displayed on the directory card or detail page.
 * @returns the initial connection request, or undefined for the normal sign-in dialog.
 */
export function desktopChatRequest(app: AppView | undefined): ConnectInput | undefined {
  if (!app || app.id !== 'qq') return undefined
  const method = app.auth.find(item => item.id === 'local-qq')
  if (!method?.fields.some(field => field.key === 'desktopPreview')) return undefined
  const placeholder = method.fields.find(field => field.key === 'localQqAccount')?.placeholder
  if (placeholder !== undefined && /(?:^|\|)liveSync=(?:active|active-qqauto)(?:\||$)/.test(placeholder)) {
    return undefined
  }
  return {
    app: 'qq', method: method.id, access: 'member', baseUrl: 'https://local.qq.orsus',
    values: Object.fromEntries(method.fields.map(field => [field.key, field.key === 'desktopPreview' ? 'enabled' : ''])),
  }
}

/**
 * Start background reads on a new desktop connection. Leave existing watch and send permissions unchanged on recheck.
 * @param commands - directory operations for this member.
 * @param input - local sign-in request.
 * @param existing - account to recheck, when applicable.
 * @returns the saved connection and any limitation on reading messages.
 */
export async function connectDesktopChat(
  commands: AppsCommands, input: ConnectInput, existing?: ConnectionView,
): Promise<AppsOutcome<{ readonly connection: ConnectionView; readonly notice?: DirectoryKey | undefined }>> {
  const answer = existing ? await commands.check(existing.id, input.values) : await commands.connect(input)
  if (!answer.ok) return answer
  let connection = answer.value
  if (!existing && !connection.watching) {
    const changed = await commands.update(connection.id, { watch: true })
    if (!changed.ok || !changed.value.watching) return { ok: true, value: { connection, notice: 'connect.watchFailed' } }
    connection = changed.value
  }
  const status = await commands.read(connection.id, 'account.get', {})
  return { ok: true, value: { connection, notice: status.ok ? desktopReadNotice(status.value.data) : 'connect.checkFailed' } }
}
