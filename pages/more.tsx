import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Icon, { type IconName } from '@/components/Icon'
import { getBrowserClient } from '@/lib/supabase-browser'

/**
 * More: everything that isn't Today, a job or money — the pricebook, phase
 * lists, company settings — plus sign out.
 */
const GROUPS: {
  title: string
  items: { href: string; label: string; hint: string; icon: IconName }[]
}[] = [
  {
    title: 'Work',
    items: [
      { href: '/schedule', label: 'Schedule', hint: 'This week, by day', icon: 'calendar' },
      {
        href: '/clients',
        label: 'Clients',
        hint: 'People, addresses and their jobs',
        icon: 'people',
      },
      { href: '/search', label: 'Search', hint: 'Clients, addresses, numbers', icon: 'search' },
    ],
  },
  {
    title: 'Pricebook',
    items: [
      { href: '/catalog', label: 'Items', hint: 'Materials and labor, with prices', icon: 'tag' },
      {
        href: '/assemblies',
        label: 'Recipes',
        hint: 'Measured bundles, e.g. siding per square',
        icon: 'layers',
      },
      {
        href: '/pricebook/new',
        label: 'Add to pricebook',
        hint: 'Guided: an item or a recipe',
        icon: 'plus',
      },
    ],
  },
  {
    title: 'Company',
    items: [
      {
        href: '/settings/phases',
        label: 'Phase lists',
        hint: 'Job sequences and shot lists',
        icon: 'list',
      },
      {
        href: '/settings/company',
        label: 'Company settings',
        hint: 'Letterhead, logo, tax, payments',
        icon: 'gear',
      },
      {
        href: '/setup',
        label: 'Setup wizard',
        hint: 'Company basics and starter pricebook',
        icon: 'wand',
      },
    ],
  },
]

export default function More() {
  const router = useRouter()

  async function signOut() {
    await getBrowserClient().auth.signOut()
    void router.replace('/auth/login')
  }

  return (
    <>
      <Head>
        <title>More · PaperTrail</title>
      </Head>
      <div className="today">
        <header className="today-head">
          <h1 className="today-title">More</h1>
        </header>
        {GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h2 className="dash-title">{g.title}</h2>
            <div className="dash-list">
              {g.items.map((i) => (
                <Link key={i.href} href={i.href} className="dash-item more-item">
                  <span className="more-icon">
                    <Icon name={i.icon} size={22} />
                  </span>
                  <div className="dash-item-main">
                    <strong>{i.label}</strong>
                    <span>{i.hint}</span>
                  </div>
                  <Icon name="chevron" size={18} />
                </Link>
              ))}
            </div>
          </section>
        ))}
        <button type="button" className="more-signout" onClick={() => void signOut()}>
          <Icon name="logout" size={20} />
          Sign out
        </button>
      </div>
    </>
  )
}
