/** Isolated TLS trust and global proxy installation for the BeReal unary transport fixture. */
import { installProxyFromEnvironment } from '@moonweaveai/cantilune-http-proxy'
import { FeedAccountError } from '../../../src/account-errors.ts'
import { requestBeRealNativeRpc } from '../../../src/platform-batches/wave7/bereal-native-rpc.ts'

const proxy = process.argv[2]
if (!proxy) throw new Error('Missing local proxy')
const dispose = await installProxyFromEnvironment({ get: name => name === 'HTTPS_PROXY' ? { value: proxy } : undefined }, () => {})
const results: { mode: string; bytes?: number[]; code?: string }[] = []
try {
  for (const mode of ['ok', 'redirect', 'denied', 'missing-status', 'compressed', 'length', 'oversize', 'cancel']) {
    try {
      const body = await requestBeRealNativeRpc({ method: '/public.auth.v2.PhoneVerificationService/IssueTokenByPhoneNumber',
        headers: { 'x-fixture-mode': mode }, body: Uint8Array.of(8, 1), maxResponseBytes: 64,
        signal: AbortSignal.timeout(mode === 'cancel' ? 150 : 5000) })
      results.push({ mode, bytes: [...body] })
    } catch (error) {
      results.push({ mode, code: error instanceof FeedAccountError ? error.code : error instanceof Error ? error.name : 'unknown' })
    }
  }
} finally { await dispose() }
process.stdout.write(JSON.stringify(results))
