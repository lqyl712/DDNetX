export interface WindowClosePolicy {
  isE2e: boolean
  isQuitting: boolean
  minimizeToTray: boolean
}

export function isE2eEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DDNETX_E2E === '1' || Boolean(env.DDNETX_USER_DATA)
}

export function shouldHideOnWindowClose(policy: WindowClosePolicy): boolean {
  return !policy.isE2e && !policy.isQuitting && policy.minimizeToTray
}
