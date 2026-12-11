import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { runDoctorCli } from '../../../packages/experimental/memory-models/src/doctor.ts'

const defaultEnvPath = resolve(import.meta.dirname, '..', '..', '..', '..', '..', '.env')
const userArgs = process.argv.slice(2)
const hasEnvArg = userArgs.includes('--env')
const argv =
  !hasEnvArg && existsSync(defaultEnvPath)
    ? [...userArgs, '--env', defaultEnvPath]
    : userArgs

const code = await runDoctorCli(argv)
process.exitCode = code
