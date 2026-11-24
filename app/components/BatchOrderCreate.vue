<script setup>
import { ZeroAddress } from 'ethers'
import { parseAmount, formatAmount } from '~/utils/format.js'
import { listingAmounts } from '~/contracts/batch/validation.js'
import { batchPath } from '~/contracts/batch/model.js'
const { t } = useI18n()
const localePath = useLocalePath()
const route = useRoute()
const access = useDapp(undefined, { publicRead: true, contractKind: 'batch' })
const { defaultNetwork } = usePactConfig()
const tx = useTransaction(), feedback = useAppFeedback()
const form = reactive({ quantity: '', payment: '', payerDeposit: '', payeeDeposit: '', agreed: false })
const token = ref(null), balance = ref(null), error = ref('')
const network = computed(() => access.network.value || defaultNetwork)
watch(() => network.value.chainId, () => { const n = network.value; token.value = { address: ZeroAddress, symbol: n.nativeSymbol, decimals: n.nativeDecimals, native: true, icon: n.icon } }, { immediate: true })
const values = computed(() => {
  try {
    const payment = parseAmount(form.payment, token.value.decimals), payer = parseAmount(form.payerDeposit, token.value.decimals, { positive: true }), payee = parseAmount(form.payeeDeposit, token.value.decimals, { positive: true })
    const funding = listingAmounts(form.quantity, payment, payer, payee)
    return { payment, payer, payee, funding }
  } catch { return null }
})
let balanceRun = 0
watch([access.key, access.writeReady, () => token.value?.address], async () => {
  const run = ++balanceRun; balance.value = null
  if (!import.meta.client || !access.writeReady.value || !token.value) return
  try { const value = await access.client().getBalance(token.value.address, access.wallet.address.value); if (run === balanceRun) balance.value = value } catch {}
}, { immediate: true })
async function submit() {
  if (!access.writeReady.value || tx.busy.value) return
  error.value = ''
  if (!values.value || !form.agreed) { error.value = t('create.required'); return }
  const chain = access.chainId.value, address = access.deployment.value.address, source = route.fullPath
  try {
    await tx.prepare(access, { method: 'createListing', entityKind: 'listing', args: [token.value.address, form.quantity, values.value.payment, values.value.payer, values.value.payee], onSuccess: async ({ id }) => { if (route.fullPath === source) await navigateTo(localePath(batchPath(chain, 'listing', id))) } })
  } catch (cause) { feedback.notify(cause) }
}
usePactSeo('create')
</script>
<template>
  <div class="page-shell create-page batch-page batch-create-page"><div class="create-layout">
    <div class="create-main"><div class="page-heading"><h1>{{ t('batch.createTitle') }}</h1><p>{{ t('batch.createDescription') }}</p></div>
      <form id="batch-create-form" class="order-create-form" @submit.prevent="submit">
        <section class="form-section"><div class="form-section-title"><span>1</span><h2>{{ t('create.asset') }}</h2></div><div class="form-section-body"><AssetPicker v-model="token" :access="access" /><p class="field-hint">{{ t('create.assetHelp') }}</p><p v-if="!token?.native" class="token-warning">{{ t('create.untrusted') }}</p><p v-if="balance !== null" class="field-hint">{{ t('common.balance') }}: {{ formatAmount(balance, token.decimals) }} {{ token.symbol }}</p></div></section>
        <section class="form-section"><div class="form-section-title"><span>2</span><h2>{{ t('create.amounts') }}</h2></div><div class="form-section-body"><div class="batch-amount-fields amount-inputs">
          <UFormField :label="t('batch.quantity')"><UInput v-model="form.quantity" inputmode="numeric" class="w-full" placeholder="100"><template #trailing><span class="input-symbol">{{ t('batch.units') }}</span></template></UInput></UFormField>
          <UFormField v-for="key in ['payment', 'payerDeposit', 'payeeDeposit']" :key="key" :label="t('batch.' + ({ payment: 'price', payerDeposit: 'buyerDeposit', payeeDeposit: 'sellerDeposit' }[key]))"><UInput v-model="form[key]" inputmode="decimal" class="w-full" :placeholder="key === 'payment' ? '0.002' : '0.001'"><template #trailing><span class="input-symbol">{{ token?.symbol }}</span></template></UInput></UFormField>
        </div><p class="field-hint">{{ t('create.amountHint') }}</p></div></section>
        <section class="form-section agreement-section"><div class="form-section-title"><span>3</span><h2>{{ t('create.acknowledgement') }}</h2></div><div class="form-section-body"><UCheckbox v-model="form.agreed" :label="t('batch.boundary')" :ui="{ root: 'items-center' }" /></div></section>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      </form>
    </div>
    <aside class="funding-preview batch-funding-preview"><h2>{{ t('create.preview') }}</h2><dl>
      <div><dt>{{ t('batch.quantity') }}</dt><dd>{{ form.quantity || '—' }} {{ t('batch.units') }}</dd></div>
      <div><dt>{{ t('batch.initialFunding') }}</dt><dd class="funding-main">{{ formatAmount(values?.funding, token?.decimals) }} {{ token?.symbol }}</dd></div>
      <div><dt>{{ t('batch.buyFunding') }}</dt><dd>{{ formatAmount(values ? values.payment + values.payer : null, token?.decimals) }} {{ token?.symbol }}</dd></div>
      <div><dt>{{ t('batch.sellerPayout') }} <small>{{ t('batch.perUnit') }}</small></dt><dd>{{ formatAmount(values ? values.payment + values.payee : null, token?.decimals) }} {{ token?.symbol }}</dd></div>
    </dl><div class="batch-preview-note"><SiteIcon name="info" /><p>{{ t('batch.claimsSeparate') }}</p></div><img class="funding-helper" src="/images/pact/confirmation-helper.png" alt="" width="190" height="190" loading="lazy"><UButton class="create-submit" size="xl" trailing-icon="i-pact-arrow-right" :disabled="!access.writeReady.value" :loading="tx.busy.value" @click="submit">{{ t('batch.create') }}</UButton><p class="preflight-caption">{{ t('create.preflight') }}</p><p class="gas-caption"><SiteIcon name="info" />{{ t('common.gas') }}</p></aside>
  </div></div>
</template>
