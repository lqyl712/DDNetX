export function buildJoinUrl(address: string, preferred: 'ddnet' | 'steam' | 'auto'): string {
  if (preferred === 'steam') {
    return `steam://rungameid/412220//${address}`
  }
  return `ddnet://${address}`
}
