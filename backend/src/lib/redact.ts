/**
 * Log-safe forms of personal data (F-20). Logs keep enough to correlate an
 * incident (domain, last digits) without storing the full address or number.
 */
export function maskEmail(value: unknown): string {
  if (typeof value !== 'string' || !value.includes('@')) return '[redacted]';
  const [local, domain] = value.split('@');
  const first = (local ?? '').slice(0, 1);
  return `${first}***@${domain ?? ''}`;
}

export function maskPhone(value: unknown): string {
  if (typeof value !== 'string') return '[redacted]';
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `***${digits.slice(-3)}` : '[redacted]';
}
