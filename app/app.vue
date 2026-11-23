<script setup>
import {
  en, es, pt_br, ja, ko, vi, id, zh_cn, zh_tw as zhHant,
  ar, bn, de, fr, hi, it, nl, ru, th, tr,
} from '@nuxt/ui/locale'

const { locale, locales } = useI18n()
const route = useRoute()
const business = useBusinessMode()
// Keys must match app/config/locales.js exactly; a missing key falls back to English.
const uiLocales = {
  en,
  'zh-CN': zh_cn,
  'zh-Hant': { ...zhHant, code: 'zh-Hant' },
  ja,
  ko,
  vi,
  id,
  th,
  hi,
  bn,
  ar,
  es,
  'pt-BR': pt_br,
  fr,
  de,
  it,
  nl,
  ru,
  tr,
}
const uiLocale = computed(() => uiLocales[locale.value] || en)
const localeHead = useLocaleHead({ seo: true })
// @nuxtjs/i18n also emits a base-language alias for every code that carries a
// region or script subtag (`zh-CN` -> `zh`, `pt-BR` -> `pt`) pointing at the same
// URL. That is exactly the short/long mismatch we want to avoid, so keep only the
// canonical codes from app/config/locales.js (plus `x-default`).
const canonicalHreflang = new Set([...locales.value.map(item => item.code), 'x-default'])
const localeLinks = computed(() => (localeHead.value.link || []).filter(link => !link.hreflang || canonicalHreflang.has(link.hreflang)))
const colorMode = useColorMode()
colorMode.preference = 'dark'
const mobileNotifications = ref(false)
let stopNotificationViewport = () => {}
onMounted(() => {
  const viewport = window.matchMedia('(max-width: 760px)')
  const update = () => { mobileNotifications.value = viewport.matches }
  update()
  viewport.addEventListener('change', update)
  stopNotificationViewport = () => viewport.removeEventListener('change', update)
})
onBeforeUnmount(() => stopNotificationViewport())
useHead(() => ({
  htmlAttrs: { ...localeHead.value.htmlAttrs },
  link: localeLinks.value.map(link => ({ ...link, href: link.href && business.isBatch.value && !business.isBatchRoute.value ? link.href.split('?')[0] + '?business=batch' : link.href })),
  meta: localeHead.value.meta,
}))
useSeoMeta({ ogSiteName: 'Pact Lock', ogType: 'website', themeColor: '#0c1110' })
</script>
<template><UApp :locale="uiLocale" :toaster="{ position: mobileNotifications ? 'top-center' : 'bottom-right' }"><NuxtLayout><NuxtPage /></NuxtLayout></UApp></template>
