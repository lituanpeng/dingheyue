import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import { computed, effectScope, nextTick, onScopeDispose, ref, watch } from 'vue'
import { namespace, readRecord, writeRecord, updateRecord } from '../app/contracts/storage.js'

const source = (await fs.readFile(new URL('../app/composables/useRecentOrders.js', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '').replaceAll('import.meta.client', 'true')
  .replace('export function useRecentOrders', 'function useRecentOrders')
const order = number => ({ id: '0x' + number.toString(16).padStart(64, '0'), chainId: 80002, state: '1', token: { symbol: 'POL' } })
const summary = number => ({ ...order(number), symbol: 'POL' })
let fixtureId = 0
function fixture(t, overrides = {}) {
  const access = {
    ready: ref(true), key: ref('initial'),
    network: ref({ chainId: 80002, pactLock: { address: '0x' + (++fixtureId).toString(16).padStart(40, '0') } }),
    wallet: { address: ref('0x' + '11'.repeat(20)) }, guard() {},
  }
  const scope = effectScope()
  t.after(() => scope.stop())
  const useRecentOrders = vm.runInNewContext(source + '\nuseRecentOrders', {
    ref, watch, onScopeDispose, namespace, readRecord, writeRecord, updateRecord, ...overrides,
  })
  return { access, key: () => namespace(access.network.value, access.wallet.address.value) + ':recent', start: () => scope.run(() => useRecentOrders(access)) }
}
const flush = async () => { await nextTick(); await new Promise(resolve => setImmediate(resolve)); await nextTick() }
const ids = records => Array.from(records, record => record.id)

test('a query before history loads merges the saved history; the late initial read cannot replace it', async t => {
  let release
  const f = fixture(t, { readRecord: () => new Promise(resolve => { release = resolve }) })
  await writeRecord(f.key(), [summary(2), summary(1)])
  const recent = f.start()
  await recent.remember(order(3))
  assert.deepEqual(ids(await readRecord(f.key())), [order(3).id, order(2).id, order(1).id])
  release([summary(2), summary(1)])
  await flush()
  assert.deepEqual(ids(recent.records.value), [order(3).id, order(2).id, order(1).id])
})

test('two mounted pages merge concurrent queries instead of overwriting each other', async t => {
  const f = fixture(t)
  await writeRecord(f.key(), [summary(1)])
  const query = f.start(), detail = f.start()
  await flush()
  await Promise.all([query.remember(order(2)), detail.remember(order(3))])
  assert.equal((await readRecord(f.key())).length, 3)
  assert.deepEqual(new Set(ids(await readRecord(f.key()))), new Set([order(1).id, order(2).id, order(3).id]))
})

test('clearing history prevents a late read from restoring the deleted list', async t => {
  let release
  const f = fixture(t, { readRecord: () => new Promise(resolve => { release = resolve }) })
  await writeRecord(f.key(), [summary(1)])
  const recent = f.start()
  await recent.clear()
  release([summary(1)])
  await flush()
  assert.equal(recent.records.value.length, 0)
  assert.equal((await readRecord(f.key())).length, 0)
})

test('late writes stay in their original wallet scope and cannot overwrite the new wallet UI', async t => {
  let release
  const f = fixture(t, { updateRecord: (key, update) => new Promise(resolve => { release = async () => resolve(await updateRecord(key, update)) }) })
  const originalKey = f.key()
  const recent = f.start()
  await flush()
  const pending = recent.remember(order(1))
  f.access.wallet.address.value = '0x' + '22'.repeat(20)
  f.access.key.value = 'new-wallet'
  await writeRecord(f.key(), [summary(2)])
  await flush()
  await release()
  await pending
  assert.deepEqual(ids(recent.records.value), [order(2).id])
  assert.deepEqual(ids(await readRecord(originalKey)), [order(1).id])
  assert.deepEqual(ids(await readRecord(f.key())), [order(2).id])
})

test('only the eleventh distinct order evicts history and differently cased IDs count once', async t => {
  const f = fixture(t), recent = f.start()
  await flush()
  for (let n = 1; n <= 10; n++) await recent.remember(order(n))
  const repeat = order(10)
  repeat.id = repeat.id.slice(0, 2) + repeat.id.slice(2).toUpperCase()
  await recent.remember(repeat)
  assert.equal((await readRecord(f.key())).length, 10)
  assert.equal((await readRecord(f.key()))[0].id, order(10).id)
  await recent.remember(order(11))
  const saved = await readRecord(f.key())
  assert.equal(saved.length, 10)
  assert.equal(saved[0].id, order(11).id)
  assert.equal(saved.some(record => record.id === order(1).id), false)
})
