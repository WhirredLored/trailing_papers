import { useEffect, useState } from 'react'
import {
  getSnapshot,
  onLanded,
  subscribe,
  type Landed,
  type SyncSnapshot,
} from '@/lib/offline/engine'

/** True while the browser believes it has a network. Starts true on the server render. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}

/** The offline queue, live. */
export function useSyncQueue(): SyncSnapshot {
  const [snap, setSnap] = useState<SyncSnapshot>(getSnapshot)
  useEffect(() => subscribe(setSnap), [])
  return snap
}

/** Run `fn` whenever a queued item for this project reaches the server. */
export function useLanded(projectId: string, fn: (l: Landed) => void) {
  useEffect(
    () =>
      onLanded((l) => {
        if (l.item.projectId === projectId) fn(l)
      }),
    [projectId, fn],
  )
}

/** The plain-language reason legal-record actions are off without signal. */
export const NEEDS_SIGNAL = 'Needs signal — this creates a legal record.'
