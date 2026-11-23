import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { computed, reactive } from 'vue'

const middlewareSource = fs.readFileSync('app/middleware/business.global.js', 'utf8').replace('export default', '')
test('typed detail links override remembered business; untyped pages restore the remembered choice', () => {
  const store = { business: 'batch' }
  const middleware = vm.runInNewContext(middlewareSource, { defineNuxtRouteMiddleware: fn => fn, usePreferencesStore: () => store, navigateTo: target => target })
  middleware({ params: { orderId: '0xid' }, query: { business: 'batch' } })
  assert.equal(store.business, 'single')
  middleware({ path: '/batch/80002/listings/1', params: {}, query: {} })
  assert.equal(store.business, 'batch')
  const restored = middleware({ path: '/zh-CN/account', params: {}, query: {}, hash: '' })
  assert.equal(restored.query.business, 'batch')
  assert.equal(restored.path, '/zh-CN/account')
})
test('switching from a detail goes to search without reinterpreting its ID or leaving batch mode stuck on', async () => {
  const store = { business: 'batch' }, route = reactive({ path: '/batch/80002/listings/1', params: {}, query: {} }), navigations = []
  const source = fs.readFileSync('app/composables/useBusinessMode.js', 'utf8').replace('export function', 'function')
  const useBusinessMode = vm.runInNewContext(source + '\nuseBusinessMode', { computed, usePreferencesStore: () => store, useRoute: () => route, useLocalePath: () => path => path, useRouteBaseName: () => () => 'batch-chainId-listings-id', navigateTo: target => navigations.push(target) })
  const business = useBusinessMode()
  assert.equal(business.mode.value, 'batch')
  await business.select('single')
  assert.equal(store.business, 'single')
  assert.equal(navigations[0].path, '/orders')
  assert.equal(Object.keys(navigations[0].query).length, 0)
})
