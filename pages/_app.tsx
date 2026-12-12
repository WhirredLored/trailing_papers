import type { AppProps } from 'next/app'
import SyncStatus from '@/components/SyncStatus'
import '@/styles/globals.css'

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <Component {...pageProps} />
      <SyncStatus />
    </>
  )
}
