import { useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import Shell from '@/components/Shell'
import Dashboard from '@/components/Dashboard'
import Icon from '@/components/Icon'
import { authHeaders, currentAuth } from '@/lib/supabase-browser'

/**
 * Today. Signed out: the way in. Signed in: the day — the owner's dashboard
 * (owner/admin), a setup prompt until the company profile is filled in, and
 * New job. Everything else lives behind the tab bar (Jobs, Money, More).
 */
export default function Home() {
  const [state, setState] = useState<'loading' | 'in' | 'out'>('loading')
  const [needsSetup, setNeedsSetup] = useState(false)
  const [isOffice, setIsOffice] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)
  const [date, setDate] = useState('')

  useEffect(() => {
    setDate(
      new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }),
    )
    let alive = true
    void currentAuth().then(async (a) => {
      if (!alive) return
      setState(a ? 'in' : 'out')
      if (!a) return
      setUserId(a.userId)
      if (a.role === 'crew') return
      setIsOffice(true)
      // A company with no address or phone has never been set up: offer the wizard.
      const h = await authHeaders()
      const r = h ? await fetch('/api/company/profile', { headers: h }).catch(() => null) : null
      if (!r?.ok) return
      const p: { address_line1: string | null; phone: string | null } = await r.json()
      if (alive) setNeedsSetup(!p.address_line1 || !p.phone)
    })
    return () => {
      alive = false
    }
  }, [])

  const head = (
    <Head>
      <title>PaperTrail</title>
      <meta name="description" content="Field-first contracting software." />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
    </Head>
  )

  if (state === 'out') {
    return (
      <>
        {head}
        <Shell
          title="PaperTrail"
          subtitle="Field-first contracting software. Estimate, sign, document, invoice, get paid."
        >
          <div className="today-out">
            <Link href="/auth/login" className="wiz-btn wiz-btn--next wiz-link">
              Sign in
            </Link>
            <Link href="/auth/signup" className="auth-link">
              Create an account
            </Link>
          </div>
        </Shell>
      </>
    )
  }

  return (
    <>
      {head}
      <div className="today">
        <header className="today-head">
          <span className="today-date">{date}</span>
          <h1 className="today-title">Today</h1>
        </header>
        {state === 'in' ? (
          <>
            {needsSetup ? (
              <Link href="/setup" className="home-setup">
                <strong>Finish setting up</strong>
                <span>Company details and a starter pricebook — about two minutes.</span>
              </Link>
            ) : null}
            {isOffice ? (
              <Dashboard userId={userId} />
            ) : (
              <Link href="/pipeline" className="dash-item">
                <div className="dash-item-main">
                  <strong>Your jobs</strong>
                  <span>Open a job to clock in, take photos or log a change.</span>
                </div>
                <Icon name="chevron" size={20} />
              </Link>
            )}
            <Link href="/jobs/new" className="today-new">
              <Icon name="plus" size={22} strokeWidth={2.6} />
              New job
            </Link>
          </>
        ) : null}
      </div>
    </>
  )
}
