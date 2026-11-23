<script setup>
const { t } = useI18n()
const business = useBusinessMode()
const { trigger, content } = useDropdownFocus()
const tx = useTransaction()
const items = computed(() => ['single', 'batch'].map(kind => ({ label: t('batch.' + kind), type: 'checkbox', checked: business.mode.value === kind, disabled: tx.state.value.open, onSelect: () => business.select(kind) })))
</script>
<template>
  <UDropdownMenu :items="items" :modal="false" :content="{ align: 'end', ...content }" :ui="{ content: 'network-options' }">
    <UButton ref="trigger" color="neutral" variant="outline" trailing-icon="i-pact-caret-down" class="business-trigger" :aria-label="t('batch.business')"><SiteIcon :name="business.mode.value === 'batch' ? 'link' : 'handshake'" class="business-mode-icon" :class="{ 'is-batch': business.mode.value === 'batch' }" />{{ t('batch.' + business.mode.value) }}</UButton>
  </UDropdownMenu>
</template>
