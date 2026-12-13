import { useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Shell from '@/components/Shell'
import Dashboard from '@/components/Dashboard'
import { authHeaders, currentAuth, getBrowserClient } from '@/lib/supabase-browser'

/**
 * Home. Signed out: the way in. Signed in: the menu — a big New job button,
 * the owner's dashboard (owner/admin), every section, and a setup prompt until
 * the company profile is filled in.
 */
const SECTIONS: { href: string; label: string; hint: string }[] = [
  { href: '/pipeline', label: 'Pipeline', hint: 'Every job by stage — move them along' },
  { href: '/schedule', label: 'Schedule', hint: 'This week’s phases and who’s on them' },
  { href: '/clients', label: 'Clients & jobs', hint: 'Clients, properties, projects, estimates' },
  { href: '/invoices', label: 'Invoices', hint: 'Drafts, issued, paid' },
  { href: '/catalog', label: 'Catalog', hint: 'Materials and labor prices' },
  { href: '/assemblies', label: 'Assemblies', hint: 'Reusable estimate building blocks' },
  { href: '/settings/phases', label: 'Phase templates', hint: 'Job sequences and shot lists' },
  { href: '/settings/company', label: 'Company settings', hint: 'Letterhead, logo, payments' },
  { href: '/setup', label: 'Setup wizard', hint: 'Company basics and starter pricebook' },
]

export default function Home() {
  const router = useRouter()
  const [state, setState] = useState<'loading' | 'in' | 'out'>('loading')
  const [needsSetup, setNeedsSetup] = useState(false)
  const [isOffice, setIsOffice] = useState(false)

  useEffect(() => {
    let alive = true
    void currentAuth().then(async (a) => {
      if (!alive) return
      setState(a ? 'in' : 'out')
      if (!a || a.role === 'crew') return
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

  async function signOut() {
    await getBrowserClient().auth.signOut()
    setState('out')
    void router.replace('/auth/login')
  }

  return (
    <>
      <Head>
        <title>PaperTrail</title>
        <meta name="description" content="Field-first contracting software." />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>
      <Shell
        title="PaperTrail"
        subtitle="Field-first contracting software. Estimate, sign, document, invoice, get paid."
      >
        {state === 'in' ? (
          <>
            {needsSetup ? (
              <Link href="/setup" className="home-setup">
                <strong>Finish setting up</strong>
                <span>Company details and a starter pricebook — about two minutes.</span>
              </Link>
            ) : null}
            <Link href="/jobs/new" className="wiz-btn wiz-btn--next wiz-link home-new">
              + New job
            </Link>
            {isOffice ? <Dashboard /> : null}
            <nav className="home-menu" aria-label="Sections">
              {SECTIONS.map((s) => (
                <Link key={s.href} href={s.href} className="home-tile">
                  <span className="home-tile-label">{s.label}</span>
                  <span className="home-tile-hint">{s.hint}</span>
                </Link>
              ))}
            </nav>
            <button type="button" className="home-signout" onClick={() => void signOut()}>
              Sign out
            </button>
          </>
        ) : state === 'out' ? (
          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1rem' }}>
            <Link href="/auth/login" className="auth-link">
              Sign in →
            </Link>
            <Link href="/auth/signup" className="auth-link">
              Create account →
            </Link>
          </div>
        ) : null}
      </Shell>
    </>
  )
}
