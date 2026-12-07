'use client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { connectionStatus, isReadOnly, onConnectionChange, type ConnectionStatus } from './connection'
import { refreshSyncState, subscribeSync, syncState, type SyncState } from './outbox'

const SERVER_SNAPSHOT: SyncState = { pending: [], reviews: [], pushing: false, lastSyncAt: null }

/** Live view of the connection and the queue of offline changes. */
export function useSync(): SyncState & { connection: ConnectionStatus; readOnly: boolean } {
  const sync = useSyncExternalStore(subscribeSync, syncState, () => SERVER_SNAPSHOT)
  const [connection, setConnection] = useState<ConnectionStatus>(connectionStatus())
  useEffect(() => {
    refreshSyncState().catch(() => {})
    return onConnectionChange(setConnection)
  }, [])
  return { ...sync, connection, readOnly: connection === 'offline' && isReadOnly() }
}
