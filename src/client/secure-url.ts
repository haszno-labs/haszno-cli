/** Credentials travel only over https; plain http is allowed to this machine alone. */
export function isSecureUrl(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
}

export function assertSecureUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Érvénytelen API-cím. Ellenőrizd a --api-url / HASZNO_API_URL értékét.')
  }
  if (!isSecureUrl(parsed)) {
    throw new Error('A Haszno API csak https címen érhető el (http csak ezen a gépen: localhost, 127.0.0.1).')
  }
}
