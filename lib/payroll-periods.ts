export const legacySeptember = '2026-09-01'

export function validPayrollMonth(value: string): boolean {
 return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(value)
}

export function payrollMonthLabel(value: string): string {
 if (!validPayrollMonth(value)) return ''
 return new Intl.DateTimeFormat('en-PK',{month:'long',year:'numeric',timeZone:'UTC'})
  .format(new Date(value+'T00:00:00Z'))
}

export function sortedPayrollMonths(months: string[]): string[] {
 return [...new Set(months.filter(validPayrollMonth))].sort().reverse()
}
