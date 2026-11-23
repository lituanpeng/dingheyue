export function usePactSeo(page, { privatePage = false } = {}) {
  const { site } = usePactConfig()
  const { t, locale } = useI18n()
  const route = useRoute()
  const config = useRuntimeConfig()
  const business = useBusinessMode()
  const title = () => business.isBatch.value ? (['guide', 'account'].includes(page) ? t('nav.' + page) + ' · ' : '') + t('batch.' + ({ home: 'batch', query: 'queryTitle', create: 'createTitle', order: route.path.includes('/purchases/') ? 'purchase' : 'listing', account: 'batch', guide: 'batch' }[page] || 'batch')) : t('seo.' + page + '.title')
  const description = () => business.isBatch.value ? t('batch.description') + ' ' + t('batch.claimsSeparate') : t('seo.' + page + '.description')
  const pageUrl = () => new URL(route.path + (business.isBatch.value && !business.isBatchRoute.value ? '?business=batch' : ''), config.public.siteUrl).href
  useSeoMeta({
    title: () => title() + ' | Pact Lock',
    description,
    keywords: () => (business.isBatch.value ? t('batch.batch') + ',' : '') + t('seo.keywords'),
    robots: () => privatePage ? 'noindex, nofollow' : 'index, follow',
    ogTitle: () => title() + ' | Pact Lock',
    ogDescription: description,
    ogImage: () => new URL(site.shareImages[locale.value] || site.shareImages.en, config.public.siteUrl).href,
    ogImageWidth: 1729,
    ogImageHeight: 910,
    ogUrl: pageUrl,
    twitterCard: 'summary_large_image',
  })
}
