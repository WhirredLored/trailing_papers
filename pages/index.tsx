import { useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Shell from '@/components/Shell'
import { currentAuth, getBrowserClient } from '@/lib/supabase-browser'

/**
 * Home. Signed out: the way in. Signed in: the menu — the app has no global
 * navigation yet, so this is where every section starts from.
 */
const SECTIONS: { href: string; label: string; hint: string }[] = [
  { href: '/clients', label: 'Clients & jobs', hint: 'Clients, properties, projects, estimates' },
  { href: '/invoices', label: 'Invoices', hint: 'Drafts, issued, paid' },
  { href: '/catalog', label: 'Catalog', hint: 'Materials and labor prices' },
  { href: '/assemblies', label: 'Assemblies', hint: 'Reusable estimate building blocks' },
  { href: '/settings/phases', label: 'Phase templates', hint: 'Job sequences and shot lists' },
  { href: '/settings/company', label: 'Company settings', hint: 'Letterhead, logo, payments' },
]

export default function Home() {
  const router = useRouter()
  const [state, setState] = useState<'loading' | 'in' | 'out'>('loading')

  useEffect(() => {
    let alive = true
    void currentAuth().then((a) => {
      if (alive) setState(a ? 'in' : 'out')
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
            <Link href="/jobs/new" className="wiz-btn wiz-btn--next wiz-link home-new">
              + New job
            </Link>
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
