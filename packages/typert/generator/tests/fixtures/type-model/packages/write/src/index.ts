import { Service } from '@moonweaveai/cordis'

/** Service whose public annotations are intentionally absent. */
export class WritableService extends Service {
  value = 1

  echo(input = 'value') {
    return input
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    writable: WritableService
  }
}

export default WritableService
