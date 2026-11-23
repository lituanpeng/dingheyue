<script setup>
import { listingState, purchaseState } from '~/contracts/batch/model.js'
const props = defineProps({ record: Object, entityKind: String })
const { t } = useI18n()
const state = computed(() => !props.record ? null : props.entityKind === 'listing' ? listingState(props.record) : purchaseState(props.record))
const tone = computed(() => state.value === 'batch.selling' ? 'active' : state.value === 'batch.awaitingReceipt' ? 'pending' : 'settled')
</script>
<template><span v-if="state" class="order-status" :class="'status-' + tone">{{ t(state) }}</span><span v-else class="muted">—</span></template>
