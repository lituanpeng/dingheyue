import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import { computed, ref } from 'vue'

const source = (await fs.readFile(new URL('../app/composables/useTransaction.js', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '').replace('export function useTransaction', 'function useTransaction')
const orderId = '0x' + 'ab'.repeat(32)
function fixture({ reset = false, authorized = false } = {}) {
  const app = {}, calls = { checks: 0, preflights: 0, sent: [], approvals: [], pending: [], forgotten: [], indexed: [] }
  const controls = { authorized, failPreflight: false, pending: false, rejectGrant: false }
  const state = ref(null)
  const identity = { address: '0x' + '11'.repeat(20), chainId: 80002, assert() {} }
  const receipt = hash => ({ hash, status: 1, logs: [] })
  const client = {
    network: { name: 'Amoy', chainId: 80002, pactLock: { address: '0x' + '22'.repeat(20) } },
    token: async () => ({ symbol: 'USDC', decimals: 6 }),
    provider: { getTransactionReceipt: async hash => receipt(hash) },
    invalidate() {}, getOrder: async () => ({}),
  }
  const access = { guard() {}, client: () => client, identity: () => identity, wallet: { getSigner() {} } }
  const reviewTransaction = async () => {
    calls.checks++
    if (controls.reviewGate) await controls.reviewGate
    return { approval: !controls.authorized, reset, asset: 'token', funding: 100n }
  }
  const useTransaction = vm.runInNewContext(source + '\nuseTransaction', {
    computed, AbortController,
    useState: (_, factory) => { state.value ??= factory(); return state },
    useNuxtApp: () => app,
    reviewTransaction,
    prepareTransaction: async () => {
      const plan = await reviewTransaction()
      if (plan.approval) return plan
      calls.preflights++
      if (controls.preflightGate) await controls.preflightGate
      if (controls.failPreflight) throw { code: 'PRECHECK_FAILED' }
      return { approval: false, funding: 100n, asset: 'token' }
    },
    prepareApproval: async (_, __, ___, amount) => { calls.approvals.push(amount); if (controls.approvalGate) await controls.approvalGate; return { amount } },
    sendPrepared: async (_, plan) => {
      if (controls.rejectGrant && plan.approval && plan.amount > 0n) throw { code: 'REJECTED' }
      calls.sent.push(plan)
      const hash = '0x' + calls.sent.length.toString().padStart(64, '0')
      if (controls.signatureGate) await controls.signatureGate
      return { hash, plan }
    },
    waitForReceipt: async (_, transaction) => {
      if (controls.receiptGate) await controls.receiptGate
      if (controls.pending) throw { code: 'PENDING_TRANSACTION' }
      const plan = transaction.plan
      if (plan.approval) controls.authorized = plan.amount > 0n
      return receipt(transaction.hash)
    },
    rememberPending: async (network, address, record) => { calls.pending.push({ network, address, ...record }) }, forgetPending: async (_, __, hash) => { calls.forgotten.push(hash) }, indexOwnReceipt: async (_, __, receipt) => { calls.indexed.push(receipt.hash) },
    writeRecord: async () => {}, namespace: () => 'fixture', claimable: () => 0n,
    sameAddress: (a, b) => a === b, decodeError: error => error.code,
    orderIdFromReceipt: () => orderId, appError: code => ({ code }),
  })
  return { tx: useTransaction(), access, controls, calls, app }
}
const request = { method: 'createOrder', asset: 'token', funding: 100n }

test('confirmed approval waits for Continue and runs the contract preflight only once after approval', async () => {
  const f = fixture()
  await f.tx.prepare(f.access, request)
  assert.equal(f.tx.state.value.phase, 'approval')
  await f.tx.proceed()
  assert.equal(f.tx.state.value.phase, 'approved')
  assert.equal(f.calls.checks, 1)
  assert.equal(f.calls.preflights, 0)
  assert.equal(f.calls.sent.length, 1)
  assert.equal(f.tx.state.value.hash, '')
  assert.ok(f.tx.state.value.approvalHash)
  await f.tx.prepare(f.access, { ...request, method: 'acceptOrder' })
  assert.equal(f.app._pactTransaction.request.method, 'createOrder')
  await f.tx.proceed()
  assert.equal(f.calls.checks, 2)
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.calls.sent.length, 2)
  assert.equal(f.tx.state.value.phase, 'success')
})

test('failed preflight after approval never requests a contract signature', async () => {
  const f = fixture()
  await f.tx.prepare(f.access, request)
  await f.tx.proceed()
  f.controls.failPreflight = true
  await f.tx.proceed()
  assert.equal(f.tx.state.value.phase, 'error')
  assert.equal(f.tx.state.value.error, 'PRECHECK_FAILED')
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.calls.sent.length, 1)
})

test('rechecking a confirmed grant does not simulate until Continue', async () => {
  const f = fixture()
  await f.tx.prepare(f.access, request)
  f.controls.pending = true
  await f.tx.proceed()
  assert.equal(f.tx.state.value.phase, 'unconfirmed')
  f.controls.pending = false
  f.controls.authorized = true
  await f.tx.recheck()
  assert.equal(f.tx.state.value.phase, 'approved')
  assert.equal(f.tx.state.value.error, '')
  assert.equal(f.calls.checks, 1)
  await f.tx.proceed()
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.tx.state.value.phase, 'success')
})

