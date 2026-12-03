/** The same conformance suite against the ssh, exec-stdio and vsock transports. */
import { describeTransportConformance } from './support/conformance.ts'
import { createExecStdioHarness, createSshHarness, createVsockHarness } from './support/harnesses.ts'

const skipOnWindows = process.platform === 'win32'

describeTransportConformance('exec-stdio', createExecStdioHarness, skipOnWindows)
describeTransportConformance('vsock', createVsockHarness, skipOnWindows)
describeTransportConformance('ssh', createSshHarness, skipOnWindows)
