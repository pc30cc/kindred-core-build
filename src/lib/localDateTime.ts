/**
 * An ISO time ↔ the value of an <input type="datetime-local">, in the time
 * zone of who is typing.
 *
 * The year always has four digits: while somebody types it, the browser hands
 * over years such as 0002, and a value with fewer digits empties the field.
 */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number, length = 2) => String(n).padStart(length, '0');
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
