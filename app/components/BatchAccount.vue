<script setup>
import { batchPath, listingState, purchaseState } from '~/contracts/batch/model.js'
import { pendingBatchTransactions, forgetBatchPending } from '~/contracts/batch/pending.js'
import { indexBatchReceipt, loadBatchIndex } from '~/contracts/batch/indexer.js'
import { shortenAddress, formatAmount } from '~/utils/format.js'
const { t } = useI18n(), localePath = useLocalePath()
const access = useDapp(undefined, { contractKind: 'batch' }), account = useAccountOrders(access, { batch: true }), feedback = useAppFeedback()
const { store, orders } = account
const view = ref('published'), page = ref(1), clearOpen = ref(false), rangeOpen = ref(false), latest = ref(false), startBlock = ref(''), rangeError = ref(''), pending = ref([]), checking = ref('')
const scanFrom = computed(() => store.index?.scanFrom ?? access.deployment.value?.deploymentBlock)
const inView = (row, key) => key === 'published' ? row.entityKind === 'listing' : row.entityKind === 'purchase' && row[key === 'bought' ? 'buyer' : 'seller']
const counts = computed(() => Object.fromEntries(['published', 'bought', 'soldOrders'].map(key => [key, orders.value.filter(row => inView(row, key)).length])))
const filtered = computed(() => orders.value.filter(row => inView(row, view.value)))
const visible = computed(() => filtered.value.slice((page.value - 1) * 10, page.value * 10))
const rows = computed(() => visible.value.map(row => ({ ...row, snapshot: store.snapshots[row.key] })))
const progress = computed(() => { const first = scanFrom.value - 1, target = store.index?.target; return target == null ? 0 : target <= first ? 100 : Math.max(0, Math.min(100, (store.index.cursor - first) * 100 / (target - first))) })
const columns = computed(() => [{ accessorKey: 'id', header: t('common.id') }, { id: 'status', header: t('account.status') }, { id: 'quantity', header: t('batch.quantity') }, { id: 'funds', header: t('order.funds') }, { id: 'updated', header: t('common.updated') }, { id: 'actions', header: t('account.operations') }])
function funds(row) {
  const value = row.snapshot
  if (!value) return '—'
  const amount = row.entityKind === 'listing' ? BigInt(value.claimable) + BigInt(value.refundClaimable) : row.buyer ? value.payerClaimed ? 0n : BigInt(value.quantity) * BigInt(value.listing.payerDeposit) : BigInt(value.quantity) * (BigInt(value.listing.paymentAmount) + BigInt(value.listing.payeeDeposit))
  const label = row.entityKind === 'listing' ? 'account.claimable' : row.buyer ? 'batch.buyerRefund' : 'batch.sellerPayout'
  return t(label) + ': ' + formatAmount(amount, value.token.decimals) + ' ' + value.token.symbol
}
const link = row => localePath(batchPath(access.chainId.value, row.entityKind, row.id))
const state = row => t(row.entityKind === 'listing' ? listingState(row.snapshot) : purchaseState(row.snapshot))
watch(view, () => { page.value = 1 })
watch(() => filtered.value.length, () => { if ((page.value - 1) * 10 >= filtered.value.length) page.value = 1 })
watch([access.key, access.ready, () => visible.value.map(row => row.key).join(',')], () => account.scheduleVisible(visible.value.map(row => row.key)), { immediate: true, flush: 'sync' })
watch(access.key, () => { clearOpen.value = false; rangeOpen.value = false; page.value = 1; checking.value = '' })
async function refresh(row) { try { await account.refresh(row.key) } catch (error) { feedback.notify(error) } }
function openRange(skip) { latest.value = skip; startBlock.value = String(scanFrom.value || ''); rangeError.value = ''; rangeOpen.value = true }
async function saveRange() {
  rangeError.value = ''
  try { await account.setStart({ latest: latest.value, startBlock: startBlock.value.trim() }); rangeOpen.value = false; feedback.success(t('account.rangeSaved')) }
  catch (error) { rangeError.value = feedback.message(error) }
}
async function clear() { try { await account.clear(); clearOpen.value = false; feedback.success(t('account.clearSuccess')) } catch (error) { feedback.notify(error) } }
let pendingRun = 0
async function loadPending() {
  const run = ++pendingRun; pending.value = []
  if (!import.meta.client || !access.ready.value) return
  const records = await pendingBatchTransactions(access.network.value, access.wallet.address.value)
  if (run === pendingRun) pending.value = records
}
watch([access.key, access.ready], loadPending, { immediate: true })
async function checkPending(record) {
  if (checking.value) return
  checking.value = record.hash
  const key = access.key.value
  try {
    const client = access.client(), wallet = access.wallet.address.value, receipt = await client.provider.getTransactionReceipt(record.hash)
    if (key !== access.key.value) return
    if (!receipt) { feedback.success(t('tx.pendingHint')); return }
    await forgetBatchPending(client.network, wallet, record.hash)
    if (receipt.status !== 1) throw { code: 'PRECHECK_FAILED' }
    client.invalidate()
    await indexBatchReceipt(client, wallet, receipt)
    if (key !== access.key.value) return
    const index = await loadBatchIndex(client.network, wallet)
    if (key !== access.key.value) return
    store.index = index
    if (record.orderId) await account.refresh(record.entityKind + ':' + record.orderId)
    if (key === access.key.value) { await loadPending(); feedback.success(t('tx.success')) }
  } catch (error) { if (key === access.key.value) { feedback.notify(error); await loadPending() } }
  finally { if (key === access.key.value) checking.value = '' }
}
let timer
function refreshVisible() { if (!document.hidden) account.scheduleVisible(visible.value.map(row => row.key)) }
onMounted(() => { timer = setInterval(refreshVisible, 60000); document.addEventListener('visibilitychange', refreshVisible); window.addEventListener('focus', refreshVisible) })
onScopeDispose(() => { pendingRun++; clearInterval(timer); if (import.meta.client) { document.removeEventListener('visibilitychange', refreshVisible); window.removeEventListener('focus', refreshVisible) } })
usePactSeo('account', { privatePage: true })
</script>
<template>
  <div class="page-shell account-page batch-page batch-account-page"><div class="page-heading"><h1>{{ t('batch.accountTitle') }}</h1><p class="account-wallet">{{ t('account.wallet') }} {{ shortenAddress(access.wallet.address.value) }}<CopyButton v-if="access.wallet.address.value" :value="access.wallet.address.value" /><span v-if="access.network.value"><img :src="access.network.value.icon" alt="" width="24" height="24">{{ access.network.value.name }}</span></p></div>
    <WalletGate contract-kind="batch">
      <section class="sync-panel batch-sync-panel">
        <SiteIcon name="database" class="sync-symbol" />
        <div class="sync-progress"><h2>{{ t('account.' + ({ scanning: 'scanning', complete: 'complete', paused: 'paused', waiting: 'waiting', error: 'error' }[store.phase] || 'idle')) }}</h2><UProgress :model-value="progress" :max="100" /><p>{{ t('account.progress', { current: store.index?.cursor ?? '—', target: store.index?.target ?? '—' }) }}</p></div>
        <div class="sync-controls"><div>
          <UButton v-if="store.syncing" icon="i-pact-pause" @click="account.pause">{{ t('account.pause') }}</UButton>
          <UButton v-else icon="i-pact-play" :disabled="!store.index || store.settingRange" @click="account.sync">{{ t(store.phase === 'paused' ? 'account.resume' : 'account.sync') }}</UButton>
          <UButton variant="ghost" color="neutral" icon="i-pact-trash" :disabled="!store.index || store.syncing || store.settingRange" @click="clearOpen = true">{{ t('account.clear') }}</UButton>
        </div><p>{{ t('account.cache') }}</p><small v-if="store.syncing">{{ t('account.partial') }}</small></div>
      </section>
      <section class="sync-range-panel batch-sync-range-panel" :aria-label="t('account.rangeTitle')">
        <div class="sync-range-details"><span>{{ t('account.deploymentBlock') }} <strong>{{ access.deployment.value?.deploymentBlock ?? '—' }}</strong></span><span>{{ t('account.scanFrom') }} <strong>{{ scanFrom ?? '—' }}</strong></span><p>{{ t('account.manualHint') }}</p></div>
        <div class="sync-range-actions"><UButton variant="outline" color="neutral" :disabled="!store.index || store.syncing || store.settingRange" @click="openRange(false)">{{ t('account.customStart') }}</UButton><UButton variant="outline" color="neutral" trailing-icon="i-pact-arrow-right" :disabled="!store.index || store.syncing || store.settingRange" @click="openRange(true)">{{ t('account.skipHistory') }}</UButton></div>
      </section>
      <p v-if="store.volatile" class="notice">{{ t('account.volatile') }}</p><p v-if="store.error" class="form-error">{{ t('errors.' + store.error) }}</p>
      <section v-if="pending.length" class="pending-transactions"><h2>{{ t('tx.pendingResume') }}</h2><div v-for="record in pending" :key="record.hash" class="pending-row"><a :href="access.network.value.explorerUrl + '/tx/' + record.hash" target="_blank" rel="noopener noreferrer">{{ shortenAddress(record.hash) }}</a><span>{{ t('batch.batch') }}</span><UButton :loading="checking === record.hash" @click="checkPending(record)">{{ t('tx.recheck') }}</UButton></div></section>
      <div class="account-tabs" role="tablist" :aria-label="t('nav.account')"><button v-for="key in ['published', 'bought', 'soldOrders']" :key="key" role="tab" :aria-selected="view === key" :class="{ active: view === key }" @click="view = key"><span class="account-tab-label-full">{{ t('batch.' + key) }}</span><span class="account-tab-label-short">{{ t('batch.' + key + 'Short') }}</span><span>{{ counts[key] }}</span></button></div>
      <div class="account-table"><UTable :data="rows" :columns="columns" :ui="{ root: 'order-table' }">
        <template #id-cell="{ row }"><div class="table-id"><NuxtLink :to="link(row.original)">{{ t('batch.' + row.original.entityKind) }} #{{ row.original.id }}</NuxtLink><CopyButton :value="row.original.id" /></div></template>
        <template #status-cell="{ row }"><BatchStatus :record="row.original.snapshot" :entity-kind="row.original.entityKind" /></template>
        <template #quantity-cell="{ row }">{{ row.original.snapshot?.quantity || row.original.quantity || '—' }}</template>
        <template #funds-cell="{ row }">{{ funds(row.original) }}</template>
        <template #updated-cell="{ row }">{{ row.original.snapshot ? new Date(row.original.snapshot.updatedAt).toLocaleTimeString() : '—' }}</template>
        <template #actions-cell="{ row }"><div class="row-actions"><UButton :to="link(row.original)" size="sm" color="neutral" variant="outline" trailing-icon="i-pact-arrow-right">{{ t('common.view') }}</UButton><UButton :loading="store.refreshing[row.original.key]" icon="i-pact-arrows-clockwise" :aria-label="t('order.refresh')" variant="outline" color="neutral" @click="refresh(row.original)" /></div></template>
        <template #empty><EmptyState image="account-ledger" :title="t('account.emptyTitle')" :description="t('account.emptyDescription')" /></template>
      </UTable></div>
      <div class="account-mobile-list"><EmptyState v-if="!rows.length" image="account-ledger" :title="t('account.emptyTitle')" /><article v-for="row in rows" :key="row.key" class="mobile-order-row"><div class="mobile-order-top"><strong>{{ t('batch.' + row.entityKind) }} #{{ row.id }}</strong><CopyButton :value="row.id" /><BatchStatus :record="row.snapshot" :entity-kind="row.entityKind" /></div><p>{{ t('batch.quantity') }}: {{ row.snapshot?.quantity || row.quantity || '—' }}</p><p class="mobile-order-funding">{{ funds(row) }}</p><div class="mobile-order-bottom"><small>{{ row.snapshot ? new Date(row.snapshot.updatedAt).toLocaleTimeString() : '—' }}</small><UButton :to="link(row)" variant="outline" color="neutral" trailing-icon="i-pact-arrow-right">{{ t('common.view') }}</UButton><UButton icon="i-pact-arrows-clockwise" :aria-label="t('order.refresh')" :loading="store.refreshing[row.key]" variant="outline" color="neutral" @click="refresh(row)" /></div></article></div>
      <div class="account-pagination"><span>{{ t('account.count', { count: filtered.length }) }}</span><UPagination v-model:page="page" :items-per-page="10" :total="filtered.length" :ui="{ first: 'hidden', last: 'hidden' }" /></div>
      <div class="account-bottom-note"><img src="/images/pact/account-ledger.png" alt="" width="270" height="180" loading="lazy"><p>{{ t('batch.cacheScope') }}</p></div>
    </WalletGate>
    <UModal v-model:open="clearOpen" :title="t('account.clearTitle')" :description="t('account.clearDescription')" :dismissible="!store.settingRange"><template #footer><UButton variant="outline" color="neutral" @click="clearOpen = false">{{ t('common.back') }}</UButton><UButton color="error" :loading="store.settingRange" @click="clear">{{ t('account.clear') }}</UButton></template></UModal>
    <UModal v-model:open="rangeOpen" :title="t(latest ? 'account.skipTitle' : 'account.rangeTitle')" :description="t(latest ? 'account.skipDescription' : 'account.rangeDescription')" :dismissible="!store.settingRange"><template #body><UFormField v-if="!latest" :label="t('account.startBlock')" :description="t('account.startHelp', { block: access.deployment.value?.deploymentBlock })"><UInput v-model="startBlock" inputmode="numeric" class="w-full" /></UFormField><p class="sync-range-warning">{{ t('account.rangeWarning') }}</p><p v-if="rangeError" class="form-error">{{ rangeError }}</p></template><template #footer><UButton variant="outline" color="neutral" :disabled="store.settingRange" @click="rangeOpen = false">{{ t('common.back') }}</UButton><UButton :loading="store.settingRange" @click="saveRange">{{ t('account.saveRange') }}</UButton></template></UModal>
  </div>
</template>
