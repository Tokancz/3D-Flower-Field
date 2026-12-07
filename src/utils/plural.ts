// Čeština: 1 kytka, 2–4 kytky, 0 a 5+ kytek
export function plural(n: number, one: string, few: string, many: string) {
  if (n === 1) return one
  if (n >= 2 && n <= 4) return few
  return many
}

export const numberFormat = new Intl.NumberFormat('cs-CZ')
