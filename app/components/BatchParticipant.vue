<script setup>
import { shortenAddress, sameAddress } from '~/utils/format.js'
defineProps({ address: String, role: String, wallet: String })
const { t } = useI18n()
</script>
<template>
  <div class="batch-participant-row"><span class="participant-avatar"><img :src="'/images/pact/' + (role === 'payer' ? 'empty-search' : 'confirmation-helper') + '.png'" alt="" width="100" height="100" loading="lazy"></span><div class="batch-participant-identity"><strong :class="{ accent: sameAddress(address, wallet) }">{{ t('common.' + role) }}<template v-if="sameAddress(address, wallet)"> · {{ t('common.me') }}</template></strong><span class="participant-address"><span :title="address">{{ shortenAddress(address) }}</span><CopyButton :value="address" /></span></div></div>
</template>