test('a recovered reset receipt resumes the required grant, not the contract call', async () => {
  const f = fixture({ reset: true })
  await f.tx.prepare(f.access, request)
  f.controls.pending = true
  await f.tx.proceed()
  f.controls.pending = false
  await f.tx.recheck()
  assert.equal(f.tx.state.value.phase, 'approval')
  assert.equal(f.tx.state.value.approvalHash, '')
  await f.tx.proceed()
  assert.deepEqual(f.calls.approvals, [0n, 100n])
  assert.equal(f.tx.state.value.phase, 'approved')
  assert.equal(f.calls.preflights, 0)
  await f.tx.proceed()
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.tx.state.value.phase, 'success')
})

test('rejecting the grant after a confirmed reset is not shown as an unconfirmed transaction', async () => {
  const f = fixture({ reset: true })
  await f.tx.prepare(f.access, request)
  f.controls.rejectGrant = true
  await f.tx.proceed()
  assert.equal(f.tx.state.value.phase, 'error')
  assert.equal(f.tx.state.value.hash, '')
  assert.equal(f.calls.preflights, 0)
})

test('opening an authorized transaction performs no simulation; failure on Continue never requests a signature', async () => {
  const f = fixture({ authorized: true })
  await f.tx.prepare(f.access, request)
  assert.equal(f.tx.state.value.phase, 'ready')
  assert.equal(f.calls.preflights, 0)
  assert.equal(f.tx.state.value.preflightPassed, false)
  f.controls.failPreflight = true
  await f.tx.proceed()
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.calls.sent.length, 0)
  assert.equal(f.tx.state.value.phase, 'error')
  assert.equal(f.tx.state.value.preflightPassed, false)
})

test('an authorized transaction is simulated once on Continue, including repeated clicks', async () => {
  const f = fixture({ authorized: true })
  await f.tx.prepare(f.access, request)
  assert.equal(f.calls.preflights, 0)
  await Promise.all([f.tx.proceed(), f.tx.proceed()])
  assert.equal(f.calls.preflights, 1)
  assert.equal(f.calls.sent.length, 1)
  assert.equal(f.tx.state.value.phase, 'success')
  assert.equal(f.tx.state.value.preflightPassed, true)
})


const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const flush = () => new Promise(resolve => setImmediate(resolve))

test('closing during review immediately unlocks the UI and late results cannot overwrite a new dialog', async () => {
  const f = fixture({ authorized: true }), gate = deferred()
  f.controls.reviewGate = gate.promise
  const old = f.tx.prepare(f.access, request)
  await flush()
  assert.equal(f.tx.busy.value, true)
  f.tx.close()
  assert.equal(f.tx.busy.value, false)
  assert.equal(f.tx.state.value.open, false)
  f.controls.reviewGate = null
  await f.tx.prepare(f.access, { ...request, method: 'acceptOrder', args: [orderId] })
  gate.resolve(); await old
  assert.equal(f.tx.state.value.action, 'acceptOrder')
  assert.equal(f.tx.state.value.phase, 'ready')
  assert.equal(f.calls.sent.length, 0)
})

test('closing while preflight is pending prevents the subsequent wallet signature', async () => {
  const f = fixture({ authorized: true }), gate = deferred()
  await f.tx.prepare(f.access, request)
  f.controls.preflightGate = gate.promise
  const old = f.tx.proceed()
  await flush(); assert.equal(f.tx.state.value.phase, 'preparing')
  f.tx.close(); gate.resolve(); await old
  assert.equal(f.calls.sent.length, 0)
  assert.equal(f.tx.busy.value, false)
})

test('a late signature result saves its original transaction without changing the next dialog or polling', async () => {
  const f = fixture({ authorized: true }), gate = deferred()
  await f.tx.prepare(f.access, request)
  f.controls.signatureGate = gate.promise
  const old = f.tx.proceed()
  await flush(); assert.equal(f.tx.state.value.phase, 'signing')
  f.tx.close()
  assert.equal(f.tx.busy.value, false)
  f.controls.signatureGate = null
  await f.tx.prepare(f.access, { ...request, method: 'acceptOrder', args: [orderId] })
  gate.resolve(); await old
  assert.equal(f.tx.state.value.action, 'acceptOrder')
  assert.equal(f.tx.state.value.phase, 'ready')
  assert.equal(f.tx.state.value.hash, '')
  assert.equal(f.calls.pending.length, 1)
  assert.equal(f.calls.pending[0].method, 'createOrder')
  assert.equal(f.calls.pending[0].orderId, '')
  assert.equal(f.calls.forgotten.length, 0)
  assert.equal(f.calls.indexed.length, 0)
})

test('a late wallet rejection does not replace the newly opened transaction with an error', async () => {
  const f = fixture({ authorized: true }), gate = deferred()
  await f.tx.prepare(f.access, request)
  f.controls.signatureGate = gate.promise
  const old = f.tx.proceed()
  await flush(); f.tx.close()
  f.controls.signatureGate = null
  await f.tx.prepare(f.access, request)
  gate.reject({ code: 'REJECTED' }); await old
  assert.equal(f.tx.state.value.phase, 'ready')
  assert.equal(f.tx.state.value.error, '')
})

test('closing a reset-approval wait aborts waiting and never sends the grant or contract call', async () => {
  const f = fixture({ reset: true }), gate = deferred()
  await f.tx.prepare(f.access, request)
  f.controls.receiptGate = gate.promise
  const old = f.tx.proceed()
  await flush(); assert.equal(f.tx.state.value.phase, 'pending')
  const ctx = f.app._pactTransaction
  f.tx.close()
  assert.equal(ctx.controller.signal.aborted, true)
  gate.resolve(); await old
  assert.deepEqual(f.calls.approvals, [0n])
  assert.equal(f.calls.sent.length, 1)
  assert.equal(f.calls.pending.length, 1)
  assert.equal(f.calls.forgotten.length, 0)
  assert.equal(f.tx.state.value.open, false)
})
