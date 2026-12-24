// A database connection can drop at any moment: a network fault, or Neon
// restarting. That may fail the request using it, never stop the server. Here
// an unheard connection error would fail the run as an "Unhandled Error".
// Runs against a stand-in for Postgres, so it needs no database.
import net, { type AddressInfo, type Socket } from 'node:net'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDb, type Database, type Tx } from '../src/index.js'

/** Answers every query with no rows, and drops connections when told to. */
async function standIn() {
  const open = new Set<Socket>()
  const state = { connections: 0, dropOnNextQuery: false }
  const message = (type: string, body: Buffer) => {
    const head = Buffer.alloc(5)
    head.write(type)
    head.writeInt32BE(body.length + 4, 1)
    return Buffer.concat([head, body])
  }
  const ready = message('Z', Buffer.from('I'))
  const signedIn = Buffer.concat([message('R', Buffer.alloc(4)), ready])
  const done = Buffer.concat([message('C', Buffer.from('OK\0')), ready])

  const server = net.createServer((socket) => {
    state.connections++
    open.add(socket)
    socket.on('close', () => open.delete(socket)).on('error', () => {})
    let started = false
    let received = Buffer.alloc(0)
    socket.on('data', (data) => {
      received = Buffer.concat([received, data])
      for (;;) {
        const typeBytes = started ? 1 : 0 // the first message has no type
        if (received.length < typeBytes + 4) return
        const end = typeBytes + received.readInt32BE(typeBytes)
        if (received.length < end) return
        const type = started ? String.fromCharCode(received[0]) : 'start'
        received = received.subarray(end)
        started = true
        if (type === 'start') socket.write(signedIn)
        // Q: a plain query. S: the end of one with parameters.
        else if (type === 'Q' || type === 'S') {
          if (state.dropOnNextQuery) { state.dropOnNextQuery = false; socket.resetAndDestroy(); return }
          socket.write(done)
        }
      }
    })
  })
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  return {
    state,
    url: `postgres://user:password@127.0.0.1:${(server.address() as AddressInfo).port}/test`,
    async dropAll() {
      for (const socket of open) socket.resetAndDestroy()
      await new Promise((noticed) => setTimeout(noticed, 100))
    },
    close: () => new Promise((closed) => server.close(closed)),
  }
}

describe('a lost database connection', () => {
  let postgres: Awaited<ReturnType<typeof standIn>>
  let db: Database
  const ask = (tx: Tx) => sql`select 1`.execute(tx)

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    postgres = await standIn()
    db = createDb({ connectionString: postgres.url })
    await db.withBypass(ask)
  })
  afterEach(async () => {
    await db.destroy()
    await postgres.close()
    vi.restoreAllMocks()
  })

  it('fails only the request that was using it', async () => {
    postgres.state.dropOnNextQuery = true
    await expect(db.withBypass(ask)).rejects.toThrow(/ECONNRESET|not queryable|terminated/)
    await expect(db.withBypass(ask)).resolves.toBeDefined()
    expect(postgres.state.connections).toBe(2) // the broken one is not used again
  })

  it('fails a request that was busy with something else between two queries', async () => {
    await expect(db.withBypass(async (tx) => {
      await ask(tx)
      await postgres.dropAll()
      return ask(tx)
    })).rejects.toThrow(/ECONNRESET|not queryable|terminated/)
    await expect(db.withBypass(ask)).resolves.toBeDefined()
  })

  it('goes unnoticed by requests when nobody was using it, and is logged once', async () => {
    await postgres.dropAll()
    await expect(db.withBypass(ask)).resolves.toBeDefined()
    expect(postgres.state.connections).toBe(2)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })
})
