// Today's calendar date on this computer ("YYYY-MM-DD"). `toISOString()` gives the UTC date,
// which in Bangladesh is still yesterday until 6 AM.
export function todayLocal(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
