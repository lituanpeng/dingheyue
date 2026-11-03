import test from 'node:test'
import assert from 'node:assert/strict'
import { collectProblems } from '../scripts/check-locales.mjs'
import { locales, defaultLocale } from '../app/config/locales.js'

test('every dictionary matches en.json and every code is canonical', () => {
  const problems = collectProblems()
  assert.deepEqual(problems, [], problems.join('\n'))
})

test('the published language set covers every language sports offers', () => {
  // Sports ships jpn/tha/pt internally; they must map onto published codes.
  const sportsToPactLock = { jpn: 'ja', tha: 'th', pt: 'pt-BR' }
  const sports = ['en', 'ar', 'bn', 'de', 'es', 'fr', 'hi', 'id', 'it', 'jpn', 'ko', 'nl', 'pt', 'ru', 'tha', 'tr', 'vi']
  const codes = locales.map(item => item.code)
  for (const sportsCode of sports) {
    const expected = sportsToPactLock[sportsCode] || sportsCode
    assert.ok(codes.includes(expected), `${sportsCode} needs the ${expected} dictionary`)
  }
  assert.ok(codes.includes(defaultLocale), 'default locale must be published')
})

test('right-to-left locales are marked for the document direction', () => {
  assert.equal(locales.find(item => item.code === 'ar')?.dir, 'rtl')
  for (const item of locales) {
    if (item.code !== 'ar') assert.notEqual(item.dir, 'rtl', `${item.code} should not be rtl`)
  }
})
