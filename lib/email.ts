/**
 * Transactional email (C11) — Resend's REST API, called with fetch.
 *
 * No SDK: one POST is all this needs, and every dependency is one more thing in
 * the server bundle and the lockfile. Credentials come from the environment only
 * (Law 9), under the names .env.example already reserved: EMAIL_API_KEY and
 * EMAIL_FROM_ADDRESS.
 *
 * An unconfigured provider is a reported state, not a crash: signing must never
 * fail because email is down or not set up yet. The caller records the outcome in
 * the audit log, so "was the signed copy emailed?" always has a recorded answer.
 */

export interface EmailAttachment {
  filename: string
  content: Uint8Array
}

export interface EmailMessage {
  to: string[]
  subject: string
  text: string
  replyTo?: string | null
  attachments?: EmailAttachment[]
}

export type EmailResult =
  | { status: 'sent'; providerId: string | null }
  | { status: 'not_configured' }
  | { status: 'failed'; error: string }

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

export function emailConfigured(): boolean {
  return Boolean(process.env.EMAIL_API_KEY && process.env.EMAIL_FROM_ADDRESS)
}

export async function sendEmail(message: EmailMessage): Promise<EmailResult> {
  const apiKey = process.env.EMAIL_API_KEY
  const from = process.env.EMAIL_FROM_ADDRESS
  if (!apiKey || !from) return { status: 'not_configured' }

  const body: Record<string, unknown> = {
    from,
    to: message.to,
    subject: message.subject,
    text: message.text,
  }
  if (message.replyTo) body.reply_to = message.replyTo
  if (message.attachments?.length) {
    body.attachments = message.attachments.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content).toString('base64'),
    }))
  }

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const payload = (await response.json().catch(() => null)) as {
      id?: string
      message?: string
    } | null
    if (!response.ok) {
      return {
        status: 'failed',
        error: `HTTP ${response.status}: ${payload?.message ?? 'no detail'}`,
      }
    }
    return { status: 'sent', providerId: payload?.id ?? null }
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) }
  }
}
