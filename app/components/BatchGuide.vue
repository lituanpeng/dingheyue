<script setup>
const { t } = useI18n(), localePath = useLocalePath(), business = useBusinessMode()
const faq = computed(() => [0, 1, 3].map(i => ({ label: t('guide.questions.' + i + '.q'), content: i === 3 ? t('batch.claimsSeparate') : t('guide.questions.' + i + '.a') })))
usePactSeo('guide')
</script>
<template>
  <div class="page-shell guide-page batch-page batch-guide-page"><div class="guide-layout"><div class="guide-main">
    <div class="page-heading"><h1>{{ t('batch.guideTitle') }}</h1><p>{{ t('batch.description') }}</p></div>
    <ol class="guide-timeline"><li v-for="i in 6" :key="i"><span class="guide-number">{{ String(i).padStart(2, '0') }}</span><span class="guide-step-icon"><SiteIcon :name="['file-text', 'users', 'handshake', 'check', 'wallet', 'coins'][i - 1]" /></span><div><h2>{{ t('batch.steps.' + (i - 1) + '.title') }}</h2><p>{{ t('batch.steps.' + (i - 1) + '.description') }}</p></div></li></ol>
    <section class="guide-faq"><h2>{{ t('guide.faq') }}</h2><UAccordion :items="faq" /></section>
  </div><aside class="guide-sidebar"><section class="boundary-panel"><h2><SiteIcon name="warning-circle" />{{ t('guide.boundaryTitle') }}</h2><ul><li v-for="key in ['boundary', 'confirmHint', 'claimsSeparate', 'closeHint']" :key="key"><SiteIcon name="info" />{{ t('batch.' + key) }}</li></ul></section>
    <section class="example-panel"><h2><SiteIcon name="coins" />{{ t('guide.example') }}<small>{{ t('guide.exampleLabel') }}</small></h2><dl><div v-for="(key, i) in ['quantity', 'price', 'buyerDeposit', 'sellerDeposit', 'initialFunding']" :key="key"><dt>{{ t('batch.' + key) }}</dt><dd>{{ [100, 10, 5, 10, 1000][i] }} {{ i ? 'MTK' : t('batch.units') }}</dd></div></dl><dl class="example-payout"><div><dt>{{ t('batch.buy') }} · 2 {{ t('batch.units') }}</dt><dd>30 MTK</dd></div><div><dt>{{ t('batch.buyerRefund') }}</dt><dd>10 MTK</dd></div><div><dt>{{ t('batch.sellerPayout') }}</dt><dd>40 MTK</dd></div></dl></section>
    <img class="guide-mascots" src="/images/pact/hero-promise.png" alt="" width="520" height="390" loading="lazy"><UButton class="guide-create-cta" :to="localePath(business.path('/orders/new'))" trailing-icon="i-pact-arrow-right">{{ t('batch.create') }}</UButton>
  </aside></div></div>
</template>
