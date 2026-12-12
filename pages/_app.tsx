import type { AppProps } from 'next/app'
import AppNav from '@/components/AppNav'
import SyncStatus from '@/components/SyncStatus'
import '@/styles/globals.css'

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <AppNav />
      <Component {...pageProps} />
      <SyncStatus />
    </>
  )
}
