<script setup>
import { isOrderId, shortenOrderId } from '~/utils/format.js'
import { positiveInteger, batchPath, listingState, purchaseState } from '~/contracts/batch/model.js'
import { parseOrderLink } from '~/contracts/links.js'
import { orderSnapshotKey, writeRecord } from '~/contracts/storage.js'
const { t } = useI18n()
const localePath = useLocalePath()
const business = useBusinessMode()
const route = useRoute()
const entity = ref(route.query.entity === 'listing' ? 'listing' : 'purchase')
const selectedChain = ref(null)
const access = useDapp(undefined, { publicRead: true, preferredChain: selectedChain, contractKind: business.mode })
const recent = useRecentOrders(access)
const { notify, message } = useAppFeedback()
const input = ref(''), loading = ref(false), error = ref('')
const errorId = useId()
let searchRun = 0
watch(access.key, () => { searchRun++; loading.value = false; error.value = '' })
onScopeDispose(() => { searchRun++ })
usePactSeo('query')
watch(business.mode, () => { input.value = '' })
const recordLink = record => localePath(record.entityKind ? batchPath(record.chainId, record.entityKind, record.id) : '/orders/' + record.chainId + '/' + record.id)
async function search() {
  if (loading.value || !access.ready.value) return
  error.value = ''
  const link = parseOrderLink(input.value.trim())
  if (link) { await navigateTo(localePath(link)); return }
  if (business.isBatch.value) {
    try { positiveInteger(input.value.trim()) } catch { error.value = t('batch.numericId'); return }
  } else if (!isOrderId(input.value.trim())) { error.value = t('query.invalid'); return }
  loading.value = true
  const run = ++searchRun
  const key = access.key.value
  try {
    access.guard()
    const client = access.client()
    const order = business.isBatch.value ? await client.getRecord(entity.value, input.value.trim(), { force: true }) : await client.getOrder(input.value.trim(), { force: true })
    if (key !== access.key.value || run !== searchRun) return
    await writeRecord(orderSnapshotKey(access.network.value, order.id, business.isBatch.value ? 'batch' : 'single', business.isBatch.value ? order.entityKind : ''), order)
    if (key !== access.key.value || run !== searchRun) return
    await recent.remember(order)
    if (key !== access.key.value || run !== searchRun) return
    await navigateTo(recordLink(order))
  } catch (cause) { if (key === access.key.value && run === searchRun) error.value = message(cause) }
  finally { if (run === searchRun) loading.value = false }
}
async function paste() {
  try { input.value = await navigator.clipboard.readText() } catch (cause) { notify(cause) }
}
</script>
<template>
  <div class="page-shell query-page" :class="{ 'batch-query-page': business.isBatch.value }">
    <div class="page-heading centered"><h1>{{ t(business.isBatch.value ? 'batch.queryTitle' : 'query.title') }}</h1><p>{{ t(business.isBatch.value ? 'batch.numericId' : 'query.description') }}</p></div>
    <div>
      <div v-if="business.isBatch.value" class="batch-entity-tabs" role="tablist" :aria-label="t('batch.recordType')"><UButton v-for="kind in ['purchase', 'listing']" :key="kind" :variant="entity === kind ? 'solid' : 'outline'" :aria-selected="entity === kind" role="tab" @click="entity = kind">{{ t('batch.' + kind) }}</UButton></div>
      <form class="query-form" @submit.prevent="search">
        <UFormField :label="t('common.network')"><NetworkMenu :model-value="access.chainId.value" @update:model-value="selectedChain = $event" /></UFormField>
        <UFormField :label="t('common.id')" class="query-input-field">
          <UInput v-model="input" :placeholder="business.isBatch.value ? t('batch.numericId') : t('query.placeholder')" :color="error ? 'error' : undefined" :highlight="!!error" :aria-invalid="!!error" :aria-describedby="error ? errorId : undefined" size="xl" class="w-full" spellcheck="false" autocomplete="off" :ui="{ trailing: 'pe-2' }">
            <template #trailing><UButton color="neutral" variant="ghost" icon="i-pact-clipboard-text" :aria-label="t('query.paste')" @click="paste" /></template>
          </UInput>
        </UFormField>
        <UButton type="submit" icon="i-pact-magnifying-glass" size="xl" :loading="loading" :disabled="!access.ready.value">{{ t('common.search') }}</UButton>
        <p v-if="error" :id="errorId" class="query-error form-error" role="alert">{{ error }}</p>
        <p class="query-help">{{ t('query.help') }}</p>
      </form>
      <section class="recent-section">
        <div class="section-heading"><h2>{{ t('query.recent') }}</h2><UButton color="primary" variant="ghost" icon="i-pact-trash" :disabled="!recent.records.value.length" @click="recent.clear">{{ t('common.clear') }}</UButton></div>
        <div v-if="recent.records.value.length" class="recent-list">
          <NuxtLink v-for="record in recent.records.value" :key="(record.entityKind || '') + record.id" :to="recordLink(record)" class="recent-row"><span>{{ record.entityKind ? t('batch.' + record.entityKind) + ' #' + record.id : shortenOrderId(record.id) }}</span><span v-if="record.entityKind" class="subtle-pill">{{ t(record.entityKind === 'listing' ? listingState(record) : purchaseState(record)) }}</span><OrderStatus v-else :state="record.state" /><SiteIcon name="arrow-right" /></NuxtLink>
        </div>
        <EmptyState v-else :title="t('query.emptyTitle')" :description="t('query.emptyDescription')" />
      </section>
      <NuxtLink class="query-new-link" :to="localePath(business.path('/orders/new'))">{{ t(business.isBatch.value ? 'batch.create' : 'query.new') }}<SiteIcon name="arrow-right" /></NuxtLink>
    </div>
  </div>
</template>
