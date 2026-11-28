type ErrorBody = { detail?: string | { msg: string }[]; error?: string }

export async function api<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
  })

  let body: ErrorBody = {}
  try {
    body = await response.json()
  } catch {
    // Some infrastructure errors do not include JSON.
  }

  if (!response.ok) {
    const detail = body.detail
    const validation = Array.isArray(detail) ? detail.map(item => item.msg).join(' ') : ''
    throw new Error((typeof detail === 'string' && detail) || validation || body.error || 'Request failed.')
  }
  return body as T
}
