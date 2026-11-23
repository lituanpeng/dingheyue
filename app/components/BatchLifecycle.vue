<script setup>
const props = defineProps({ record: Object, entityKind: String })
const { t } = useI18n()
const labels = computed(() => props.entityKind === 'listing' ? ['batch.create', props.record?.closed ? 'batch.closed' : 'batch.buy', 'batch.confirmReceipt', 'order.lifecycle.5'] : ['batch.buy', 'batch.awaitingReceipt', 'order.lifecycle.4', 'batch.claim'])
const current = computed(() => !props.record ? -1 : props.entityKind === 'listing' ? 1 : props.record.payerClaimed ? 4 : props.record.settled ? 3 : 1)
const shorts = computed(() => props.entityKind === 'listing' ? ['order.lifecycleShort.0', 'order.lifecycleShort.1', 'order.lifecycleShort.3', 'order.lifecycleShort.5'] : ['order.lifecycleShort.1', 'order.lifecycleShort.3', 'order.lifecycleShort.4', 'order.lifecycleShort.5'])
</script>
<template>
  <div class="lifecycle batch-lifecycle" role="list" :aria-label="t('order.progress')">
    <div v-for="(label, i) in labels" :key="label" role="listitem" :aria-label="t(label)" :aria-current="i === current ? 'step' : undefined" :class="{ complete: i < current, current: i === current }">
      <span class="lifecycle-dot" aria-hidden="true"><SiteIcon v-if="i < current" name="check" /></span><span class="lifecycle-label-full">{{ t(label) }}</span><span class="lifecycle-label-short" aria-hidden="true">{{ t(shorts[i]) }}</span>
    </div>
  </div>
</template>
