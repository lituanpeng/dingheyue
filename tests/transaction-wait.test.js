import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitForReceipt } from '../app/contracts/transactions.js'

const tx = { hash: '0x' + '11'.repeat(32) }
const identity = { assert() {} }
const flush = () => new Promise(resolve => setImmediate(resolve))

test('an already stopped receipt wait does not request RPC', async () => {
  const controller = new AbortController(); controller.abort()
  let reads = 0
  const client = { provider: { getTransactionReceipt: async () => { reads++; return null } } }
  await assert.rejects(waitForReceipt(client, tx, identity, { signal: controller.signal }), { code: 'WAIT_CANCELLED' })
  assert.equal(reads, 0)
})

test('stopping a receipt wait clears the polling timer and prevents another request', async () => {
  const controller = new AbortController()
  let reads = 0
  const client = { provider: { getTransactionReceipt: async () => { reads++; return null } } }
  const waiting = waitForReceipt(client, tx, identity, { interval: 60000, signal: controller.signal })
  await flush()
  assert.equal(reads, 1)
  controller.abort()
  await assert.rejects(waiting, { code: 'WAIT_CANCELLED' })
  await flush()
  assert.equal(reads, 1)
})

test('a receipt arriving after stop is ignored instead of continuing the transaction flow', async () => {
  const controller = new AbortController()
  let finish
  const client = { provider: { getTransactionReceipt: () => new Promise(resolve => { finish = resolve }) } }
  const waiting = waitForReceipt(client, tx, identity, { signal: controller.signal })
  controller.abort(); finish({ status: 1 })
  await assert.rejects(waiting, { code: 'WAIT_CANCELLED' })
})

test('normal successful receipts and failed receipts retain their existing behavior', async () => {
  const receipt = { hash: tx.hash, status: 1 }
  assert.equal(await waitForReceipt({ provider: { getTransactionReceipt: async () => receipt } }, tx, identity), receipt)
  await assert.rejects(waitForReceipt({ provider: { getTransactionReceipt: async () => ({ status: 0 }) } }, tx, identity), { code: 'PRECHECK_FAILED' })
})
