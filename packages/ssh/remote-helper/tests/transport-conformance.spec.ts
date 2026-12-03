/** The same conformance suite against the ssh, exec-stdio and vsock transports. */
import { onTestFinished } from 'vitest'
import { describeTransportConformance } from './support/conformance.ts'
import { createExecStdioHarness, createSshHarness, createVsockHarness } from './support/harnesses.ts'

describeTransportConformance('exec-stdio', createExecStdioHarness)
describeTransportConformance('vsock', createVsockHarness)
describeTransportConformance('ssh', async () => {
  const harness = await createSshHarness()
  onTestFinished(() => { harness.restore() })
  return harness
}, process.platform === 'win32')
