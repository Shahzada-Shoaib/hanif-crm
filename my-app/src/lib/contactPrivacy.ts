export function displayContactNumber(value: string, hidden: boolean, includePlus = true) {
  const digits = value.replace(/\D/g, '')
  const display = hidden ? `XXXXXX${digits.slice(-3)}` : digits
  return `${includePlus ? '+' : ''}${display}`
}
