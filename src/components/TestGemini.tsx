import { useState, useEffect, useCallback } from 'react'
import { loadLiveCharacterNames } from '../utils/liveCharacterNames'
import ApiKeySyncSettings from './ApiKeySyncSettings'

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

type TestGeminiProps = {
  onApiKeyStatusChange?: (configured: boolean) => void
}

export default function TestGemini({ onApiKeyStatusChange }: TestGeminiProps) {
  const [geminiConfigurations, setGeminiConfigurations] = useState<GeminiConfiguration[]>([])
  const [geminiDraft, setGeminiDraft] = useState<GeminiConfigurationDraft>(emptyGeminiDraft)
  const [openaiApiKey, setOpenaiApiKey] = useState('')
  const [openaiConfigured, setOpenaiConfigured] = useState(false)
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

  const refreshApiConfigurations = useCallback(async () => {
    const [configurations, hasOpenAI, configured] = await Promise.all([
      window.jarvis.listGeminiApiConfigurations(),
      window.jarvis.hasOpenAIApiKey(),
      window.jarvis.isConfigured(),
    ])
    setGeminiConfigurations(configurations)
    setOpenaiConfigured(hasOpenAI)
    onApiKeyStatusChange?.(configured)
  }, [onApiKeyStatusChange])

  const handleApiKeySyncStatusChange = useCallback((configured: boolean) => {
    onApiKeyStatusChange?.(configured)
    void refreshApiConfigurations()
  }, [onApiKeyStatusChange, refreshApiConfigurations])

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
  }, [refreshApiConfigurations])

  const saveGeminiConfiguration = async () => {
    if (!geminiDraft.apiKey.trim()) {
      setError('Gemini API key khali hai')
      return
    }
    try {
      const existing = geminiConfigurations.find((configuration) => configuration.active) ?? geminiConfigurations[0]
      const input = {
        id: existing?.id ?? geminiDraft.id,
        apiKey: geminiDraft.apiKey.trim(),
        label: existing?.label || geminiDraft.label.trim() || 'Gemini',
        accountLabel: '',
        projectLabel: '',
      }
      if (existing?.id || geminiDraft.id) {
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
    width: '100%',
    maxWidth: 760,
    margin: '0 auto',
    padding: '8px 4px',
    color: '#dce5e9',
  }
  const section: React.CSSProperties = {
    marginBottom: 18,
    padding: 18,
    background: '#151b22',
    borderRadius: 10,
    border: '1px solid #293341',
  }
  const input: React.CSSProperties = {
    width: '100%',
    padding: '11px 12px',
    fontSize: 14,
    background: '#0d1218',
    color: '#dce5e9',
    border: '1px solid #334150',
    borderRadius: 7,
    boxSizing: 'border-box',
  }
  const btn: React.CSSProperties = {
    marginTop: 12,
    padding: '10px 16px',
    fontSize: 14,
    background: '#82d4c0',
    color: '#10201d',
    border: 'none',
    borderRadius: 7,
    cursor: 'pointer',
    fontWeight: 700,
  }
  const label: React.CSSProperties = {
    display: 'block',
    marginBottom: 6,
    fontSize: 13,
    color: '#98a6b3',
  }

  return (
    <div style={box}>
      <h1 style={{ margin: '0 0 4px', color: '#dce5e9', fontSize: 28 }}>Settings</h1>
      <p style={{ color: '#8795a5', marginTop: 0, marginBottom: 20 }}>Jarvis configuration</p>

      <div style={section}>
        <h3 style={{ marginTop: 0 }}>Gemini API Key</h3>
        <label style={label} htmlFor="gemini-settings-key">API key</label>
        <input
          id="gemini-settings-key"
          type="password"
          autoComplete="new-password"
          value={geminiDraft.apiKey}
          onChange={(e) => setGeminiDraft({ ...geminiDraft, apiKey: e.target.value })}
          placeholder="Paste Gemini API key"
          style={input}
        />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
          <button onClick={() => void saveGeminiConfiguration()} style={btn}>
            Save
          </button>
          <button
            onClick={() => {
              const active = geminiConfigurations.find((configuration) => configuration.active) ?? geminiConfigurations[0]
              if (active) void testGeminiConfiguration(active.id)
            }}
            disabled={loadingConfigurationId !== null}
            style={{ ...btn, background: '#24313d', color: '#dce5e9' }}
          >
            {loadingConfigurationId ? 'Testing…' : 'Test'}
          </button>
        </div>
      </div>

      <div style={section}>
        <h3 style={{ marginTop: 0 }}>OpenAI API Key</h3>
        <label style={label} htmlFor="openai-settings-key">API key</label>
        <input
          id="openai-settings-key"
          type="password"
          autoComplete="new-password"
          value={openaiApiKey}
          onChange={(e) => setOpenaiApiKey(e.target.value)}
          placeholder="Apni OpenAI API key paste karein"
          style={input}
        />
        <button onClick={saveOpenAIKey} style={btn}>
          Save
        </button>
        <p style={{ color: openaiConfigured ? '#82d4c0' : '#8795a5', marginTop: 8 }}>
          {openaiConfigured ? '✅ OpenAI configured' : '❌ OpenAI not configured'}
        </p>
      </div>

      <ApiKeySyncSettings
        onApiKeyStatusChange={handleApiKeySyncStatusChange}
      />

      <div style={section}>
        <h3 style={{ marginTop: 0 }}>Assistant Info</h3>
        <label style={label}>Boy Assistant Name</label>
        <input
          value={boyCharacterName}
          maxLength={40}
          onChange={(e) => setBoyCharacterName(e.target.value.replace(/[\r\n]/g, '').slice(0, 40))}
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Girl Assistant Name</label>
        <input
          value={girlCharacterName}
          maxLength={40}
          onChange={(e) => setGirlCharacterName(e.target.value.replace(/[\r\n]/g, '').slice(0, 40))}
          style={input}
        />
        <label style={{ ...label, marginTop: 10 }}>Mera Naam</label>
        <input
          value={userName}
          onChange={(e) => setUserName(e.target.value)}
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
          Auto-start is enabled automatically the first time the installed app runs; you can turn it off here.
          While Jarvis is running, including hidden in the system tray, Windows and display sleep are prevented.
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