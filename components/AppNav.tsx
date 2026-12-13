import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { currentAuth } from '@/lib/supabase-browser'

/**
 * Navigation on every signed-in staff page: a top bar with Back and Home, and a
 * bottom tab bar sized for a gloved thumb. Hidden on sign-in pages and on the
 * client-facing share pages (/v/…), which must never show staff chrome.
 */
const TABS: { href: string; label: string; icon: string; match: string[] }[] = [
  { href: '/', label: 'Home', icon: '⌂', match: [] },
  {
    href: '/pipeline',
    label: 'Jobs',
    icon: '▤',
    match: [
      '/pipeline',
      '/schedule',
      '/jobs',
      '/clients',
      '/properties',
      '/projects',
      '/estimates',
      '/change-orders',
    ],
  },
  { href: '/catalog', label: 'Pricebook', icon: '$', match: ['/catalog', '/assemblies', '/pricebook'] },
  { href: '/invoices', label: 'Invoices', icon: '✉', match: ['/invoices'] },
  { href: '/settings/company', label: 'Settings', icon: '⚙', match: ['/settings'] },
]

const ROOTS = new Set(TABS.map((t) => t.href))

export function hiddenOn(pathname: string): boolean {
  return pathname.startsWith('/auth') || pathname === '/v' || pathname.startsWith('/v/')
}

export function activeTab(pathname: string): string {
  if (pathname === '/') return '/'
  for (const t of TABS) {
    if (t.match.some((m) => pathname === m || pathname.startsWith(m + '/'))) return t.href
  }
  return ''
}

export default function AppNav() {
  const router = useRouter()
  const [signedIn, setSignedIn] = useState(false)
  const hidden = hiddenOn(router.pathname)

  useEffect(() => {
    if (hidden) return
    let alive = true
    void currentAuth().then((a) => {
      if (alive) setSignedIn(Boolean(a))
    })
    return () => {
      alive = false
    }
  }, [hidden, router.asPath])

  const show = signedIn && !hidden

  useEffect(() => {
    document.body.classList.toggle('has-appnav', show)
    return () => document.body.classList.remove('has-appnav')
  }, [show])

  if (!show) return null

  const active = activeTab(router.pathname)
  const atRoot = ROOTS.has(router.pathname)

  function back() {
    if (window.history.length > 1) router.back()
    else void router.push('/')
  }

  return (
    <>
      <header className="appnav-top">
        {atRoot ? (
          <span className="appnav-back appnav-back--placeholder" aria-hidden />
        ) : (
          <button type="button" className="appnav-back" onClick={back} aria-label="Back">
            ‹ Back
          </button>
        )}
        <Link href="/" className="appnav-brand">
          PaperTrail
        </Link>
        <Link href="/search" className="appnav-search" aria-label="Search">
          ⌕ Search
        </Link>
      </header>
      <nav className="appnav-tabs" aria-label="Main">
        {TABS.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            className={`appnav-tab${active === t.href ? ' appnav-tab--active' : ''}`}
            aria-current={active === t.href ? 'page' : undefined}
          >
            <span className="appnav-icon" aria-hidden>
              {t.icon}
            </span>
            <span className="appnav-label">{t.label}</span>
          </Link>
        ))}
      </nav>
    </>
  )
}
