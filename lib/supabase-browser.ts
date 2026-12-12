import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'

/**
 * Browser-safe Supabase client. Carries the anon key only, so every query it makes is
 * subject to Row Level Security — which is the security boundary (Architecture Law 1).
 */

let cached: SupabaseClient<Database> | undefined

function requireEnv(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Missing environment variable ${name}. See .env.example.`)
  }
  return value
}

export function getBrowserClient(): SupabaseClient<Database> {
  if (!cached) {
    cached = createClient<Database>(
      requireEnv('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL),
      requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
    )
  }
  return cached
}

// A `type` alias rather than `interface`: object type literals get an implicit
// index signature when every property is string-valued, which is what makes
// this assignable to fetch's `HeadersInit` at every call site without a cast;
// an `interface` with the same properties does not get that and fails to
// typecheck against `Record<string, string>`.
export type BearerHeaders = {
  Authorization: string
  'Content-Type': string
}

/**
 * The session as the phone last saw it, read straight from storage. With no
 * signal and an expired access token, supabase-js cannot refresh and
 * `getSession()` returns null — but the person is still signed in on this
 * phone, and the offline copy of a project (served by the service worker) is
 * theirs to read. This is that fallback (C17). It grants nothing on the
 * server: a stale token is refused there, and the offline queue only sends
 * once a real session is back.
 */
interface SessionLike {
  access_token: string
  user: { id: string; app_metadata?: Record<string, unknown> }
}

function storedSession(): SessionLike | null {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (!url || typeof localStorage === 'undefined') return null
    const key = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      access_token?: unknown
      user?: { id?: unknown; app_metadata?: Record<string, unknown> }
    }
    if (typeof parsed.access_token !== 'string' || typeof parsed.user?.id !== 'string') return null
    return {
      access_token: parsed.access_token,
      user: { id: parsed.user.id, app_metadata: parsed.user.app_metadata ?? {} },
    }
  } catch {
    return null
  }
}

/** The signed-in user's id and token: live when possible, last-known when offline. */
export async function currentAuth(): Promise<{
  accessToken: string
  userId: string
  /** From app_metadata (never user_metadata). The server re-checks it on every call. */
  role: string | null
  live: boolean
} | null> {
  let session: SessionLike | null = null
  try {
    // With no signal, getSession() can sit waiting on a token refresh that is
    // retrying in the background. Never let that freeze a screen in the field:
    // after a moment, use the session stored on the phone.
    const live = getBrowserClient()
      .auth.getSession()
      .then((r) => r.data.session)
    session = await Promise.race([
      live,
      new Promise<null>((resolve) =>
        setTimeout(
          () => resolve(null),
          typeof navigator !== 'undefined' && !navigator.onLine ? 300 : 4000,
        ),
      ),
    ])
  } catch {
    session = null
  }
  const live = Boolean(session)
  const s = session ?? storedSession()
  if (!s) return null
  const role = s.user.app_metadata?.role
  return {
    accessToken: s.access_token,
    userId: s.user.id,
    role: typeof role === 'string' ? role : null,
    live,
  }
}

/**
 * The staff API routes authorise on `Authorization: Bearer`, not a cookie, so
 * every client-side fetch needs the current session's access token. Shared
 * rather than redefined per component, since every staff-facing page or panel
 * that calls a session-authorized route needs exactly this.
 */
export async function authHeaders(): Promise<BearerHeaders | null> {
  const auth = await currentAuth()
  if (!auth) return null
  return {
    Authorization: `Bearer ${auth.accessToken}`,
    'Content-Type': 'application/json',
  }
}
