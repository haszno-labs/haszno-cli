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
  /** Another document the refusal is about (`documentId` in the envelope). */
  documentId?: number
  /** Proposed request for owner approval after a rejected limit change. */
  approvalRequest?: unknown
  /** An earlier attempt of the same write got no clear answer: it may have been carried out although this one was refused. */
  mayHaveRun?: boolean
}

/** 429 codes that only the next UTC day solves: waiting a few seconds is pointless. */
export const DAILY_LIMIT_CODES = ['credit_limit', 'daily_spend_cap', 'cached_quota', 'token_daily_cap', 'agent_daily_cap', 'new_sender_limit']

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

/** An outcome of our own with a code for scripts, e.g. a write that waits for the owner's approval. */
export class CodedError extends Error {
  constructor(message: string, readonly code: string) { super(message) }
}

/** An answer that is no JSON although the server said 200: a proxy or sign-in page, or the address of another server. */
export const invalidResponse = (cause?: unknown): CodedError =>
  Object.assign(new CodedError('A szerver nem értelmezhető választ adott (nem JSON).', 'invalid_response'), { cause })

/** A read that got no answer at all: wrong address, no internet, or the server is down. Keeps the cause's message. */
export class NetworkError extends Error {
  readonly code = 'network_error'
  /** For the person at the terminal; fetch hides the reason ("fetch failed") one level down. */
  readonly text: string

  constructor(cause: unknown, attempts = 1) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    const inner = cause instanceof Error ? (cause.cause as { code?: unknown } | undefined)?.code : undefined
    this.text = `A Haszno szervere nem érhető el${attempts > 1 ? `, ${attempts} próbálkozás után sem` : ''} (${typeof inner === 'string' ? inner : this.message}).`
    if (cause instanceof Error) this.name = cause.name
  }
}
