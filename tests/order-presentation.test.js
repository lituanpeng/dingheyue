import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { ZeroAddress } from 'ethers'
import { allFundsClaimed, orderGuidance, orderLifecycle, participantStatus } from '../app/contracts/presentation.js'
import { orderActions } from '../app/contracts/model.js'

const payer = '0x' + '11'.repeat(20), payee = '0x' + '22'.repeat(20), outsider = '0x' + '33'.repeat(20)
const order = (state, fields = {}) => ({ state, creator: payer, designatedCounterparty: ZeroAddress, counterparty: payee, payer, payee, asset: ZeroAddress, creatorRole: 0, paymentAmount: '100', payerDeposit: '20', payeeDeposit: '20', payerConfirmed: false, payeeConfirmed: false, payerClaimed: false, payeeClaimed: false, ...fields })

test('cancelled and settled orders always have terminal titles, with or without a claim action', () => {
  for (const [state, prefix] of [[4, 'cancelled'], [5, 'settled']]) {
    const pending = order(state)
    assert.deepEqual(orderActions(pending, payer), ['claim'])
    assert.equal(orderGuidance(pending, payer).title, 'state.' + prefix)
    assert.equal(orderGuidance(pending, payer).hint, 'order.' + prefix + 'Hint')
    const claimed = order(state, { payerClaimed: true })
    assert.deepEqual(orderActions(claimed, payer), [])
    assert.equal(orderGuidance(claimed, payer).title, 'state.' + prefix)
    assert.equal(orderGuidance(claimed, payer).hint, 'order.' + prefix + 'ClaimedHint')
    assert.equal(orderGuidance(pending, outsider).hint, 'order.' + prefix + 'PublicHint')
  }
})

test('cancelling before acceptance only requires the funded creator to claim', () => {
  const cancelled = order(4, { payee: ZeroAddress, counterparty: ZeroAddress })
  assert.equal(allFundsClaimed(cancelled), false)
  cancelled.payerClaimed = true
  assert.equal(allFundsClaimed(cancelled), true)
  assert.equal(orderGuidance(cancelled, payer).hint, 'order.allClaimedHint')
  assert.equal(orderGuidance(cancelled, outsider).boundary, 'order.closedBoundary')
  for (const compact of [false, true]) {
    const lifecycle = orderLifecycle(cancelled, compact)
    assert.deepEqual(lifecycle.items, ['order.lifecycle.0', 'state.cancelled', 'order.refundClaims'])
    assert.equal(lifecycle.step, lifecycle.items.length)
  }
})

test('cancelled flow never shows settlement, and settled flow completes only after both claims', () => {
  for (const compact of [false, true]) {
    const cancelled = orderLifecycle(order(4), compact)
    assert.equal(cancelled.items.includes('order.lifecycle.4'), false)
    assert.equal(cancelled.step, 2)
    const pendingClaim = orderLifecycle(order(5, { payerClaimed: true }), compact)
    assert.equal(pendingClaim.step, pendingClaim.items.length - 1)
    const finished = orderLifecycle(order(5, { payerClaimed: true, payeeClaimed: true }), compact)
    assert.equal(finished.step, finished.items.length)
  }
})

test('participant badges use participation, activation, confirmation and claim status at the right stages', () => {
  assert.equal(participantStatus(order(1, { payee: ZeroAddress }), 'payee'), 'order.notJoined')
  assert.equal(participantStatus(order(2), 'payer'), 'order.notActive')
  assert.equal(participantStatus(order(3), 'payer'), 'order.notConfirmed')
  assert.equal(participantStatus(order(3, { payerConfirmed: true }), 'payer'), 'order.confirmed')
  for (const state of [4, 5]) {
    assert.equal(participantStatus(order(state, { payerConfirmed: true }), 'payer'), 'order.notClaimed')
    assert.equal(participantStatus(order(state, { payerClaimed: true }), 'payer'), 'order.claimed')
  }
})

test('acceptance and activation guidance distinguishes creators, eligible wallets and observers', () => {
  const publicOrder = order(1, { payee: ZeroAddress, counterparty: ZeroAddress })
  assert.equal(orderGuidance(publicOrder, payer).title, 'order.waitingAcceptTitle')
  assert.equal(orderGuidance(publicOrder, payee).hint, 'order.publicAcceptHint')
  const designated = { ...publicOrder, designatedCounterparty: payee }
  assert.equal(orderGuidance(designated, payer).hint, 'order.waitingDesignatedAccept')
  assert.equal(orderGuidance(designated, payee).hint, 'order.designatedAcceptHint')
  assert.equal(orderGuidance(designated, outsider).hint, 'order.designatedOnlyHint')
  assert.equal(orderGuidance(order(2), payer).title, 'order.activate')
  assert.equal(orderGuidance(order(2), payee).title, 'order.waitingActivationTitle')
  assert.equal(orderGuidance(order(2), outsider).title, 'order.waitingActivationTitle')
})

test('only a participant who has confirmed is told to wait for the other confirmation', () => {
  const active = order(3, { payerConfirmed: true })
  assert.equal(orderGuidance(active, payer).hint, 'order.waitingConfirm')
  assert.equal(orderGuidance(active, payee).hint, 'order.nextHint')
  assert.equal(orderGuidance(active, outsider).title, 'state.active')
  assert.equal(orderGuidance(active, outsider).hint, 'order.activeHint')
  assert.equal(orderGuidance(null, payer).title, 'common.loading')
})

test('all guidance, lifecycle and participant status keys exist in both languages', async () => {
  const dictionaries = await Promise.all(['en', 'zh-CN'].map(locale => fs.readFile(new URL('../i18n/locales/' + locale + '.json', import.meta.url), 'utf8').then(JSON.parse)))
  const cases = [null, ...[1, 2, 3, 4, 5].flatMap(state => [order(state), order(state, { payerClaimed: true, payerConfirmed: true }), order(state, { payerClaimed: true, payeeClaimed: true }), order(state, { designatedCounterparty: payee, payee: ZeroAddress })])]
  for (const current of cases) for (const address of [payer, payee, outsider]) {
    const guidance = orderGuidance(current, address)
    const keys = [...Object.values(guidance), ...orderLifecycle(current).items, ...orderLifecycle(current, true).items, participantStatus(current, 'payer'), participantStatus(current, 'payee')]
    for (const key of keys.filter(Boolean)) for (const dictionary of dictionaries) assert.equal(typeof key.split('.').reduce((value, part) => value?.[part], dictionary), 'string', key)
  }
})
