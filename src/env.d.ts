import type { DdnetxApi } from '@shared/contracts'

declare global {
  interface Window {
    ddnetx?: DdnetxApi
  }
}

export {}
