import type { AppProps } from 'next/app'
import { Barlow, Barlow_Condensed } from 'next/font/google'
import { useRouter } from 'next/router'
import AppNav from '@/components/AppNav'
import SyncStatus from '@/components/SyncStatus'
import '@/styles/globals.css'

// Jobsite type: Barlow for reading, Barlow Condensed for headings and numbers.
// next/font self-hosts them at build time, so they work offline and on the
// client pages too.
const barlow = Barlow({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-barlow',
  display: 'swap',
})
const barlowCondensed = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['600', '700'],
  variable: '--font-barlow-condensed',
  display: 'swap',
})

export default function App({ Component, pageProps }: AppProps) {
  // What the client opens (/v/…) is a plain light document, frame and all.
  const client = useRouter().pathname.startsWith('/v/')
  return (
    <div
      className={`${barlow.variable} ${barlowCondensed.variable} app-root${client ? ' theme-paper' : ''}`}
    >
      <AppNav />
      <Component {...pageProps} />
      <SyncStatus />
    </div>
  )
}
