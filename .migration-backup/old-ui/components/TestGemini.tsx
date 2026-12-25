import { useState, useEffect } from 'react'
import { loadLiveCharacterNames } from '../utils/liveCharacterNames'

type GeminiConfiguration = {
  id: string
  label: string
  accountLabel: string
  projectLabel: string
  status: 'not_tested' | 'connected' | 'quota_exceeded' | 'unavailable' | 'timeout' | 'invalid_key' | 'permission_or_billing' | 'error'
  lastTestedAt: number | null
  lastError: string | null
  active: boolean
}

type GeminiConfigurationDraft = {
  id: string
  apiKey: string
  label: string
  accountLabel: string
  projectLabel: string
}

const emptyGeminiDraft: GeminiConfigurationDraft = {
  id: '',
  apiKey: '',
  label: '',
  accountLabel: '',
  projectLabel: '',
}

export default function TestGemini() {
  const [geminiConfigurations, setGeminiConfigurations] = useState<GeminiConfiguration[]>([])
  const [geminiDraft, setGeminiDraft] = useState<GeminiConfigurationDraft>(emptyGeminiDraft)
  const [openaiApiKey, setOpenaiApiKey] = useState('')
  const [openaiConfigured, setOpenaiConfigured] = useState(false)
  const [chatProvider, setChatProvider] = useState<'gemini' | 'openai' | null>(null)
  const [reply, setReply] = useState('')
  const [loadingConfigurationId, setLoadingConfigurationId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [assistantName, setAssistantName] = useState('JARVIS')
  const [userName, setUserName] = useState('')
  const [boyCharacterName, setBoyCharacterName] = useState('Jarvis')
  const [girlCharacterName, setGirlCharacterName] = useState('Jaanu')
  const [proactiveAiEnabled, setProactiveAiEnabled] = useState(false)
  const [proactiveAiSaving, setProactiveAiSaving] = useState(false)
  const [voice, setVoice] = useState('')
  const [voices, setVoices] = useState<string[]>([])
  const [autoStartSettings, setAutoStartSettings] = useState({
    enabled: false,
    supported: false,
    message: 'Checking Windows Task Scheduler…',
  })
  const [autoStartSaving, setAutoStartSaving] = useState(false)

  // ✅ Naya: Command prefix
  const [commandPrefix, setCommandPrefix] = useState('Jarvis')

  const refreshApiConfigurations = async () => {
    const [configurations, provider, hasOpenAI] = await Promise.all([
      window.jarvis.listGeminiApiConfigurations(),
      window.jarvis.getChatProvider(),
      window.jarvis.hasOpenAIApiKey(),
    ])
    setGeminiConfigurations(configurations)
    setChatProvider(provider)
    setOpenaiConfigured(hasOpenAI)
  }

  // ── Load current config on mount ─────────────────────────────────────────
  useEffect(() => {
    void refreshApiConfigurations().catch((loadError: unknown) => {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    })
    window.jarvis.getAssistantName().then(setAssistantName)
    window.jarvis.getUserName().then(setUserName)
    loadLiveCharacterNames()
      .then(({ boy, girl }) => {
        setBoyCharacterName(boy)
        setGirlCharacterName(girl)
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
    window.jarvis.getVoice().then(setVoice)
    window.jarvis.getVoices().then(setVoices)
    window.jarvis.getProactiveAiEnabled()
      .then(setProactiveAiEnabled)
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
    window.jarvis.getAutoStartSettings()
      .then(setAutoStartSettings)
      .catch((loadError: unknown) => {
        setAutoStartSettings({
          enabled: false,
          supported: false,
          message: loadError instanceof Error ? loadError.message : String(loadError),
        })
      })
    // ✅ Load command prefix
    window.jarvis.getCommandPrefix().then((p) => {
      if (p) setCommandPrefix(p)
    })
  }, [])

  const saveGeminiConfiguration = async () => {
    if (!geminiDraft.id && !geminiDraft.apiKey.trim()) {
      setError('Gemini API key khali hai')
      return
    }
    try {
      const input = {
        id: geminiDraft.id,
        apiKey: geminiDraft.apiKey.trim(),
        label: geminiDraft.label,
        accountLabel: geminiDraft.accountLabel,
        projectLabel: geminiDraft.projectLabel,
      }
      if (geminiDraft.id) {
        await window.jarvis.updateGeminiApiConfiguration(input)
      } else {
        await window.jarvis.addGeminiApiConfiguration(input)
      }
      setGeminiDraft(emptyGeminiDraft)
      await refreshApiConfigurations()
      setError('')
      setReply('✅ Gemini API configuration securely saved')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  const saveOpenAIKey = async () => {
    if (!openaiApiKey.trim()) {
      setError('OpenAI API key khali hai')
      return
    }
    try {
      await window.jarvis.saveOpenAIKey(openaiApiKey.trim())
      setOpenaiApiKey('')
      await refreshApiConfigurations()
      setError('')
      setReply('✅ OpenAI API key save ho gayi')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  const toggleAutoStart = async (enabled: boolean) => {
    setAutoStartSaving(true)
    setError('')
    try {
      setAutoStartSettings(await window.jarvis.setAutoStartEnabled(enabled))
    } catch (settingError: unknown) {
      setError(settingError instanceof Error ? settingError.message : String(settingError))
    } finally {
      setAutoStartSaving(false)
    }
  }

  const testGeminiConfiguration = async (id: string) => {
    setLoadingConfigurationId(id)
    setError('')
    setReply('')
    try {
      const res = await window.jarvis.testGeminiApiConfiguration(id)
      await refreshApiConfigurations()
      if (res.ok) {
        setReply(`✅ Configuration test passed: ${res.reply || 'Gemini responded successfully.'}`)
      } else {
        setError(res.error || 'Unknown error')
      }
    } catch (testError: unknown) {
      setError(testError instanceof Error ? testError.message : String(testError))
    } finally {
      setLoadingConfigurationId(null)
    }
  }

  const activateGeminiConfiguration = async (id: string) => {
    try {
      await window.jarvis.activateGeminiApiConfiguration(id)
      await refreshApiConfigurations()
      setReply('✅ Active Gemini configuration changed. New requests will use it.')
      setError('')
    } catch (activationError: unknown) {
      setError(activationError instanceof Error ? activationError.message : String(activationError))
    }
  }

  const removeGeminiConfiguration = async (configuration: GeminiConfiguration) => {
    if (!window.confirm(`Remove "${configuration.label}"? This cannot be undone.`)) return
    try {
      await window.jarvis.removeGeminiApiConfiguration(configuration.id)
      await refreshApiConfigurations()
      setReply(`✅ Removed Gemini configuration "${configuration.label}"`)
      setError('')
    } catch (removeError: unknown) {
      setError(removeError instanceof Error ? removeError.message : String(removeError))
    }
  }

  const editGeminiConfiguration = (configuration: GeminiConfiguration) => {
    setGeminiDraft({
      id: configuration.id,
      apiKey: '',
      label: configuration.label,
      accountLabel: configuration.accountLabel,
      projectLabel: configuration.projectLabel,
    })
    setReply('Leave the key blank to keep the current secret.')
    setError('')
  }

  // ── Save assistant config ────────────────────────────────────────────────
  const saveAssistantInfo = async () => {
    const boy = boyCharacterName.trim().slice(0, 40) || 'Jarvis'
    const girl = girlCharacterName.trim().slice(0, 40) || 'Jaanu'
    try {
      await window.jarvis.saveAssistant(assistantName, userName, boy, girl)
      setBoyCharacterName(boy)
      setGirlCharacterName(girl)
      setReply('✅ Assistant aur character info save ho gayi')
      setError('')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    }
  }

  // ── Save voice ───────────────────────────────────────────────────────────
  const saveVoiceChoice = async (v: string) => {
    setVoice(v)
    await window.jarvis.saveVoice(v)
    setReply(`✅ Voice "${v}" save ho gayi`)
  }

  const updateProactiveAi = async (enabled: boolean) => {
    setProactiveAiSaving(true)
    try {
      const saved = await window.jarvis.saveProactiveAiEnabled(enabled)
      setProactiveAiEnabled(saved)
      setError('')
      setReply(saved
        ? '✅ Proactive AI on hai. Ye sirf event par baat shuru karega.'
        : '✅ Proactive AI off hai.')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setProactiveAiSaving(false)
    }
  }

  // ✅ Save command prefix
  const saveCommandPrefix = async () => {
    const p = commandPrefix.trim()
    if (!p) {
      setError('Command prefix khali nahi ho sakta')
      return
    }
    await window.jarvis.saveCommandPrefix(p)
    setError('')
    setReply(`✅ Command prefix save: "${p}" — ab command "${p}, Chrome kholo" jaisi deni hongi`)
  }

  // ── Styles ───────────────────────────────────────────────────────────────
  const box: React.CSSProperties = {
    padding: 20,
    fontFamily: 'system-ui, sans-serif',
    maxWidth: 700,
    margin: '0 auto',
    color: '#e0e0e0',
  }
  const section: React.CSSProperties = {
    marginBottom: 24,
    padding: 16,
    background: '#1e1e1e',
    borderRadius: 8,
    border: '1px solid #333',
  }
  const input: React.CSSProperties = {
    width: '100%',
    padding: 10,
    fontSize: 14,
    background: '#2a2a2a',
    color: '#fff',
    border: '1px solid #444',
    borderRadius: 4,
    boxSizing: 'border-box',
  }
  const btn: React.CSSProperties = {
    marginTop: 10,
    padding: '10px 20px',
    fontSize: 14,
    background: '#4a90d9',
    color: '#fff',
    border: 'none',
    borderRadius: 4,
    cursor: 'pointer',
  }
  const btnDisabled: React.CSSProperties = {
    ...btn,
    background: '#444',
    cursor: 'not-allowed',
  }
  const label: React.CSSProperties = {
    display: 'block',
    marginBottom: 4,
    fontSize: 13,
    color: '#aaa',
  }

  return (
    <div style={box}>
      <h1 style={{ color: '#4a90d9' }}>Phase 1 — {assistantName}</h1>
      <p style={{ color: '#888' }}>Mark-LV ka Gemini + OpenAI + LLM settings</p>

      {/* ── 1. API Configuration ───────────────────────────────────────── */}
      <div style={section}>
        <h3>1. Gemini API Configurations</h3>
        <p style={{ color: '#aaa', fontSize: 13 }}>
          Keys are encrypted with operating-system secure storage. Secrets are never read back into this page.
        </p>
        {geminiConfigurations.map((configuration) => (
          <div
            key={configuration.id}
            style={{ border: '1px solid #444', borderRadius: 6, padding: 12, marginBottom: 10 }}
          >
            <strong>{configuration.label}</strong>
            {configuration.active && <span style={{ color: '#4caf50' }}> · Active</span>}
            <div style={{ color: '#aaa', fontSize: 13, marginTop: 4 }}>
              {configuration.accountLabel && `Account: ${configuration.accountLabel} `}
              {configuration.projectLabel && `Project: ${configuration.projectLabel} `}
              Status: {configuration.status.replace(/_/g, ' ')}
            </div>
            {configuration.lastTestedAt && (
              <div style={{ color: '#777', fontSize: 12 }}>
                Last tested: {new Date(configuration.lastTestedAt).toLocaleString()}
              </div>
            )}
            {configuration.lastError && (
              <div style={{ color: '#ff8a80', fontSize: 12, marginTop: 4 }}>{configuration.lastError}</div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              <button
                onClick={() => void testGeminiConfiguration(configuration.id)}
                disabled={loadingConfigurationId !== null}
                style={loadingConfigurationId !== null ? btnDisabled : btn}
              >
                {loadingConfigurationId === configuration.id ? 'Testing…' : 'Test'}
              </button>
              {!configuration.active && (
                <button onClick={() => void activateGeminiConfiguration(configuration.id)} style={btn}>
                  Set active
                </button>
              )}
              <button onClick={() => editGeminiConfiguration(configuration)} style={btn}>Edit</button>
              <button onClick={() => void removeGeminiConfiguration(configuration)} style={{ ...btn, background: '#8b3030' }}>
                Remove
              </button>
            </div>
          </div>
        ))}
        <label style={label}>{geminiDraft.id ? 'Configuration label' : 'New configuration label'}</label>
        <input
          value={geminiDraft.label}
          onChange={(e) => setGeminiDraft({ ...geminiDraft, label: e.target.value })}
          placeholder="e.g. Personal AI Studio"
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Account label (optional)</label>
        <input
          value={geminiDraft.accountLabel}
          onChange={(e) => setGeminiDraft({ ...geminiDraft, accountLabel: e.target.value })}
          placeholder="A label you recognize; not verified by Google"
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Google Cloud project label (optional)</label>
        <input
          value={geminiDraft.projectLabel}
          onChange={(e) => setGeminiDraft({ ...geminiDraft, projectLabel: e.target.value })}
          placeholder="A label you recognize; not verified by Google"
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Gemini API key</label>
        <input
          type="password"
          autoComplete="new-password"
          value={geminiDraft.apiKey}
          onChange={(e) => setGeminiDraft({ ...geminiDraft, apiKey: e.target.value })}
          placeholder={geminiDraft.id ? 'Leave blank to keep existing key' : 'Paste Gemini API key'}
          style={input}
        />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => void saveGeminiConfiguration()} style={btn}>
            {geminiDraft.id ? 'Update configuration' : 'Add configuration'}
          </button>
          {geminiDraft.id && (
            <button onClick={() => setGeminiDraft(emptyGeminiDraft)} style={{ ...btn, background: '#444' }}>
              Cancel edit
            </button>
          )}
        </div>
        <p style={{ color: '#888', fontSize: 12 }}>
          Testing makes one small Gemini generation request to verify access and current availability. It does not show
          remaining quota. Jarvis never rotates configurations automatically to bypass limits.
        </p>
      </div>

      <div style={section}>
        <h3>2. OpenAI API Key</h3>
        <input
          type="password"
          autoComplete="new-password"
          value={openaiApiKey}
          onChange={(e) => setOpenaiApiKey(e.target.value)}
          placeholder="Apni OpenAI API key paste karein"
          style={input}
        />
        <button onClick={saveOpenAIKey} style={btn}>
          Save OpenAI Key
        </button>
        <p style={{ color: openaiConfigured ? '#4caf50' : '#f44336', marginTop: 8 }}>
          {openaiConfigured ? '✅ OpenAI configured' : '❌ OpenAI not configured'}
        </p>
        <p style={{ color: '#888', fontSize: 13 }}>
          {chatProvider && ` Active provider: ${chatProvider === 'gemini' ? 'Gemini' : 'OpenAI'}.`}
          {' '}Saving an OpenAI key keeps your Gemini configurations.
        </p>
      </div>

      {/* ── 3. Assistant Info ───────────────────────────────────────────── */}
      <div style={section}>
        <h3>3. Assistant Info</h3>
        <label style={label}>Assistant Name</label>
        <input
          value={assistantName}
          onChange={(e) => setAssistantName(e.target.value)}
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>
          Aapka Naam (User Name)
        </label>
        <input
          value={userName}
          onChange={(e) => setUserName(e.target.value)}
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Boy Character Name</label>
        <input
          value={boyCharacterName}
          maxLength={40}
          onChange={(e) => setBoyCharacterName(e.target.value.replace(/[\r\n]/g, '').slice(0, 40))}
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Girl Character Name</label>
        <input
          value={girlCharacterName}
          maxLength={40}
          onChange={(e) => setGirlCharacterName(e.target.value.replace(/[\r\n]/g, '').slice(0, 40))}
          style={input}
        />
        <button onClick={saveAssistantInfo} style={btn}>
          Save
        </button>
      </div>

      <div style={section}>
        <h3>Proactive AI</h3>
        <label style={{ ...label, display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            type="checkbox"
            checked={proactiveAiEnabled}
            disabled={proactiveAiSaving}
            onChange={(event) => void updateProactiveAi(event.target.checked)}
          />
          Proactive AI (Baat-cheet khud shuru karein)
        </label>
        <p style={{ color: '#888', fontSize: 13, marginBottom: 0 }}>
          When enabled, Jarvis may start a conversation for local events such as 10 minutes of inactivity, high RAM, long screen time, a VS Code Backspace burst, familiar app routines, extreme saved-city weather, or late-night work. The Backspace monitor counts timing only while VS Code is active; it never stores typed text. App tracking stores app names and time, never screen contents. RAM cleanup requires your yes, and it waits 15 minutes between proactive messages except for the planned five-minute late-night follow-up.
        </p>
      </div>

      {/* ✅ 4. Command Prefix ──────────────────────────────────────────── */}
      <div style={section}>
        <h3>4. Custom Command Prefix</h3>
        <p style={{ fontSize: 13, color: '#888', marginTop: 0 }}>
          Ye word command se pehle bolna hoga. Default: <strong>"Jarvis"</strong>
          <br />
          Misaal: <em>"{commandPrefix || 'Jarvis'}, Chrome kholo"</em>
        </p>
        <input
          value={commandPrefix}
          onChange={(e) => setCommandPrefix(e.target.value)}
          placeholder="Jarvis"
          style={input}
        />
        <button onClick={saveCommandPrefix} style={btn}>
          Save Command Prefix
        </button>
        <div style={{
          marginTop: 8,
          padding: 8,
          background: '#1b2a3a',
          borderLeft: '3px solid #4a90d9',
          fontSize: 12,
          color: '#aaa',
        }}>
          <strong>Note:</strong> Wake word "Hey Jarvis" hamesha rahega (model-specific).
          Lekin command prefix aap badal sakte hain — jaise <strong>"Ali"</strong>.
        </div>
      </div>

      {/* ── 5. Voice ────────────────────────────────────────────────────── */}
      <div style={section}>
        <h3>5. Voice</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {voices.map((v) => (
            <button
              key={v}
              onClick={() => saveVoiceChoice(v)}
              style={{
                ...btn,
                marginTop: 0,
                background: v === voice ? '#4caf50' : '#333',
              }}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <div style={section}>
        <h3>6. Windows Startup</h3>
        <label style={{ ...label, display: 'flex', alignItems: 'center', gap: 10 }}>
          <input
            type="checkbox"
            checked={autoStartSettings.enabled}
            disabled={!autoStartSettings.supported || autoStartSaving}
            onChange={(event) => void toggleAutoStart(event.target.checked)}
          />
          <span>Start with Windows (Admin Mode)</span>
        </label>
        <p style={{ color: '#888', fontSize: 12, marginBottom: 0 }}>
          Registers the visible JarvisAutoStart scheduled task for this Windows account only, with highest privileges.
          At sign-in, Jarvis starts hidden in the system tray; use the tray icon to show or quit it.
        </p>
        <p
          role="status"
          style={{
            color: autoStartSettings.supported ? (autoStartSettings.enabled ? '#8fd3a5' : '#aaa') : '#ffcc80',
            fontSize: 12,
            marginBottom: 0,
          }}
        >
          {autoStartSettings.message}
        </p>
      </div>

      {/* ── Result ──────────────────────────────────────────────────────── */}
      {reply && (
        <div
          style={{
            marginTop: 16,
            padding: 12,
            background: '#1b3a1b',
            border: '1px solid #4caf50',
            borderRadius: 4,
          }}
        >
          <strong>Jawab:</strong> {reply}
        </div>
      )}
      {error && (
        <div
          style={{
            marginTop: 16,
            padding: 12,
            background: '#3a1b1b',
            border: '1px solid #f44336',
            borderRadius: 4,
          }}
        >
          <strong>Error:</strong> {error}
        </div>
      )}
    </div>
  )
}