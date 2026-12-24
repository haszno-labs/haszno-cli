export class HasznoApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Machine-readable error code from the API error envelope (e.g. "unauthenticated", "not_found"). */
    public readonly code?: string,
    /** Request-ID from the X-Request-Id / requestId response field — useful for support. */
    public readonly requestId?: string,
    /** Link to the documentation of this error (`docs` in the envelope); only docs.haszno.com URLs. */
    public readonly docs?: string,
  ) {
    super(message)
    this.name = 'HasznoApiError'
  }
  /** The server's Retry-After in milliseconds, uncapped. */
  retryAfterMs?: number
}

/** Data API 429 codes that only the next UTC day solves: waiting a few seconds is pointless. */
export const DAILY_LIMIT_CODES = ['credit_limit', 'daily_spend_cap', 'cached_quota', 'token_daily_cap']

/** The envelope's `docs` value, only when it is a clean https://docs.haszno.com/ URL. */
export function docsUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('https://docs.haszno.com/') && !/[\s\p{Cc}\p{Cf}]/u.test(value)
    ? value
    : undefined
}

/** Only reads may be repeated on their own after a lost or failed answer. */
export function isReadMethod(method: string): boolean {
  return ['GET', 'HEAD'].includes(method.toUpperCase())
}

/** Appends the warning for a write whose answer was lost or was a server error. */
export function uncertainWrite(message: string): string {
  return `${message.replace(/[\s.]+$/, '')}. A művelet eredménye bizonytalan: lehet, hogy a szerver végrehajtotta. ` +
    'Mielőtt megismétled, olvasással ellenőrizd, hogy megtörtént-e.'
}

/** A write that got no readable answer. Keeps the cause's name, so a timeout stays recognisable. */
export function lostWriteError(cause: unknown): Error {
  const error = new Error(uncertainWrite(`Hálózati hiba: ${String(cause)}`), { cause })
  if (cause instanceof Error) error.name = cause.name
  return error
}
