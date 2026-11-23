<script setup>
import { ZeroAddress } from 'ethers'
import { purchaseFunding, inventoryPercentage } from '~/contracts/batch/presentation.js'
import { sameAddress, formatAmount, shortenAddress, validAddress } from '~/utils/format.js'
import { batchPath, batchActions, listingState, purchaseState, positiveInteger, purchaseAmounts } from '~/contracts/batch/model.js'
import { batchRecords, loadBatchIndex, rememberBatchPurchase, batchScope } from '~/contracts/batch/indexer.js'
import { orderSnapshotKey, readRecord, writeRecord } from '~/contracts/storage.js'
const props = defineProps({ entityKind: { type: String, required: true } })
const { t } = useI18n(), route = useRoute(), localePath = useLocalePath()
const chain = computed(() => { const value = Number(route.params.chainId); return Number.isSafeInteger(value) && value > 0 ? value : -1 }), id = computed(() => String(route.params.id || ''))
const access = useDapp(chain, { publicRead: true, contractKind: 'batch' }), address = computed(() => access.deployment.value?.address || '')
const recent = useRecentOrders(access), feedback = useAppFeedback(), tx = useTransaction()
const record = ref(null), loading = ref(false), error = ref(''), quantity = ref('1'), agreed = ref(false), recipient = ref(''), closing = ref(false), related = ref([])
let generation = 0
const listing = computed(() => props.entityKind === 'listing' ? record.value : record.value?.listing)
const actions = computed(() => record.value && access.writeReady.value ? batchActions(record.value, access.wallet.address.value) : [])
const values = computed(() => { try { return purchaseAmounts(listing.value, quantity.value) } catch { return null } })
const state = computed(() => !record.value ? 'common.loading' : props.entityKind === 'listing' ? listingState(record.value) : purchaseState(record.value))
const amount = value => formatAmount(value, record.value?.token?.decimals)
const link = (kind, value) => localePath(batchPath(chain.value, kind, value))
const funding = computed(() => props.entityKind === 'purchase' ? purchaseFunding(record.value) : null)
const stock = computed(() => inventoryPercentage(listing.value))
const canBuy = computed(() => props.entityKind === 'listing' && listing.value && !listing.value.closed && BigInt(listing.value.remainingQuantity) > 0n && !sameAddress(listing.value.payee, access.wallet.address.value))
const payout = computed(() => !record.value ? null : props.entityKind === 'listing' ? BigInt(record.value.claimable) + BigInt(record.value.refundClaimable) : record.value.payerClaimed ? 0n : funding.value.buyer)
const unitFields = ['paymentAmount', 'payerDeposit', 'payeeDeposit']
const unitLabels = { paymentAmount: 'price', payerDeposit: 'buyerDeposit', payeeDeposit: 'sellerDeposit' }
async function connect() { try { await access.wallet.connect() } catch (cause) { feedback.notify(cause) } }
function changeQuantity(delta) {
  try { const q = BigInt(quantity.value || '1') + BigInt(delta); if (q > 0n && q <= BigInt(listing.value.remainingQuantity)) quantity.value = q.toString() } catch { quantity.value = '1' }
}
async function load(force = false) {
  const run = ++generation; error.value = ''; loading.value = false
  if (!import.meta.client || !access.ready.value) { record.value = null; return }
  try { positiveInteger(id.value) } catch { error.value = t('batch.numericId'); return }
  loading.value = true
  try {
    let result, cachedHit = false
    if (!force) {
      const cached = await readRecord(orderSnapshotKey(access.network.value, id.value, 'batch', props.entityKind))
      if (cached && Date.now() - Number(cached.updatedAt || 0) < 60000) {
        if (run !== generation) return
        result = cached; cachedHit = true
      }
    }
    result ||= await access.client().getRecord(props.entityKind, id.value, { force })
    if (run !== generation) return
    record.value = result
    if (!cachedHit) await writeRecord(orderSnapshotKey(access.network.value, id.value, 'batch', props.entityKind), result)
    if (props.entityKind === 'purchase' && access.wallet.connected.value && (sameAddress(result.payer, access.wallet.address.value) || sameAddress(result.listing?.payee, access.wallet.address.value))) {
      await rememberBatchPurchase(access.network.value, access.wallet.address.value, result)
      await writeRecord(batchScope(access.network.value, access.wallet.address.value) + ':snapshot:purchase:' + id.value, result)
    }
    await recent.remember(result)
    if (run !== generation) return
    if (access.wallet.connected.value && props.entityKind === 'listing') {
      const index = await loadBatchIndex(access.network.value, access.wallet.address.value)
      if (run !== generation) return
      const candidates = batchRecords(index, access.wallet.address.value).filter(row => row.entityKind === 'purchase' && row.listingId === id.value)
      const snapshotEntries = await Promise.all(candidates.map(async row => {
        const [shared, scoped] = await Promise.all([
          readRecord(orderSnapshotKey(access.network.value, row.id, 'batch', 'purchase')),
          readRecord(batchScope(access.network.value, access.wallet.address.value) + ':snapshot:purchase:' + row.id),
        ])
        return [row.key, [shared, scoped].filter(Boolean).sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0))[0] || null]
      }))
      const snapshots = new Map(snapshotEntries)
      const sellerPayoutClaimed = sameAddress(result.payee, access.wallet.address.value) && BigInt(result.claimable || '0') === 0n
      related.value = candidates.filter(row => {
        const purchase = snapshots.get(row.key)
        if (!purchase) return true
        if (row.buyer && purchase.settled && purchase.payerClaimed) return false
        if (row.seller && sellerPayoutClaimed && purchase.settled) return false
        return true
      }).slice(0, 3)
    }
  } catch (cause) { if (run === generation) error.value = feedback.message(cause) }
  finally { if (run === generation) loading.value = false }
}
watch([access.key, id, () => props.entityKind], () => { record.value = null; related.value = []; agreed.value = false; recipient.value = access.wallet.address.value; load() })
onMounted(() => load())
async function perform(method) {
  if (!actions.value.includes(method) || tx.busy.value) return
  if (method !== 'closeListing' && !agreed.value) { feedback.notify({ code: 'AGREEMENT_REQUIRED' }); return }
  let args = [id.value]
  if (method === 'buy') {
    try { positiveInteger(quantity.value); purchaseAmounts(listing.value, quantity.value) } catch (cause) { feedback.notify(cause); return }
    args.push(quantity.value)
  }
  if (method.startsWith('claim')) {
    const target = validAddress(recipient.value.trim())
    if (!target || sameAddress(target, ZeroAddress) || sameAddress(target, address.value)) { feedback.notify({ code: 'INVALID_ADDRESS' }); return }
    args.push(target)
  }
  closing.value = false
  const source = route.fullPath
  try { await tx.prepare(access, { method, entityKind: props.entityKind, args, onSuccess: async result => { if (route.fullPath !== source) return; if (method === 'buy') await navigateTo(link('purchase', result.id)); else { agreed.value = false; await load(true) } } }) }
  catch (cause) { feedback.notify(cause) }
}
async function share() { try { const { copyText } = await import('~/utils/clipboard.js'); await copyText(window.location.href); feedback.success(t('common.copied')) } catch (cause) { feedback.notify(cause) } }
usePactSeo('order', { privatePage: true })
onScopeDispose(() => { generation++ })
</script>
<template>
  <div class="page-shell order-page batch-page batch-detail-page" :class="{ 'batch-purchase-detail': entityKind === 'purchase' }">
    <div class="breadcrumb"><NuxtLink :to="localePath({ path: '/orders', query: { business: 'batch' } })">{{ t('batch.queryTitle') }}</NuxtLink><span>/</span>{{ t('batch.' + entityKind) }}</div>
    <div class="order-heading"><div><div class="order-title-row"><h1>{{ t('batch.' + entityKind) }} #{{ id }}</h1><BatchStatus :record="record" :entity-kind="entityKind" /></div><div class="order-identity"><span class="batch-id-copy">#{{ id }}<CopyButton :value="id" /></span><span class="batch-contract-copy" :title="address">{{ shortenAddress(address) }}<CopyButton :value="address" /></span><span class="batch-network-identity"><img v-if="access.network.value?.icon" :src="access.network.value.icon" alt="" width="23" height="23">{{ access.network.value?.name }}</span></div></div><div class="order-heading-actions"><UButton color="neutral" variant="outline" icon="i-pact-link" @click="share">{{ t('common.share') }}</UButton><UButton color="neutral" variant="outline" icon="i-pact-arrows-clockwise" :loading="loading" :disabled="!access.ready.value" @click="load(true)">{{ t('common.refresh') }}</UButton></div></div>
    <EmptyState v-if="!access.ready.value" :title="t(access.reason.value === 'undeployed' ? 'batch.notCurrentDeployment' : 'gate.networkTitle')" :description="t('gate.mismatch', { network: access.network.value?.name || chain })" />
    <div v-else-if="error" class="order-read-error"><EmptyState :title="error" /><UButton @click="load(true)">{{ t('common.retry') }}</UButton></div>
    <template v-else>
      <BatchLifecycle :record="record" :entity-kind="entityKind" />
      <div class="order-detail-layout">
        <div class="order-information">
          <section class="order-funds"><div class="section-heading"><h2>{{ t('order.funds') }}</h2><span class="order-asset"><img v-if="record?.token?.icon" :src="record.token.icon" width="26" height="26" alt="">{{ record?.token?.symbol || '—' }}</span></div>
            <div v-if="listing && !record.token.native" class="order-asset-identity"><span>{{ t('order.tokenContract') }}</span><div class="order-token-contract"><a :href="access.network.value.explorerUrl + '/address/' + listing.asset" target="_blank" rel="noopener noreferrer">{{ listing.asset }}</a><CopyButton :value="listing.asset" /></div></div>
            <dl class="batch-unit-grid"><div v-for="field in unitFields" :key="field"><dt>{{ t('batch.' + unitLabels[field]) }}</dt><dd>{{ amount(listing?.[field]) }} {{ record?.token?.symbol }}</dd></div><div v-if="entityKind === 'purchase'"><dt>{{ t('batch.quantity') }}</dt><dd>{{ record?.quantity || '—' }} {{ t('batch.units') }}</dd></div></dl>
            <template v-if="entityKind === 'listing' && listing"><div class="batch-section-heading"><h3>{{ t('batch.inventory') }}</h3></div><dl class="batch-stock-grid"><div><dt>{{ t('batch.quantity') }}</dt><dd>{{ listing.quantity }}</dd></div><div><dt>{{ t(listing.closed ? 'batch.unsoldAtClose' : 'batch.stock') }}</dt><dd class="accent">{{ listing.remainingQuantity }}</dd></div><div><dt>{{ t('batch.sold') }}</dt><dd>{{ BigInt(listing.quantity) - BigInt(listing.remainingQuantity) }}</dd></div></dl><UProgress :model-value="stock" :max="100" :aria-label="t('batch.stock')" class="batch-stock-progress" /><dl v-if="sameAddress(listing.payee, access.wallet.address.value)" class="order-money-grid batch-claim-grid"><div><dt>{{ t('batch.sellerBalance') }}</dt><dd>{{ amount(record.claimable) }} {{ record.token.symbol }}</dd></div><div><dt>{{ t('batch.claimListingRefund') }}</dt><dd>{{ amount(record.refundClaimable) }} {{ record.token.symbol }}</dd></div></dl></template>
            <dl v-if="funding" class="batch-total-grid"><div v-for="(value, key) in { payment: funding.payment, payerDeposit: funding.buyer, payeeDeposit: funding.seller, total: funding.total }" :key="key"><dt>{{ t('create.' + key) }}</dt><dd>{{ amount(value) }} {{ record.token.symbol }}</dd></div></dl>
          </section>
          <section v-if="listing" class="batch-parties"><h2 v-if="entityKind === 'purchase'">{{ t('order.parties') }}</h2><BatchParticipant v-if="entityKind === 'purchase'" :address="record.payer" role="payer" :wallet="access.wallet.address.value" /><BatchParticipant :address="listing.payee" role="payee" :wallet="access.wallet.address.value" /><NuxtLink v-if="entityKind === 'purchase'" class="batch-parent-link" :to="link('listing', record.listingId)"><span>{{ t('batch.listing') }}</span><strong>#{{ record.listingId }}<SiteIcon name="arrow-right" /></strong></NuxtLink></section>
          <section v-if="entityKind === 'listing' && access.wallet.connected.value" class="batch-related"><div class="batch-related-heading"><h2>{{ t('batch.relatedPurchases') }}</h2><UButton size="sm" :to="localePath({ path: '/account', query: { business: 'batch' } })" variant="ghost" color="primary" trailing-icon="i-pact-arrow-right">{{ t('account.sync') }}</UButton></div><p class="field-hint">{{ t('batch.partialHistory') }}</p><NuxtLink v-for="row in related" :key="row.key" class="recent-row" :to="link('purchase', row.id)"><span>{{ t('batch.purchase') }} #{{ row.id }}</span><span>{{ row.quantity }} {{ t('batch.units') }}</span><SiteIcon name="arrow-right" /></NuxtLink></section>
        </div>
        <aside class="order-action-panel batch-action-panel" :aria-busy="loading"><h2 class="order-action-title"><SiteIcon v-if="!record" name="spinner-gap" class="animate-spin" />{{ t(canBuy ? 'batch.buy' : actions.includes('confirmReceipt') ? 'batch.confirmReceipt' : state) }}</h2>
          <p v-if="canBuy">{{ t('batch.buyDescription') }}</p><p v-else-if="record && entityKind === 'purchase' && !record.settled">{{ t('batch.confirmHint') }}</p>
          <UFormField v-if="canBuy" :label="t('batch.quantity')" class="batch-quantity-field"><div class="batch-quantity-control"><UButton variant="ghost" color="neutral" icon="i-pact-caret-left" :aria-label="t('common.previous')" :disabled="quantity === '1'" @click="changeQuantity(-1)" /><UInput v-model="quantity" inputmode="numeric" :aria-label="t('batch.quantity')" class="w-full" /><UButton variant="ghost" color="neutral" icon="i-pact-plus" :aria-label="t('common.next')" @click="changeQuantity(1)" /></div></UFormField>
          <div v-if="record" class="batch-payout-block"><div class="batch-payout-value"><span>{{ t(canBuy ? 'create.myFunding' : entityKind === 'listing' ? 'account.claimable' : record.settled ? 'batch.buyerRefund' : 'order.expected') }}</span><strong>{{ amount(canBuy ? values?.funding : payout) }} {{ record.token.symbol }}</strong><small v-if="canBuy && values">{{ t('create.payment') }} {{ amount(BigInt(quantity) * BigInt(listing.paymentAmount)) }} + {{ t('create.payerDeposit') }} {{ amount(values.payerAmount) }}</small></div><img src="/images/pact/confirmation-helper.png" alt="" width="160" height="160" loading="lazy"></div>
          <dl v-if="funding" class="batch-seller-payout"><div><dt>{{ t('batch.sellerPayout') }}</dt><dd>{{ amount(funding.sellerPayout) }} {{ record.token.symbol }}</dd></div></dl>
          <UFormField v-if="actions.some(action => action.startsWith('claim'))" :label="t('order.recipient')" class="recipient-field"><UInput v-model="recipient" class="w-full" spellcheck="false" autocomplete="off" /></UFormField>
          <template v-if="actions.some(action => action !== 'closeListing')"><UCheckbox v-model="agreed" :label="t(actions.includes('confirmReceipt') ? 'batch.confirmHint' : actions.includes('buy') ? 'batch.boundary' : 'batch.claimsSeparate')" class="action-agreement" /><UButton v-for="action in actions.filter(action => action !== 'closeListing')" :key="action" size="xl" class="order-primary" :loading="tx.busy.value" trailing-icon="i-pact-arrow-right" @click="perform(action)">{{ t('batch.' + action) }}</UButton><p class="preflight-caption">{{ t('create.preflight') }}</p></template>
          <UButton v-if="record && !access.wallet.connected.value" class="order-primary batch-connect-action" icon="i-pact-wallet" :loading="access.wallet.busy.value" @click="connect">{{ t('wallet.connect') }}</UButton>
          <UButton v-if="actions.includes('closeListing')" class="cancel-order-button" color="error" variant="outline" @click="closing = true">{{ t('batch.closeListing') }}</UButton>
          <div class="batch-action-note"><SiteIcon name="info" /><p>{{ t('batch.claimsSeparate') }}</p></div><p v-if="entityKind === 'purchase' && record && !record.settled" class="batch-boundary-note">{{ t('batch.boundary') }}</p><p v-if="record?.updatedAt" class="updated-note">{{ t('order.refreshHint') }} {{ new Date(record.updatedAt).toLocaleTimeString() }}</p>
        </aside>
      </div>
    </template>
    <UModal v-model:open="closing" :title="t('batch.closeListing')" :description="t('batch.closeHint')"><template #footer><UButton color="neutral" variant="outline" @click="closing = false">{{ t('common.back') }}</UButton><UButton color="error" @click="perform('closeListing')">{{ t('batch.closeListing') }}</UButton></template></UModal>
  </div>
</template>
