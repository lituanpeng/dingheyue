<script setup>
const { defaultNetwork } = usePactConfig()
const wallet = useWalletSession()
const business = useBusinessMode()
const deployment = computed(() => network.value?.[business.isBatch.value ? 'pactLockBatch' : 'pactLock'])
const network = computed(() => wallet.connected.value ? wallet.network.value || defaultNetwork : defaultNetwork)
const { t } = useI18n()
const localePath = useLocalePath()
</script>
<template>
  <footer class="site-footer"><div class="footer-inner">
    <BrandMark />
    <nav :aria-label="t('nav.guide')">
      <NuxtLink :to="localePath(business.path('/guide'))">{{ t('nav.guide') }}</NuxtLink>
      <a v-if="deployment?.enabled" :href="network.explorerUrl + '/address/' + deployment.address" target="_blank" rel="noopener noreferrer">{{ t('common.explorer') }}</a>
    </nav>
    <SocialLinks />
  </div></footer>
</template>
