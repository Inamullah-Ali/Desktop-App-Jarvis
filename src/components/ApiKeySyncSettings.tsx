import { useCallback, useEffect, useState } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { auth, db } from '../../electron/core/firebase'
import { useAuthStore } from '../store/useauthstore'

type SyncState = {
  hasLocalKeys: boolean
  hasCachedPassphrase: boolean
}

const SYNC_FIELD = 'apiKeySyncV1'

export default function ApiKeySyncSettings({
  onApiKeyStatusChange,
}: {
  onApiKeyStatusChange: (configured: boolean) => void
}): React.JSX.Element {
  const userId = useAuthStore((state) => state.user?.uid ?? '')
  const [syncState, setSyncState] = useState<SyncState>({
    hasLocalKeys: false,
    hasCachedPassphrase: false,
  })
  const [cloudSnapshot, setCloudSnapshot] = useState<unknown>(null)
  const [passphrase, setPassphrase] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [changingPassphrase, setChangingPassphrase] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const syncLocalKeysToCloud = useCallback(async (uid: string): Promise<void> => {
    const currentUser = auth.currentUser
    if (!currentUser || currentUser.uid !== uid) {
      throw new Error('Your Jarvice account session is not ready. Sign in again and retry.')
    }
    const encrypted = await window.jarvis.createApiKeySyncSnapshot()
    await setDoc(doc(db, 'users', uid), { [SYNC_FIELD]: encrypted }, { merge: true })
    setCloudSnapshot(encrypted)
    setNotice(encrypted ? 'Encrypted API keys synced to your account.' : 'Cloud API keys were removed.')
  }, [])

  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!userId) return
    setBusy(true)
    setError('')
    try {
      const currentUser = auth.currentUser
      if (!currentUser || currentUser.uid !== userId) {
        throw new Error('Your Jarvice account session is not ready. Sign in again and retry.')
      }
      const [localState, accountDocument] = await Promise.all([
        window.jarvis.getApiKeySyncState(),
        getDoc(doc(db, 'users', userId)),
      ])
      const remote = accountDocument.exists() ? accountDocument.data()[SYNC_FIELD] ?? null : null
      setSyncState(localState)
      setCloudSnapshot(remote)

      if (remote && localState.hasCachedPassphrase) {
        if (localState.hasLocalKeys) {
          await syncLocalKeysToCloud(userId)
        } else {
          const result = await window.jarvis.restoreCachedApiKeySyncSnapshot(remote)
          onApiKeyStatusChange(result.configured)
          setSyncState(await window.jarvis.getApiKeySyncState())
          setNotice('Encrypted API keys restored from your account.')
        }
      } else if (!remote && localState.hasCachedPassphrase && localState.hasLocalKeys) {
        await syncLocalKeysToCloud(userId)
      }
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : 'Could not check API key sync.')
    } finally {
      setBusy(false)
    }
  }, [onApiKeyStatusChange, syncLocalKeysToCloud, userId])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  useEffect(() => {
    if (!userId) return
    return window.jarvis.onApiKeyConfigurationsChanged(() => {
      void (async () => {
        try {
          const localState = await window.jarvis.getApiKeySyncState()
          setSyncState(localState)
          if (localState.hasCachedPassphrase) await syncLocalKeysToCloud(userId)
        } catch (syncError) {
          setError(syncError instanceof Error ? syncError.message : 'Could not sync API keys.')
        }
      })()
    })
  }, [syncLocalKeysToCloud, userId])

  const submit = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (!cloudSnapshot || changingPassphrase) {
        if (passphrase !== confirmation) throw new Error('The passphrases do not match.')
        const encrypted = await window.jarvis.prepareApiKeySync(passphrase)
        const currentUser = auth.currentUser
        if (!currentUser || currentUser.uid !== userId) {
          throw new Error('Your Jarvice account session is not ready. Sign in again and retry.')
        }
        await setDoc(doc(db, 'users', userId), { [SYNC_FIELD]: encrypted }, { merge: true })
        setCloudSnapshot(encrypted)
        setSyncState(await window.jarvis.getApiKeySyncState())
        setChangingPassphrase(false)
        setNotice(
          cloudSnapshot
            ? 'The API sync passphrase was changed and the encrypted backup updated.'
            : 'API key sync enabled. Your keys are encrypted before upload.',
        )
      } else {
        const result = await window.jarvis.restoreApiKeySyncSnapshot(cloudSnapshot, passphrase)
        onApiKeyStatusChange(result.configured)
        setSyncState(await window.jarvis.getApiKeySyncState())
        setNotice('API keys unlocked and saved securely on this PC.')
      }
      setPassphrase('')
      setConfirmation('')
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : 'Could not sync API keys.')
    } finally {
      setBusy(false)
    }
  }

  const hasCloudKeys = cloudSnapshot !== null
  const canSubmit = hasCloudKeys || syncState.hasLocalKeys
  const showPassphraseForm =
    !hasCloudKeys || !syncState.hasCachedPassphrase || changingPassphrase

  return (
    <section style={{ border: '1px solid #33404b', borderRadius: 10, padding: 14, marginTop: 16 }}>
      <h3 style={{ margin: '0 0 6px', color: '#dce5e9' }}>Sync API keys across PCs</h3>
      <p style={{ color: '#9aa8b5', fontSize: 13, margin: '0 0 12px' }}>
        Keys are encrypted on this PC before syncing. Create a passphrase here, then enter it once
        on each new PC. Jarvice remembers it securely on that PC. Keep the passphrase safe; it
        cannot be recovered from the cloud.
      </p>
      {hasCloudKeys && !syncState.hasCachedPassphrase && (
        <p style={{ color: '#e6c878', fontSize: 13 }}>
          An encrypted key backup is available for this account. Enter its sync passphrase to restore it.
        </p>
      )}
      {!hasCloudKeys && !syncState.hasLocalKeys && (
        <p style={{ color: '#9aa8b5', fontSize: 13 }}>
          Save an API key on this PC before enabling cross-device sync.
        </p>
      )}
      {hasCloudKeys && syncState.hasCachedPassphrase && !changingPassphrase && (
        <>
          <p style={{ color: '#82d4c0', fontSize: 13 }}>
            Encrypted sync is enabled on this PC. Key changes sync automatically.
          </p>
          <button
            onClick={() => setChangingPassphrase(true)}
            style={{
              background: '#24313d',
              border: '1px solid #3a4652',
              borderRadius: 7,
              color: '#dce5e9',
              cursor: 'pointer',
              padding: '8px 11px',
            }}
            type="button"
          >
            Change sync passphrase
          </button>
        </>
      )}
      {showPassphraseForm && (
        <>
          <label
            htmlFor="api-key-sync-passphrase"
            style={{ display: 'block', color: '#cbd5df', fontSize: 13, marginBottom: 6 }}
          >
            API sync passphrase
          </label>
          <input
            autoComplete="new-password"
            id="api-key-sync-passphrase"
            onChange={(event) => setPassphrase(event.target.value)}
            placeholder={hasCloudKeys && !changingPassphrase ? 'Enter your existing passphrase' : 'At least 12 characters'}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: '#111820',
              border: '1px solid #3a4652',
              borderRadius: 7,
              color: '#e8eef3',
              padding: '10px 12px',
              marginBottom: 8,
            }}
            type="password"
            value={passphrase}
          />
        </>
      )}
      {showPassphraseForm && (!hasCloudKeys || changingPassphrase) && (
        <input
          autoComplete="new-password"
          aria-label="Confirm API sync passphrase"
          onChange={(event) => setConfirmation(event.target.value)}
          placeholder="Confirm sync passphrase"
          style={{
            width: '100%',
            boxSizing: 'border-box',
            background: '#111820',
            border: '1px solid #3a4652',
            borderRadius: 7,
            color: '#e8eef3',
            padding: '10px 12px',
            marginBottom: 8,
          }}
          type="password"
          value={confirmation}
        />
      )}
      {showPassphraseForm && (
        <button
          disabled={
            busy
            || !canSubmit
            || passphrase.length < 12
            || ((!hasCloudKeys || changingPassphrase) && !confirmation)
          }
          onClick={() => void submit()}
          style={{
            background: '#286b63',
            border: 0,
            borderRadius: 7,
            color: '#fff',
            cursor: busy || !canSubmit ? 'not-allowed' : 'pointer',
            opacity: busy || !canSubmit ? 0.6 : 1,
            padding: '9px 13px',
          }}
          type="button"
        >
          {busy
            ? 'Please wait…'
            : changingPassphrase
              ? 'Update sync passphrase'
              : hasCloudKeys
                ? 'Unlock and restore keys'
                : 'Enable encrypted sync'}
        </button>
      )}
      {error && <p role="alert" style={{ color: '#ff8989', fontSize: 13 }}>{error}</p>}
      {notice && <p role="status" style={{ color: '#82d4c0', fontSize: 13 }}>{notice}</p>}
    </section>
  )
}
