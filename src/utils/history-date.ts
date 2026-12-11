function parseDateParts(value: string | null | undefined): [number, number, number] | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null
  }
  const [yearText, monthText, dayText] = value.split('-')
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null
  }
  return [year, month, day]
}

export function toHistoryFromIso(value: string | null | undefined): string | undefined {
  const parts = parseDateParts(value)
  if (!parts) {
    return undefined
  }
  const [year, month, day] = parts
  return new Date(year, month - 1, day, 0, 0, 0, 0).toISOString()
}

export function toHistoryToIso(value: string | null | undefined): string | undefined {
  const parts = parseDateParts(value)
  if (!parts) {
    return undefined
  }
  const [year, month, day] = parts
  return new Date(year, month - 1, day, 23, 59, 59, 999).toISOString()
}
