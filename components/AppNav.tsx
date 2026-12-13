import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { currentAuth } from '@/lib/supabase-browser'
import Icon, { type IconName } from './Icon'

/**
 * Navigation on every signed-in staff page: a top bar (Back, PaperTrail →
 * Today, Search) and four tabs sized for a gloved thumb. Hidden on sign-in
 * pages and on the client-facing share pages (/v/…), which must never show
 * staff chrome.
 */
const TABS: { href: string; label: string; icon: IconName; match: string[] }[] = [
  { href: '/', label: 'Today', icon: 'today', match: [] },
  {
    href: '/pipeline',
    label: 'Jobs',
    icon: 'jobs',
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
  { href: '/invoices', label: 'Money', icon: 'money', match: ['/invoices'] },
  {
    href: '/more',
    label: 'More',
    icon: 'more',
    match: ['/more', '/catalog', '/assemblies', '/pricebook', '/settings', '/setup', '/search'],
  },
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
            <Icon name="back" size={20} />
            Back
          </button>
        )}
        <Link href="/" className="appnav-brand">
          PaperTrail
        </Link>
        <Link href="/search" className="appnav-search" aria-label="Search">
          <Icon name="search" size={22} />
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
            <Icon name={t.icon} size={24} />
            <span className="appnav-label">{t.label}</span>
          </Link>
        ))}
      </nav>
    </>
  )
}
