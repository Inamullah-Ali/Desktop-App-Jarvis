import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decryptApiKeySyncSnapshot,
  encryptApiKeySyncSnapshot,
  type ApiKeySyncSnapshot,
} from './apiKeySync.ts'

const snapshot: ApiKeySyncSnapshot = {
  version: 1,
  geminiConfigurations: [{
    id: 'gemini-main',
    label: 'Personal Gemini',
    accountLabel: '',
    projectLabel: '',
    apiKey: 'AIzaSyDUMMY_TEST_KEY_1234567890',
  }],
  activeGeminiConfigurationId: 'gemini-main',
  openaiApiKey: null,
  chatProvider: 'gemini',
}

test('encrypts API sync data so only the passphrase can restore it', async () => {
  const encrypted = await encryptApiKeySyncSnapshot(snapshot, 'a strong sync passphrase')

  assert.equal(JSON.stringify(encrypted).includes(snapshot.geminiConfigurations[0].apiKey), false)
  assert.deepEqual(
    await decryptApiKeySyncSnapshot(encrypted, 'a strong sync passphrase'),
    snapshot,
  )
})

test('rejects an incorrect passphrase and malformed cloud payloads', async () => {
  const encrypted = await encryptApiKeySyncSnapshot(snapshot, 'a strong sync passphrase')

  await assert.rejects(
    () => decryptApiKeySyncSnapshot(encrypted, 'a different sync passphrase'),
    /passphrase is incorrect/,
  )
  await assert.rejects(
    () => decryptApiKeySyncSnapshot({ version: 1 }, 'a strong sync passphrase'),
    /encrypted API key sync data is invalid/,
  )
})

test('rejects short sync passphrases and snapshots without provider keys', async () => {
  await assert.rejects(
    () => encryptApiKeySyncSnapshot(snapshot, 'short'),
    /at least 12 characters/,
  )
  await assert.rejects(
    () => encryptApiKeySyncSnapshot({
      ...snapshot,
      geminiConfigurations: [],
      activeGeminiConfigurationId: null,
      openaiApiKey: null,
    }, 'a strong sync passphrase'),
    /sync data is invalid/,
  )
})
