// Single source of truth for site languages.
//
// Naming rule (must stay identical to the Sports locale bridge):
//   - lowercase language subtag, e.g. `ja`, `ko`, `th`, `hi`
//   - region/script subtag in Title case only when meaningful, e.g. `pt-BR`, `zh-Hant`
//   - `code` === dictionary file name === `language` (hreflang), so each language has
//     exactly one spelling across URLs, sitemap entries and translation files.
// Add a language here and provide `i18n/locales/<code>.json` with the same keys as `en.json`.
export const locales = [
  { code: 'en', language: 'en', name: 'English', file: 'en.json' },
  { code: 'zh-CN', language: 'zh-CN', name: '简体中文', file: 'zh-CN.json' },
  { code: 'zh-Hant', language: 'zh-Hant', name: '繁體中文', file: 'zh-Hant.json' },
  { code: 'ja', language: 'ja', name: '日本語', file: 'ja.json' },
  { code: 'ko', language: 'ko', name: '한국어', file: 'ko.json' },
  { code: 'vi', language: 'vi', name: 'Tiếng Việt', file: 'vi.json' },
  { code: 'id', language: 'id', name: 'Bahasa Indonesia', file: 'id.json' },
  { code: 'th', language: 'th', name: 'ไทย', file: 'th.json' },
  { code: 'hi', language: 'hi', name: 'हिन्दी', file: 'hi.json' },
  { code: 'bn', language: 'bn', name: 'বাংলা', file: 'bn.json' },
  { code: 'ar', language: 'ar', name: 'العربية', file: 'ar.json', dir: 'rtl' },
  { code: 'es', language: 'es', name: 'Español', file: 'es.json' },
  { code: 'pt-BR', language: 'pt-BR', name: 'Português (Brasil)', file: 'pt-BR.json' },
  { code: 'fr', language: 'fr', name: 'Français', file: 'fr.json' },
  { code: 'de', language: 'de', name: 'Deutsch', file: 'de.json' },
  { code: 'it', language: 'it', name: 'Italiano', file: 'it.json' },
  { code: 'nl', language: 'nl', name: 'Nederlands', file: 'nl.json' },
  { code: 'ru', language: 'ru', name: 'Русский', file: 'ru.json' },
  { code: 'tr', language: 'tr', name: 'Türkçe', file: 'tr.json' },
]
export const defaultLocale = 'en'
