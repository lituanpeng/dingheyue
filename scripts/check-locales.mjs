// Locale integrity check: every dictionary must mirror en.json exactly and every
// configured locale must have a canonical, self-consistent code.
//
// Run directly: node scripts/check-locales.mjs
// Or import collectProblems() from tests/locales.test.js
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { locales, defaultLocale } from '../app/config/locales.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = root + 'i18n/locales/'

function flatten(value, prefix = '', out = new Map()) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const key = `${prefix}[${index}]`
      if (item && typeof item === 'object') flatten(item, key, out)
      else out.set(key, item)
    })
    return out
  }
  for (const [key, item] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (item && typeof item === 'object') flatten(item, path, out)
    else out.set(path, item)
  }
  return out
}

const placeholders = text => [...String(text).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',')

export function collectProblems() {
  const problems = []
  const base = flatten(JSON.parse(readFileSync(`${dir}${defaultLocale}.json`, 'utf8')))
  const codes = locales.map(item => item.code)
  const files = readdirSync(dir).filter(name => name.endsWith('.json'))

  if (new Set(codes).size !== codes.length) problems.push('duplicate locale codes in app/config/locales.js')
  if (new Set(locales.map(item => item.file)).size !== locales.length) problems.push('duplicate locale files in app/config/locales.js')

  for (const item of locales) {
    if (item.code !== item.code.trim()) problems.push(`locale code has whitespace: "${item.code}"`)
    if (item.code !== item.language) problems.push(`locale ${item.code} must use the same value for code and language`)
    if (item.file !== `${item.code}.json`) problems.push(`file name must match code: ${item.code} -> ${item.file}`)
    if (!files.includes(item.file)) problems.push(`missing dictionary file: ${item.file}`)
    if (!/^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/.test(item.code)) problems.push(`non-canonical locale code: ${item.code}`)
    if (!item.name) problems.push(`locale ${item.code} needs a display name`)
    if (item.dir && !['ltr', 'rtl'].includes(item.dir)) problems.push(`locale ${item.code} has invalid dir: ${item.dir}`)
  }

  for (const file of files) {
    if (!codes.includes(file.replace(/\.json$/, ''))) problems.push(`dictionary without config entry: ${file}`)
  }

  for (const item of locales) {
    let data
    try {
      data = JSON.parse(readFileSync(`${dir}${item.file}`, 'utf8'))
    } catch (error) {
      problems.push(`${item.file}: invalid JSON (${error.message})`)
      continue
    }
    const flat = flatten(data)
    for (const key of base.keys()) {
      if (!flat.has(key)) problems.push(`${item.code}: missing key ${key}`)
    }
    for (const key of flat.keys()) {
      if (!base.has(key)) problems.push(`${item.code}: unexpected key ${key}`)
    }
    for (const [key, value] of base) {
      const translated = flat.get(key)
      if (typeof translated !== 'string') continue
      if (placeholders(value) !== placeholders(translated)) {
        problems.push(`${item.code}: placeholder mismatch at ${key} (${placeholders(value)} vs ${placeholders(translated)})`)
      }
      if (translated.trim() === '') problems.push(`${item.code}: empty string at ${key}`)
    }
  }

  return problems
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problems = collectProblems()
  if (problems.length) {
    console.error(`Locale check failed with ${problems.length} problem(s):`)
    for (const problem of problems) console.error(' - ' + problem)
    process.exit(1)
  }
  console.log(`Locale check passed: ${locales.length} locales, ${flatten(JSON.parse(readFileSync(`${dir}${defaultLocale}.json`, 'utf8'))).size} keys each.`)
}
