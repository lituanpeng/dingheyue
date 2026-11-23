import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RpcQueue, cachedRead, invalidateReads, retryable } from '../app/contracts/rpc.js'

test('public RPC upstream exhaustion is retried as a transient failure', () => {
  assert.equal(retryable(Object.assign(new Error('no available upstreams to process a request'), { code: 'NETWORK_ERROR' })), true)
  assert.equal(retryable({ code: -32080, data: { httpStatus: 408 } }), true)
  assert.equal(retryable(new Error('invalid params')), false)
})

test('RPC pacing, concurrency and bounded backoff on every retry', async () => {
  const starts = [], backoffs = []
  let active = 0, maximum = 0, attempts = 0
  const queue = new RpcQueue({ interval: 12, concurrency: 2, maxRetries: 2, sleep: async ms => { backoffs.push(ms) } })
  const task = async () => {
    starts.push(Date.now()); maximum = Math.max(maximum, ++active)
    await new Promise(resolve => setTimeout(resolve, 20)); active--
    return 'ok'
  }
  await Promise.all([queue.run(task), queue.run(task), queue.run(task)])
  assert.ok(maximum <= 2)
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i-1] >= 10)
  await assert.rejects(queue.run(() => { attempts++; throw Object.assign(new Error('rate limit'), { status: 429 }) }))
  assert.equal(attempts, 3); assert.deepEqual(backoffs, [1000, 2000])
})

test('queued reads re-check authorization; cache and forced reads deduplicate', async () => {
  const queue = new RpcQueue({ interval: 5, maxRetries: 0 })
  let allowed = true, calls = 0
  const blocker = queue.run(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  allowed = false
  await assert.rejects(queue.run(() => calls++, () => { if (!allowed) throw new Error('blocked') }), /blocked/)
  await blocker
  assert.equal(calls, 0)
  const key = 'test:dedup:' + Date.now()
  const fetcher = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); return 42 }
  assert.deepEqual(await Promise.all([cachedRead(key, fetcher), cachedRead(key, fetcher, { force: true })]), [42, 42])
  await cachedRead(key, fetcher); assert.equal(calls, 1)
  invalidateReads(key); await cachedRead(key, fetcher); assert.equal(calls, 2)
  await assert.rejects(cachedRead(key, fetcher, { guard: () => { throw new Error('network changed') } }), /network changed/)
})
