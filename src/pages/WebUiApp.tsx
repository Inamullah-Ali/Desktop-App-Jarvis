/* eslint-disable @typescript-eslint/no-explicit-any */
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import type {
  WebAgentBrowser,
  WebAgentBrowserAvailability,
  WebAgentInputValue,
  WebAgentInteraction,
  WebAgentPromptAnswer,
  WebAgentStatus,
  WebAgentTaskStatus
} from '../types/webAgent'
import type { GmailConnectionStatus } from '../types/gmail'
import type { EmailMonitorNotification, EmailMonitorState } from '../types/emailMonitor'
import type { InternetStatus } from '../types/internet'
import type {
  WhatsAppConnectionState,
  WhatsAppMonitorState,
  WhatsAppNotification,
  WhatsAppNotificationAction
} from '../types/whatsapp'
import MemoryPanel from '../components/MemoryPanel'
import InteractiveTerminal from '../components/InteractiveTerminal'
import TestGemini from '../components/TestGemini'
import { useAuthStore } from '../store/useauthstore'

type Message = {
  id: string
  role: 'user' | 'assistant'
  text: string
  taskId?: string
  isStep?: boolean
  interaction?: WebAgentInteraction
  streaming?: boolean
  interim?: boolean
  working?: boolean
  earlyAction?: boolean
}

type WorkspacePage =
  | 'assistant'
  | 'inbox'
  | 'desktop'
  | 'memory'
  | 'terminal'
  | 'tarsier'
  | 'system'
  | 'screen'
  | 'camera'
type TaskStatus = WebAgentTaskStatus

function taskStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'working':
      return 'Working...'
    case 'waiting_for_input':
      return 'Waiting for user input'
    case 'completed':
      return 'Completed'
    case 'stopped':
      return 'Cancelled'
    default:
      return ''
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

function webAgentStatusText(status: WebAgentStatus, browser: WebAgentBrowser): string {
  switch (status) {
    case 'connecting':
      return browser === 'edge'
        ? 'Waiting for Edge to load the extension…'
        : 'Finish the temporary Chrome setup to connect.'
    case 'reconnecting':
      return 'Reconnecting…'
    case 'connected':
      return 'Jarvis Web Agent is ready.'
    case 'working':
      return `Working in ${browser === 'edge' ? 'Edge' : 'Chrome'}…`
    default:
      return 'Not connected · send a command to reconnect'
  }
}

function ScreenSharePage(): React.JSX.Element {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [status, setStatus] = useState('Screen sharing is off')
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])

  useEffect(() => {
    const handleMobileShare = (event: Event): void => {
      const customEvent = event as CustomEvent<{
        status: { state: string; message: string }
        stream: MediaStream | null
      }>
      setStatus(customEvent.detail.status.message)
      if (customEvent.detail.stream) setStream(customEvent.detail.stream)
    }
    window.addEventListener('jarvice-mobile-screen-share', handleMobileShare)
    return () => window.removeEventListener('jarvice-mobile-screen-share', handleMobileShare)
  }, [])

  const start = async (): Promise<void> => {
    try {
      const sourceId = await window.jarvis.getScreenSource(true)
      if (!sourceId) throw new Error('No desktop screen source was selected.')
      const constraints = {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 1920,
          maxHeight: 1080,
          maxFrameRate: 30
        }
      } as MediaTrackConstraints
      const captured = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false })
      setStream(captured)
      setStatus('Screen sharing is on')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not start screen sharing.')
    }
  }

  const stop = (): void => {
    stream?.getTracks().forEach((track) => track.stop())
    setStream(null)
    setStatus('Screen sharing is off')
  }

  return (
    <div className="jarvice-feature-page">
      <h2>Screen Share</h2>
      <p role="status">{status}</p>
      <video ref={videoRef} autoPlay muted playsInline className="jarvice-feature-video" />
      <div className="suggestions">
        <button type="button" onClick={() => void start()}><span>◉</span> Start screen share</button>
        <button type="button" onClick={stop}><span>■</span> Stop</button>
      </div>
    </div>
  )
}

function CameraPage(): React.JSX.Element {
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [status, setStatus] = useState('Camera is off')
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream
  }, [stream])

  useEffect(() => () => stream?.getTracks().forEach((track) => track.stop()), [stream])

  const start = async (): Promise<void> => {
    try {
      const captured = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      setStream(captured)
      setStatus('Camera is on')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not start camera.')
    }
  }

  const stop = (): void => {
    stream?.getTracks().forEach((track) => track.stop())
    setStream(null)
    setStatus('Camera is off')
  }

  return (
    <div className="jarvice-feature-page">
      <h2>Camera Vision</h2>
      <p role="status">{status}</p>
      <video ref={videoRef} autoPlay muted playsInline className="jarvice-feature-video" />
      <div className="suggestions">
        <button type="button" onClick={() => void start()}><span>◉</span> Start camera</button>
        <button type="button" onClick={stop}><span>■</span> Stop</button>
      </div>
    </div>
  )
}

function App(): React.JSX.Element {
  const logout = useAuthStore((state) => state.logout)
  const [messages, setMessages] = useState<Message[]>([])
  const [chatMode, setChatMode] = useState<'text' | 'voice'>('text')
  const [activeCharacter, setActiveCharacter] = useState<'boy' | 'girl'>('boy')
  const [characterNames, setCharacterNames] = useState({ boy: 'Jarvis', girl: 'Jarvis Girl' })
  const [automationMenu, setAutomationMenu] = useState<'web-agent' | 'gmail' | 'whatsapp' | null>(null)
  const [automationDialog, setAutomationDialog] = useState<'web-agent' | 'gmail' | 'whatsapp' | null>(null)
  const [settingsSection, setSettingsSection] = useState<'general' | 'gmail' | 'whatsapp' | 'web-agent'>('general')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [taskStatus, setTaskStatus] = useState<TaskStatus>('idle')
  const [expandedTaskGroups, setExpandedTaskGroups] = useState<Record<string, boolean>>({})
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [activePage, setActivePage] = useState<WorkspacePage>('assistant')
  const [creditOptimizationEnabled, setCreditOptimizationEnabledState] = useState(false)
  const [creditOptimizationBusy, setCreditOptimizationBusy] = useState(false)
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsNotice, setSettingsNotice] = useState('')
  const [settingsError, setSettingsError] = useState('')
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionStatus | null>(null)
  const [gmailBusy, setGmailBusy] = useState(false)
  const [internetStatus, setInternetStatus] = useState<InternetStatus | null>(null)
  const [emailMonitorState, setEmailMonitorState] = useState<EmailMonitorState | null>(null)
  const [whatsappStatus, setWhatsAppStatus] = useState<WhatsAppConnectionState | null>(null)
  const [whatsappMonitorState, setWhatsAppMonitorState] = useState<WhatsAppMonitorState | null>(
    null
  )
  const [whatsappBusy, setWhatsAppBusy] = useState(false)
  const [whatsappSendPromptBusy, setWhatsAppSendPromptBusy] = useState<string | null>(null)
  const [whatsappMonitorBusy, setWhatsAppMonitorBusy] = useState(false)
  const [whatsappActionBusy, setWhatsAppActionBusy] = useState<string | null>(null)
  const [whatsappActionErrors, setWhatsAppActionErrors] = useState<Record<string, string>>({})
  const [whatsappDraftEdits, setWhatsAppDraftEdits] = useState<Record<string, string>>({})
  const [emailMonitorBusy, setEmailMonitorBusy] = useState(false)
  const [emailActionBusy, setEmailActionBusy] = useState<string | null>(null)
  const [emailActionErrors, setEmailActionErrors] = useState<Record<string, string>>({})
  const [emailDraftEdits, setEmailDraftEdits] = useState<Record<string, string>>({})
  const [webAgentStatus, setWebAgentStatus] = useState<WebAgentStatus>('disconnected')
  const [preferredBrowser, setPreferredBrowser] = useState<WebAgentBrowser>('edge')
  const [availableBrowsers, setAvailableBrowsers] = useState<WebAgentBrowserAvailability>({
    edge: false,
    chrome: false
  })
  const [webAgentBusy, setWebAgentBusy] = useState(false)
  const [webAgentNotice, setWebAgentNotice] = useState('')
  const [webAgentError, setWebAgentError] = useState('')
  const [voiceActive, setVoiceActive] = useState(false)
  const [voiceStatus, setVoiceStatus] = useState('Voice is off')
  const [voiceError, setVoiceError] = useState('')
  const [voiceReplyInTextChat, setVoiceReplyInTextChat] = useState(() => {
    try {
      return window.localStorage.getItem('voiceReplyInTextChat') === 'true'
    } catch {
      return false
    }
  })

  useEffect(() => {
    void window.jarvis.getLiveCharacterNames()
      .then(setCharacterNames)
      .catch((error: unknown) => console.error('[Characters] Could not load live character names:', error))
  }, [])

  useEffect(() => {
    if (!settingsOpen) return
    requestAnimationFrame(() => {
      document
        .querySelector(`[data-settings-section="${settingsSection}"]`)
        ?.scrollIntoView({ block: 'start' })
    })
  }, [settingsOpen, settingsSection])

  const selectCharacter = (character: 'boy' | 'girl'): void => {
    if (!voiceActiveRef.current) {
      setActiveCharacter(character)
      return
    }

    setVoiceError('')
    void window.jarvis.chatSwitchCharacter(`switch to ${character}`)
      .then((result) => {
        if (result.error) setVoiceError(`Character switch failed: ${result.error}`)
        else if (!result.matched) setVoiceError('Voice chat is not active; the character could not be switched.')
      })
      .catch((error: unknown) => {
        setVoiceError(errorText(error))
      })
  }

  useEffect(() => {
    try {
      window.localStorage.setItem('voiceReplyInTextChat', String(voiceReplyInTextChat))
    } catch {
      // Local settings storage may be unavailable; keep the in-memory toggle functional.
    }
  }, [voiceReplyInTextChat])
  const inboxUnreadCount =
    (emailMonitorState?.notifications.length ?? 0) +
    (whatsappMonitorState?.notifications.length ?? 0)
  const [desktopConfirmation, setDesktopConfirmation] = useState<{
    id: string
    summary: string
    reason: string
    countdown_s: number
  } | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const conversationIdRef = useRef(crypto.randomUUID())
  const activeRequestRef = useRef<string | null>(null)
  const activeTaskIdRef = useRef<string | null>(null)
  const voiceActiveRef = useRef(false)
  const voiceStartingRef = useRef(false)
  const pendingTypedTranscriptsRef = useRef(new Map<string, number>())
  const voiceSessionGenerationRef = useRef(0)
  const voiceStreamRef = useRef<MediaStream | null>(null)
  const voiceContextRef = useRef<AudioContext | null>(null)
  const voiceProcessorRef = useRef<ScriptProcessorNode | null>(null)
  const voiceSourcesRef = useRef(new Set<AudioBufferSourceNode>())
  const nextPlaybackTimeRef = useRef(0)
  const hasPendingInteraction = messages.some((message) => message.interaction !== undefined)

  const stopVoiceMicrophone = useCallback(() => {
    if (voiceProcessorRef.current) {
      voiceProcessorRef.current.onaudioprocess = null
      voiceProcessorRef.current.disconnect()
      voiceProcessorRef.current = null
    }
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
    voiceStreamRef.current = null
  }, [])

  const stopVoiceAudio = useCallback(() => {
    stopVoiceMicrophone()
    voiceSourcesRef.current.forEach((source) => source.stop())
    voiceSourcesRef.current.clear()
    nextPlaybackTimeRef.current = 0
    const context = voiceContextRef.current
    voiceContextRef.current = null
    if (context && context.state !== 'closed') {
      void context.close().catch((error: unknown) => {
        console.error('[Voice chat] Could not close audio context:', error)
      })
    }
  }, [stopVoiceMicrophone])

  const startVoiceAudio = useCallback(async () => {
    stopVoiceAudio()
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is not available in this window.')
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16_000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    })
    voiceStreamRef.current = stream

    try {
      const context = new AudioContext({ sampleRate: 16_000 })
      voiceContextRef.current = context
      await context.resume()
      const source = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(1024, 1, 1)
      const muteMonitor = context.createGain()
      muteMonitor.gain.value = 0
      processor.onaudioprocess = (event) => {
        if (voiceContextRef.current !== context) return
        const samples = event.inputBuffer.getChannelData(0)
        const pcmBuffer = new ArrayBuffer(samples.length * 2)
        if (voiceActiveRef.current) {
          const pcm = new DataView(pcmBuffer)
          for (let index = 0; index < samples.length; index += 1) {
            const sample = Math.max(-1, Math.min(1, samples[index]))
            pcm.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
          }
        }
        window.jarvis.sendVoiceAudio(pcmBuffer)
      }
      source.connect(processor)
      processor.connect(muteMonitor)
      muteMonitor.connect(context.destination)
      voiceProcessorRef.current = processor
    } catch (error) {
      stopVoiceAudio()
      throw error
    }
  }, [stopVoiceAudio])

  const playVoiceAudio = useCallback((base64: string, sampleRate: number) => {
    let context = voiceContextRef.current
    if (!context || context.state === 'closed') {
      context = new AudioContext({ sampleRate })
      voiceContextRef.current = context
    }
    if (context.state === 'suspended') void context.resume()
    const binary = window.atob(base64)
    const sampleCount = Math.floor(binary.length / 2)
    const audio = context.createBuffer(1, sampleCount, sampleRate)
    const output = audio.getChannelData(0)
    for (let index = 0; index < sampleCount; index += 1) {
      const sample = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8)
      output[index] = (sample & 0x8000) ? (sample - 0x10000) / 0x8000 : sample / 0x7fff
    }

    const source = context.createBufferSource()
    source.buffer = audio
    source.connect(context.destination)
    source.onended = () => voiceSourcesRef.current.delete(source)
    const startAt = Math.max(context.currentTime, nextPlaybackTimeRef.current)
    nextPlaybackTimeRef.current = startAt + audio.duration
    voiceSourcesRef.current.add(source)
    source.start(startAt)
  }, [])

  const stopVoicePlayback = useCallback(() => {
    voiceSourcesRef.current.forEach((source) => source.stop())
    voiceSourcesRef.current.clear()
    nextPlaybackTimeRef.current = voiceContextRef.current?.currentTime ?? 0
  }, [])

  useEffect(() => window.jarvis.onVoiceChatEvent((event) => {
    if (event.type === 'status') {
      if (event.status === 'idle') {
        voiceActiveRef.current = false
        setVoiceActive(false)
        setVoiceStatus('Voice is off')
        stopVoiceAudio()
      } else {
        if (!voiceActiveRef.current && !voiceStartingRef.current) return
        voiceActiveRef.current = true
        setVoiceActive(true)
        setVoiceStatus({
          connecting: 'Connecting to voice chat',
          listening: 'Listening',
          speaking: 'Jarvis is speaking',
        }[event.status])
      }
    } else if (event.type === 'transcription') {
      if (event.role === 'user') {
        const expiresAt = pendingTypedTranscriptsRef.current.get(event.text)
        if (expiresAt && expiresAt > Date.now()) {
          pendingTypedTranscriptsRef.current.delete(event.text)
          return
        }
        pendingTypedTranscriptsRef.current.delete(event.text)
      }
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: event.role,
        text: event.text
      }])
    } else if (event.type === 'audio') {
      try {
        playVoiceAudio(event.data, event.sampleRate)
      } catch (error) {
        setVoiceError(errorText(error))
        voiceActiveRef.current = false
        setVoiceActive(false)
        stopVoiceAudio()
        void window.jarvis.chatStopVoice()
      }
    } else if (event.type === 'interrupt') {
      stopVoicePlayback()
    } else if (event.type === 'character-switch-error') {
      setVoiceError(`Character switch failed: ${event.message}`)
    } else if (event.type === 'active-character') {
      setActiveCharacter(event.character)
    } else if (event.type === 'error') {
      setVoiceError(event.message)
      voiceActiveRef.current = false
      setVoiceActive(false)
      setVoiceStatus('Voice is off')
      stopVoiceAudio()
    }
  }), [playVoiceAudio, stopVoiceAudio, stopVoiceMicrophone, stopVoicePlayback])

  useEffect(() => () => {
    voiceSessionGenerationRef.current += 1
    voiceActiveRef.current = false
    stopVoiceAudio()
    void window.jarvis.chatStopVoice().catch((error: unknown) => {
      console.error('[Voice chat] Could not stop voice chat during cleanup:', error)
    })
  }, [stopVoiceAudio])

  useEffect(() => {
    let active = true
    let requestPending = false
    let forceConnectivityCheckQueued = false
    const refresh = async (forceConnectivityCheck = false): Promise<void> => {
      if (!active) return
      if (requestPending) {
        if (forceConnectivityCheck) forceConnectivityCheckQueued = true
        return
      }
      requestPending = true
      try {
        const status = await window.api.getInternetStatus(forceConnectivityCheck)
        if (active) setInternetStatus(status)
      } catch {
        if (active) {
          setInternetStatus({
            connected: false,
            downloadSpeedMbps: null,
            uploadSpeedMbps: null,
            checkedAt: Date.now()
          })
        }
      } finally {
        requestPending = false
        if (active && forceConnectivityCheckQueued) {
          forceConnectivityCheckQueued = false
          void refresh(true)
        }
      }
    }
    const markOnline = (): void => {
      void refresh(true)
    }
    const markOffline = (): void => {
      setInternetStatus({
        connected: false,
        downloadSpeedMbps: null,
        uploadSpeedMbps: null,
        checkedAt: Date.now()
      })
    }
    if (navigator.onLine) {
      void refresh()
    } else {
      markOffline()
    }
    const timer = window.setInterval(() => {
      if (navigator.onLine) {
        void refresh()
      } else {
        markOffline()
      }
    }, 1_000)
    window.addEventListener('online', markOnline)
    window.addEventListener('offline', markOffline)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('online', markOnline)
      window.removeEventListener('offline', markOffline)
    }
  }, [])

  useEffect(() => {
    if (!settingsOpen) return
    let active = true
    void window.api
      .getGmailStatus()
      .then((status) => {
        if (active) setGmailStatus(status)
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(errorText(error))
      })
    void window.api
      .getWhatsAppStatus()
      .then((status) => {
        if (active) setWhatsAppStatus(status)
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(errorText(error))
      })
    void window.api
      .getWhatsAppMonitorState()
      .then((state) => {
        if (active) setWhatsAppMonitorState(state)
      })
      .catch((error: unknown) => {
        if (active) setSettingsError(errorText(error))
      })
    return () => {
      active = false
    }
  }, [settingsOpen])

  useEffect(() => {
    const api = window.api
    if (!api) {
      setSettingsError('The desktop bridge is unavailable. Restart Jarvis from its Electron app.')
      return
    }

    void api
      .getApiKeyStatus()
      .then(({ configured }) => setHasApiKey(configured))
      .catch((error: unknown) => setSettingsError(errorText(error)))
    void api
      .getCreditOptimizationSetting()
      .then(({ enabled }) => setCreditOptimizationEnabledState(enabled))
      .catch((error: unknown) => setSettingsError(errorText(error)))
    void api
      .getEmailMonitorState()
      .then(setEmailMonitorState)
      .catch((error: unknown) => setSettingsError(errorText(error)))
    void api
      .getGmailStatus()
      .then(setGmailStatus)
      .catch((error: unknown) => setSettingsError(errorText(error)))
    void api
      .getWhatsAppStatus()
      .then(setWhatsAppStatus)
      .catch((error: unknown) => setSettingsError(errorText(error)))
    void api
      .getWhatsAppMonitorState()
      .then(setWhatsAppMonitorState)
      .catch((error: unknown) => setSettingsError(errorText(error)))

    const unsubscribeEmailMonitor = api.onEmailMonitorState(setEmailMonitorState)
    const unsubscribeWhatsAppStatus = api.onWhatsAppStatus((status) => {
      setWhatsAppStatus(status)
      if (status.error) setSettingsError(status.error)
    })
    const unsubscribeWhatsAppMonitor = api.onWhatsAppMonitorState(setWhatsAppMonitorState)
    const unsubscribeChatStream = api.onChatStream((event) => {
      if (
        event.conversationId !== conversationIdRef.current ||
        activeRequestRef.current !== event.requestId
      ) {
        return
      }
      setMessages((current) =>
        current.map((message) =>
          message.id === event.requestId
            ? { ...message, text: `${message.text}${event.text}`, streaming: true }
            : message
        )
      )
    })
    const unsubscribeAutoContinue = api.onWebAgentAutoContinue((conversationId, response) => {
      if (conversationId !== conversationIdRef.current || !response.interaction) return
      setMessages((current) => [
        ...current.map((message) =>
          message.interaction ? { ...message, interaction: undefined } : message
        ),
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: '',
          taskId: activeTaskIdRef.current ?? undefined,
          isStep: true,
          interaction: response.interaction
        }
      ])
      setTaskStatus('waiting_for_input')
    })
    void api
      .getWebAgentStatus()
      .then(setWebAgentStatus)
      .catch((error: unknown) => setWebAgentError(errorText(error)))
    void api
      .getWebAgentBrowserSettings()
      .then(({ available, preferred }) => {
        setAvailableBrowsers(available)
        setPreferredBrowser(preferred)
      })
      .catch((error: unknown) => setWebAgentError(errorText(error)))

    const unsubscribeWebAgent = api.onWebAgentStatus((status) => {
      setWebAgentStatus(status)
      if (status === 'connected') {
        setWebAgentNotice('Jarvis Web Agent is ready.')
        setWebAgentError('')
      } else if (status === 'disconnected') {
        setWebAgentNotice('')
      }
    })
    const unsubscribeChatTaskProgress = api.onChatTaskProgress((conversationId, progress) => {
      if (conversationId !== conversationIdRef.current) return
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: `Task ${progress.taskIndex}/${progress.taskCount}: ${progress.task}\n\n${progress.result}`,
          taskId: activeTaskIdRef.current ?? undefined
        }
      ])
      setTaskStatus('working')
    })
    const unsubscribeWebAgentPrompt = api.onWebAgentPrompt((promptConversationId, interaction) => {
      if (promptConversationId !== conversationIdRef.current) return
      const taskId = activeTaskIdRef.current ?? crypto.randomUUID()
      const text =
        interaction.type === 'approval_required'
          ? 'Jarvis needs your approval before it performs this website action.'
          : interaction.type === 'ask_user_required'
            ? interaction.message
            : 'Jarvis needs your input to continue.'
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text,
          taskId,
          isStep: true,
          interaction
        }
      ])
      setTaskStatus('waiting_for_input')
    })
    const unsubscribeWebAgentPromptClosed = api.onWebAgentPromptClosed(
      (promptConversationId, promptId) => {
        if (promptConversationId !== conversationIdRef.current) return
        setMessages((current) =>
          current.map((message) =>
            message.interaction &&
            'promptId' in message.interaction &&
            message.interaction.promptId === promptId
              ? { ...message, interaction: undefined }
              : message
          )
        )
      }
    )
    const unsubscribeDesktopEvent = api.onDesktopAgentEvent((event) => {
      if (event.conversationId !== conversationIdRef.current) return
      let text: string | null = null
      if (event.type === 'command') text = `Desktop command ${event.turn}: ${event.command}`
      if (event.type === 'rejected') text = `Rejected: ${event.raw} — ${event.reason}`
      if (event.type === 'safety')
        text = `Safety ${event.action}: ${event.command}${event.reason ? ` — ${event.reason}` : ''}`
      if (event.type === 'done') text = `Desktop task complete: ${event.summary}`
      if (event.type === 'error') text = `Desktop agent error: ${event.error}`
      if (text) {
        setMessages((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text,
            taskId: activeTaskIdRef.current ?? undefined,
            isStep: true
          }
        ])
      }
    })
    const unsubscribeDesktopConfirmation = api.onComputerConfirmationRequest
      ? api.onComputerConfirmationRequest((request) => {
          setDesktopConfirmation(request)
          setTaskStatus('waiting_for_input')
          setMessages((current) => [
            ...current,
            {
              id: crypto.randomUUID(),
              role: 'assistant',
              text: `Jarvis needs approval before this desktop action: ${request.summary}`,
              taskId: activeTaskIdRef.current ?? undefined,
              isStep: true
            }
          ])
        })
      : () => {}
    const unsubscribeDesktopConfirmationClosed = api.onComputerConfirmationClosed
      ? api.onComputerConfirmationClosed((payload) => {
          setDesktopConfirmation((current) => (current?.id === payload.id ? null : current))
          setTaskStatus('working')
        })
      : () => {}
    return () => {
      unsubscribeWebAgent()
      unsubscribeEmailMonitor()
      unsubscribeWhatsAppStatus()
      unsubscribeWhatsAppMonitor()
      unsubscribeChatStream()
      unsubscribeAutoContinue()
      unsubscribeChatTaskProgress()
      unsubscribeWebAgentPrompt()
      unsubscribeWebAgentPromptClosed()
      unsubscribeDesktopEvent()
      unsubscribeDesktopConfirmation()
      unsubscribeDesktopConfirmationClosed()
    }
  }, [voiceReplyInTextChat])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy])

  async function submitText(text: string, inputMode: 'text' | 'voice' = 'text'): Promise<void> {
    text = text.trim()
    if (!text || busy || hasPendingInteraction) return
    if (!hasApiKey) {
      setBusy(true)
      try {
        if (!(await refreshApiKeyStatus())) {
          setBusy(false)
          setSettingsSection('general')
          setSettingsOpen(true)
          setSettingsError('Add your Gemini API key to start chatting.')
          return
        }
      } catch (error) {
        setBusy(false)
        setSettingsError(errorText(error))
        return
      }
    }

    const taskId = crypto.randomUUID()
    const userMessage: Message = { id: crypto.randomUUID(), role: 'user', text, taskId }
    const conversation = [...messages, userMessage]
    const requestId = crypto.randomUUID()
    setMessages([
      ...conversation,
      { id: requestId, role: 'assistant', text: '', taskId, streaming: true }
    ])
    activeRequestRef.current = requestId
    activeTaskIdRef.current = taskId
    setBusy(true)
    setTaskStatus('working')
    try {
      pendingTypedTranscriptsRef.current.set(text, Date.now() + 30_000)
      if (!voiceContextRef.current || voiceContextRef.current.state === 'closed') {
        voiceContextRef.current = new AudioContext({ sampleRate: 24_000 })
      }
      if (voiceContextRef.current.state === 'suspended') void voiceContextRef.current.resume()
      const history = conversation.slice(-40).map((message) => ({
        role: message.role === 'assistant' ? ('model' as const) : ('user' as const),
        text: message.text
      }))
      const response = await window.api.sendChat(conversationIdRef.current, history, requestId, inputMode)
      if (activeRequestRef.current !== requestId) return
      setMessages((current) => {
        const existing = current.some((message) => message.id === requestId)
        if (!response.text.trim() && !response.interaction) {
          return existing ? current.filter((message) => message.id !== requestId) : current
        }
        if (!existing) {
          return [
            ...current,
            {
              id: requestId,
              role: 'assistant',
              text: response.text,
              taskId,
              isStep: response.interaction !== undefined,
              interaction: response.interaction
            }
          ]
        }
        return current.map((message) =>
          message.id === requestId
            ? {
                ...message,
                text: response.text.trim() ? response.text : message.text,
                streaming: false,
                isStep: response.interaction !== undefined,
                interaction: response.interaction
              }
            : message
        )
      })
      setTaskStatus(response.interaction ? 'waiting_for_input' : 'completed')
      if (voiceReplyInTextChat && response.text.trim()) {
        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(response.text))
      }
    } catch (error) {
      if (activeRequestRef.current !== requestId) return
      setMessages((current) => [
        ...current.filter((message) => message.id !== requestId),
        { id: crypto.randomUUID(), role: 'assistant', text: `Error: ${errorText(error)}` }
      ])
      setTaskStatus('idle')
    } finally {
      if (activeRequestRef.current === requestId) {
        activeRequestRef.current = null
        activeTaskIdRef.current = null
        setBusy(false)
      }
    }
  }

  async function submitMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const text = draft.trim()
    setDraft('')
    await submitText(text)
  }

  async function continueWebAgent(
    message: Message,
    action: 'submit' | 'done' | 'choice',
    values: WebAgentInputValue[] = [],
    choice?: string
  ): Promise<void> {
    if (busy) return
    if (!hasApiKey) {
      setBusy(true)
      try {
        if (!(await refreshApiKeyStatus())) {
          setBusy(false)
          setSettingsSection('general')
          setSettingsOpen(true)
          setSettingsError('Add your Gemini API key to continue the browser task.')
          return
        }
      } catch (error) {
        setBusy(false)
        setSettingsError(errorText(error))
        return
      }
    }

    const requestId = crypto.randomUUID()
    const taskId = message.taskId ?? crypto.randomUUID()
    activeRequestRef.current = requestId
    activeTaskIdRef.current = taskId
    setMessages((current) => [
      ...current.map((item) =>
        item.id === message.id ? { ...item, interaction: undefined } : item
      ),
      { id: requestId, role: 'assistant', text: '', taskId, streaming: true }
    ])
    setBusy(true)
    setTaskStatus('working')
    try {
      const history = messages.slice(-40).map((item) => ({
        role: item.role === 'assistant' ? ('model' as const) : ('user' as const),
        text: item.text
      }))
      const response = await window.api.continueWebAgent(
        conversationIdRef.current,
        history,
        action,
        action === 'submit' ? values : undefined,
        action === 'choice' ? choice : undefined,
        requestId
      )
      if (activeRequestRef.current !== requestId) return
      setMessages((current) => {
        const existing = current.some((item) => item.id === requestId)
        if (!response.text.trim() && !response.interaction) {
          return existing ? current.filter((item) => item.id !== requestId) : current
        }
        if (!existing) {
          return [
            ...current,
            {
              id: requestId,
              role: 'assistant',
              text: response.text,
              taskId,
              isStep: response.interaction !== undefined,
              interaction: response.interaction
            }
          ]
        }
        return current.map((item) =>
          item.id === requestId
            ? {
                ...item,
                text: response.text.trim() ? response.text : item.text,
                streaming: false,
                isStep: response.interaction !== undefined,
                interaction: response.interaction
              }
            : item
        )
      })
      setTaskStatus(response.interaction ? 'waiting_for_input' : 'completed')
    } catch (error) {
      if (activeRequestRef.current !== requestId) return
      setMessages((current) => [
        ...current.map((item) =>
          item.id === message.id ? { ...item, interaction: message.interaction } : item
        ),
        ...current.filter((item) => item.id !== requestId),
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: `Error: ${errorText(error)}`,
          taskId
        }
      ])
      setTaskStatus(message.interaction ? 'waiting_for_input' : 'idle')
    } finally {
      if (activeRequestRef.current === requestId) {
        activeRequestRef.current = null
        activeTaskIdRef.current = null
        setBusy(false)
      }
    }
  }

  async function cancelWebTask(): Promise<void> {
    const requestId = activeRequestRef.current
    const pendingMessage = messages.find((message) => message.interaction !== undefined)
    if (pendingMessage?.interaction?.type === 'whatsapp_recipient_choice') {
      await chooseWhatsAppRecipient(pendingMessage, null)
      return
    }
    if (!requestId && !pendingMessage) return
    const taskId = activeTaskIdRef.current ?? pendingMessage?.taskId ?? crypto.randomUUID()
    activeRequestRef.current = null
    activeTaskIdRef.current = null
    setBusy(false)
    setTaskStatus('stopped')
    setMessages((current) => [
      ...current.map((message) =>
        message.taskId === taskId ? { ...message, interaction: undefined } : message
      ),
      { id: crypto.randomUUID(), role: 'assistant', text: 'Task cancelled by user', taskId }
    ])
    try {
      await window.api.stopWebAgent(conversationIdRef.current)
    } catch (error) {
      if (requestId) {
        activeRequestRef.current = requestId
        activeTaskIdRef.current = taskId
        setBusy(true)
        setTaskStatus('working')
      } else {
        setTaskStatus('waiting_for_input')
        if (pendingMessage) {
          setMessages((current) =>
            current.map((message) =>
              message.id === pendingMessage.id
                ? { ...message, interaction: pendingMessage.interaction }
                : message
            )
          )
        }
      }
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: `Could not stop task: ${errorText(error)}`,
          taskId
        }
      ])
    }
  }

  function submitInteractionForm(event: FormEvent<HTMLFormElement>, message: Message): void {
    event.preventDefault()
    if (message.interaction?.type !== 'user_input_required') return
    const formData = new FormData(event.currentTarget)
    const values = message.interaction.fields.flatMap((field) => {

      const value = String(formData.get(field.key) ?? '')
      if (!value && field.required === false) return []
      return [{ target: field.target, value }]
    })
    if (values.length === 0) {
      void continueWebAgent(message, 'done')
      return
    }
    event.currentTarget.reset()
    void continueWebAgent(message, 'submit', values)
  }

  async function answerNativePrompt(message: Message, answer: WebAgentPromptAnswer): Promise<void> {
    const interaction = message.interaction
    if (
      !interaction ||
      (interaction.type !== 'approval_required' && interaction.type !== 'ask_user_required')
    ) {
      return
    }
    setMessages((current) =>
      current.map((item) => (item.id === message.id ? { ...item, interaction: undefined } : item))
    )
    setTaskStatus('working')
    try {
      await window.api.answerWebAgentPrompt(interaction.promptId, answer)
    } catch (error) {
      setMessages((current) => [
        ...current.map((item) => (item.id === message.id ? { ...item, interaction } : item)),
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: `Could not send your response: ${errorText(error)}`,
          taskId: message.taskId
        }
      ])
      setTaskStatus('waiting_for_input')
    }
  }

  function submitAskUserForm(event: FormEvent<HTMLFormElement>, message: Message): void {
    event.preventDefault()
    if (message.interaction?.type !== 'ask_user_required' || message.interaction.kind !== 'input')
      return
    const formData = new FormData(event.currentTarget)
    const data = String(formData.get('answer') ?? '').trim()
    if (!data || data.length > 2000) return
    event.currentTarget.reset()
    void answerNativePrompt(message, { outcome: 'continue', data })
  }

  async function answerDesktopConfirmation(approved: boolean): Promise<void> {
    if (!desktopConfirmation) return
    const id = desktopConfirmation.id
    try {
      if ((window.api as any).answerComputerConfirmation) {
        await (window.api as any).answerComputerConfirmation(id, approved)
      }
    } catch (error) {
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: `Could not send the desktop confirmation: ${errorText(error)}`,
          taskId: activeTaskIdRef.current ?? undefined,
          isStep: true
        }
      ])
    }
  }

  function submitChoiceForm(event: FormEvent<HTMLFormElement>, message: Message): void {
    event.preventDefault()
    if (message.interaction?.type !== 'choice_required') return
    const formData = new FormData(event.currentTarget)
    const choice = String(formData.get('choice') ?? '').trim()
    if (!message.interaction.options.includes(choice)) return
    void continueWebAgent(message, 'choice', [], choice)
  }

  async function saveApiKey(): Promise<void> {
    setSettingsBusy(true)
    setSettingsNotice('')
    setSettingsError('')
    try {
      await window.api.saveApiKey(apiKeyDraft)
      setHasApiKey(true)
      setApiKeyDraft('')
      setSettingsNotice('API key saved securely.')
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setSettingsBusy(false)
    }
  }

  async function setCreditOptimizationMode(enabled: boolean): Promise<void> {
    setCreditOptimizationBusy(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      const state = await window.api.setCreditOptimizationEnabled(enabled)
      setCreditOptimizationEnabledState(state.enabled)
      setSettingsNotice(
        state.enabled ? 'Credit Optimization Mode enabled.' : 'Credit Optimization Mode disabled.'
      )
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setCreditOptimizationBusy(false)
    }
  }

  async function refreshApiKeyStatus(): Promise<boolean> {
    const { configured } = await window.api.getApiKeyStatus()
    setHasApiKey(configured)
    return configured
  }

  async function testConnection(): Promise<void> {
    setSettingsBusy(true)
    setSettingsNotice('')
    setSettingsError('')
    try {
      const result = await window.api.testApiKey(apiKeyDraft.trim() || undefined)
      setSettingsNotice(result.message)
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setSettingsBusy(false)
    }
  }

  async function connectGmail(): Promise<void> {
    setGmailBusy(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      const status = await window.api.connectGmail()
      if (!status.connected) throw new Error('Gmail authorization did not connect an account.')
      setGmailStatus(status)
      setEmailMonitorState(await window.api.getEmailMonitorState())
      setSettingsNotice(`Connected Gmail: ${status.email}`)
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setGmailBusy(false)
    }
  }

  async function disconnectGmail(): Promise<void> {
    setGmailBusy(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      await window.api.disconnectGmail()
      setGmailStatus({ connected: false })
      setEmailMonitorState(await window.api.getEmailMonitorState())
      setSettingsNotice('Gmail disconnected from this device.')
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setGmailBusy(false)
    }
  }

  async function connectWhatsApp(): Promise<void> {
    setWhatsAppBusy(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      const state = await window.api.connectWhatsApp()
      setWhatsAppStatus(state)
      setSettingsNotice(
        state.status === 'connected'
          ? 'WhatsApp is connected.'
          : 'Scan the QR code in the Jarvis WhatsApp window.'
      )
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setWhatsAppBusy(false)
    }
  }

  async function showWhatsAppWindow(): Promise<void> {
    try {
      await window.api.showWhatsAppWindow()
    } catch (error) {
      setSettingsError(errorText(error))
      setSettingsSection('general')
      setSettingsOpen(true)
    }
  }

  async function chooseWhatsAppRecipient(message: Message, optionId: string | null): Promise<void> {
    const interaction = message.interaction
    if (
      interaction?.type !== 'whatsapp_recipient_choice' ||
      whatsappSendPromptBusy === interaction.promptId
    ) {
      return
    }

    setWhatsAppSendPromptBusy(interaction.promptId)
    try {
      if (optionId) {
        const result = await window.api.chooseWhatsAppRecipient(interaction.promptId, optionId)
        setMessages((current) =>
          current.map((item) =>
            item.id === message.id
              ? {
                  ...item,
                  text: `WhatsApp message sent to ${result.recipient}.`,
                  interaction: undefined
                }
              : item
          )
        )
      } else {
        await window.api.cancelWhatsAppRecipientChoice(interaction.promptId)
        setMessages((current) =>
          current.map((item) =>
            item.id === message.id
              ? {
                  ...item,
                  text: 'WhatsApp message cancelled. Nothing was sent.',
                  interaction: undefined
                }
              : item
          )
        )
      }
      setTaskStatus('completed')
    } catch (error) {
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? { ...item, interaction: { ...interaction, error: errorText(error) } }
            : item
        )
      )
      setTaskStatus('waiting_for_input')
    } finally {
      setWhatsAppSendPromptBusy(null)
    }
  }

  function renderWhatsAppRecipientChoice(message: Message): React.JSX.Element | null {
    const interaction = message.interaction
    if (interaction?.type !== 'whatsapp_recipient_choice') return null

    return (
      <section aria-label="Choose WhatsApp recipient" className="interaction-card">
        <div className="interaction-card-heading">
          <span className="interaction-card-icon">?</span>
          <div>
            <strong>Choose contact to send this message</strong>
            <span>Message: {interaction.message}</span>
          </div>
        </div>
        <p className="interaction-card-note">{interaction.question}</p>
        {interaction.error && <p className="email-notification-error">{interaction.error}</p>}
        <div className="interaction-prompt-actions">
          {interaction.options.map((option) => (
            <button
              className="primary-button interaction-submit"
              disabled={whatsappSendPromptBusy === interaction.promptId}
              key={option.id}
              onClick={() => void chooseWhatsAppRecipient(message, option.id)}
              type="button"
            >
              Send to {option.name} ({option.number})
              {option.numberType === 'lid' ? ' · WhatsApp ID, not a real phone number' : ''}
              {option.matchType === 'partial' ? ' · partial match' : ''}
            </button>
          ))}
          <button
            className="secondary-button interaction-manual"
            disabled={whatsappSendPromptBusy === interaction.promptId}
            onClick={() => void chooseWhatsAppRecipient(message, null)}
            type="button"
          >
            Cancel
          </button>
        </div>
      </section>
    )
  }

  async function disconnectWhatsApp(): Promise<void> {
    setWhatsAppBusy(true)
    setSettingsError('')
    setSettingsNotice('')
    try {
      setWhatsAppStatus(await window.api.disconnectWhatsApp())
      setWhatsAppMonitorState(await window.api.getWhatsAppMonitorState())
      setSettingsNotice('WhatsApp disconnected from this device.')
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setWhatsAppBusy(false)
    }
  }

  async function setWhatsAppMonitorEnabled(enabled: boolean): Promise<void> {
    setWhatsAppMonitorBusy(true)
    try {
      setWhatsAppMonitorState(await window.api.setWhatsAppMonitorEnabled(enabled))
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setWhatsAppMonitorBusy(false)
    }
  }

  async function setWhatsAppMonitorCategoryEnabled(
    category: 'groups' | 'channels',
    enabled: boolean
  ): Promise<void> {
    setWhatsAppMonitorBusy(true)
    try {
      setWhatsAppMonitorState(await window.api.setWhatsAppMonitorCategoryEnabled(category, enabled))
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setWhatsAppMonitorBusy(false)
    }
  }

  async function actOnWhatsAppNotification(
    notificationId: string,
    action: WhatsAppNotificationAction,
    editedReply?: string
  ): Promise<void> {
    setWhatsAppActionBusy(notificationId)
    setWhatsAppActionErrors((current) => ({ ...current, [notificationId]: '' }))
    try {
      setWhatsAppMonitorState(
        await window.api.actOnWhatsAppNotification(notificationId, action, editedReply)
      )
      setWhatsAppDraftEdits((current) => {
        const next = { ...current }
        delete next[notificationId]
        return next
      })
    } catch (error) {
      setWhatsAppActionErrors((current) => ({
        ...current,
        [notificationId]: errorText(error)
      }))
    } finally {
      setWhatsAppActionBusy(null)
    }
  }

  async function enableWebAgent(): Promise<void> {
    setWebAgentBusy(true)
    setWebAgentNotice('')
    setWebAgentError('')
    try {
      const { status } = await window.api.enableWebAgent(preferredBrowser)
      setWebAgentStatus(status)
      setWebAgentNotice(status === 'connected' ? 'Jarvis Web Agent is ready.' : '')
    } catch (error) {
      setWebAgentError(errorText(error))
    } finally {
      setWebAgentBusy(false)
    }
  }

  async function changePreferredBrowser(browser: WebAgentBrowser): Promise<void> {
    setWebAgentBusy(true)
    setWebAgentError('')
    try {
      const settings = await window.api.setPreferredWebAgentBrowser(browser)
      setAvailableBrowsers(settings.available)
      setPreferredBrowser(settings.preferred)
    } catch (error) {
      setWebAgentError(errorText(error))
    } finally {
      setWebAgentBusy(false)
    }
  }

  async function openBrowserExtensionsPage(): Promise<void> {
    setWebAgentError('')
    try {
      await window.api.openWebAgentExtensionsPage(preferredBrowser)
    } catch (error) {
      setWebAgentError(errorText(error))
    }
  }

  async function openBundledExtensionFolder(): Promise<void> {
    setWebAgentError('')
    setWebAgentNotice('')
    try {
      await window.api.openBundledExtensionFolder()
      setWebAgentNotice('Extension folder opened. Select that folder with Load unpacked.')
    } catch (error) {
      setWebAgentError(errorText(error))
    }
  }

  async function startVoice(): Promise<void> {
    if (voiceStartingRef.current || voiceActiveRef.current) return
    voiceStartingRef.current = true
    const generation = ++voiceSessionGenerationRef.current
    setVoiceError('')
    setVoiceStatus('Connecting to voice chat')
    if (!hasApiKey) {
      try {
        const configured = await refreshApiKeyStatus()
        if (generation !== voiceSessionGenerationRef.current) {
          voiceStartingRef.current = false
          setVoiceStatus('Voice is off')
          return
        }
        if (!configured) {
          voiceStartingRef.current = false
          setSettingsSection('general')
          setSettingsOpen(true)
          setSettingsError('Add your Gemini API key before starting voice chat.')
          setVoiceStatus('Voice is off')
          return
        }
      } catch (error) {
        voiceStartingRef.current = false
        if (generation !== voiceSessionGenerationRef.current) {
          setVoiceStatus('Voice is off')
          return
        }
        setVoiceStatus('Voice is off')
        setVoiceError(errorText(error))
        return
      }
    }
    setVoiceActive(true)
    try {
      await startVoiceAudio()
      if (generation !== voiceSessionGenerationRef.current) {
        stopVoiceAudio()
        return
      }
      const result = await window.jarvis.chatSendVoice(conversationIdRef.current)
      if (!result.ok) throw new Error(result.error || 'Could not start voice chat.')
      if (generation !== voiceSessionGenerationRef.current) {
        stopVoiceAudio()
        await window.jarvis.chatStopVoice()
        return
      }
      voiceActiveRef.current = true
      setVoiceActive(true)
      setVoiceStatus('Listening')
    } catch (error) {
      if (generation !== voiceSessionGenerationRef.current) return
      stopVoiceAudio()
      try {
        await window.jarvis.chatStopVoice()
      } catch (stopError) {
        console.error('[Voice chat] Could not clean up after startup failure:', stopError)
      }
      voiceActiveRef.current = false
      setVoiceActive(false)
      setVoiceStatus('Voice is off')
      setVoiceError(errorText(error))
    } finally {
      voiceStartingRef.current = false
      if (generation !== voiceSessionGenerationRef.current && !voiceActiveRef.current) {
        setVoiceStatus('Voice is off')
      }
    }
  }

  async function stopVoice(): Promise<void> {
    const startupInProgress = voiceStartingRef.current
    voiceSessionGenerationRef.current += 1
    if (!startupInProgress) voiceStartingRef.current = false
    voiceActiveRef.current = false
    stopVoiceAudio()
    window.speechSynthesis.cancel()
    setVoiceActive(false)
    setVoiceStatus(startupInProgress ? 'Stopping voice chat' : 'Voice is off')
    try {
      await window.jarvis.chatStopVoice()
    } catch (error) {
      setVoiceError(errorText(error))
    }
  }

  async function setEmailMonitorEnabled(enabled: boolean): Promise<void> {
    setEmailMonitorBusy(true)
    try {
      const state = await window.api.setEmailMonitorEnabled(enabled)
      setEmailMonitorState(state)
    } catch (error) {
      setSettingsError(errorText(error))
    } finally {
      setEmailMonitorBusy(false)
    }
  }

  async function actOnEmailNotification(
    notificationId: string,
    action: 'send' | 'ignore',
    editedReply?: string
  ): Promise<void> {
    setEmailActionBusy(notificationId)
    setEmailActionErrors((current) => ({ ...current, [notificationId]: '' }))
    try {
      const state = await window.api.actOnEmailNotification(notificationId, action, editedReply)
      setEmailMonitorState(state)
      setEmailDraftEdits((current) => {
        const next = { ...current }
        delete next[notificationId]
        return next
      })
    } catch (error) {
      setEmailActionErrors((current) => ({
        ...current,
        [notificationId]: errorText(error)
      }))
    } finally {
      setEmailActionBusy(null)
    }
  }

  function renderEmailNotification(notification: EmailMonitorNotification): React.JSX.Element {
    const editing = Object.prototype.hasOwnProperty.call(emailDraftEdits, notification.id)
    const busy = emailActionBusy === notification.id
    return (
      <article className="email-notification-card" key={`email-${notification.id}`}>
        <div className="email-notification-heading">
          <strong>
            <span className="inbox-source-label gmail-source">
              <span aria-hidden="true" className="inbox-source-icon">
                G
              </span>
              Gmail
            </span>
            {notification.isSpam ? 'Important email · SPAM' : 'New email'}
          </strong>
          <span>{notification.from}</span>
        </div>
        <h3>{notification.subject || '(no subject)'}</h3>
        {notification.snippet && (
          <p className="email-notification-snippet">{notification.snippet}</p>
        )}
        {notification.draftReply ? (
          <div className="email-notification-draft">
            <strong>Draft reply</strong>
            {editing ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void actOnEmailNotification(
                    notification.id,
                    'send',
                    emailDraftEdits[notification.id]
                  )
                }}
              >
                <textarea
                  aria-label="Edit email reply"
                  maxLength={100_000}
                  onChange={(event) =>
                    setEmailDraftEdits((current) => ({
                      ...current,
                      [notification.id]: event.target.value
                    }))
                  }
                  value={emailDraftEdits[notification.id]}
                />
                <div className="email-notification-actions">
                  <button className="primary-button" disabled={busy} type="submit">
                    {busy ? 'Sending…' : 'Send edited reply'}
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() =>
                      setEmailDraftEdits((current) => {
                        const next = { ...current }
                        delete next[notification.id]
                        return next
                      })
                    }
                    type="button"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p>{notification.draftReply}</p>
                <div className="email-notification-actions">
                  <button
                    className="primary-button"
                    disabled={busy}
                    onClick={() => void actOnEmailNotification(notification.id, 'send')}
                    type="button"
                  >
                    {busy ? 'Sending…' : 'Send'}
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() =>
                      setEmailDraftEdits((current) => ({
                        ...current,
                        [notification.id]: notification.draftReply ?? ''
                      }))
                    }
                    type="button"
                  >
                    Edit
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => void actOnEmailNotification(notification.id, 'ignore')}
                    type="button"
                  >
                    {notification.isSpam ? 'Mark as read & ignore' : 'Ignore'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="email-notification-actions">
            {notification.draftError && (
              <p className="email-notification-error">{notification.draftError}</p>
            )}
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => void actOnEmailNotification(notification.id, 'ignore')}
              type="button"
            >
              {busy ? 'Please wait…' : notification.isSpam ? 'Mark as read & ignore' : 'Ignore'}
            </button>
          </div>
        )}
        {emailActionErrors[notification.id] && (
          <p className="email-notification-error">{emailActionErrors[notification.id]}</p>
        )}
      </article>
    )
  }

  function renderWhatsAppNotification(notification: WhatsAppNotification): React.JSX.Element {
    const editing = Object.prototype.hasOwnProperty.call(whatsappDraftEdits, notification.id)
    const busy = whatsappActionBusy === notification.id
    const requiresConfirmation = notification.requiresConfirmation === true
    return (
      <article className="whatsapp-notification-card" key={`whatsapp-${notification.id}`}>
        <div className="email-notification-heading">
          <strong>
            <span className="inbox-source-label whatsapp-source">
              <span aria-hidden="true" className="inbox-source-icon">
                ☏
              </span>
              WhatsApp
            </span>
            {notification.isSpam
              ? 'Potential spam'
              : notification.isUnknown
                ? 'Unknown WhatsApp contact'
                : 'New WhatsApp message'}
          </strong>
          <span>{notification.chatName}</span>
        </div>
        <h3>{notification.sender}</h3>
        <p className="email-notification-snippet">{notification.message}</p>
        {notification.isUnknown && (
          <p className="whatsapp-confirmation-note">
            This sender is not saved.{' '}
            {requiresConfirmation
              ? 'Confirm the sender before sending a reply.'
              : 'Review the draft carefully before replying.'}
          </p>
        )}
        {notification.isSpam && (
          <p className="whatsapp-confirmation-note">
            Jarvis flagged this message as potential spam. Review it carefully before replying.
          </p>
        )}
        {!notification.analysisComplete && !notification.draftError && (
          <p className="whatsapp-analysis-status">Analyzing message and preparing a reply…</p>
        )}
        {notification.draftError && (
          <p className="email-notification-error">{notification.draftError}</p>
        )}
        {notification.draftReply ? (
          <div className="email-notification-draft">
            <strong>Draft reply</strong>
            {editing && !requiresConfirmation ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void actOnWhatsAppNotification(
                    notification.id,
                    'send',
                    whatsappDraftEdits[notification.id]
                  )
                }}
              >
                <textarea
                  aria-label="Edit WhatsApp reply"
                  maxLength={20_000}
                  onChange={(event) =>
                    setWhatsAppDraftEdits((current) => ({
                      ...current,
                      [notification.id]: event.target.value
                    }))
                  }
                  value={whatsappDraftEdits[notification.id]}
                />
                <div className="email-notification-actions">
                  <button className="primary-button" disabled={busy} type="submit">
                    {busy ? 'Sending…' : 'Send edited reply'}
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() =>
                      setWhatsAppDraftEdits((current) => {
                        const next = { ...current }
                        delete next[notification.id]
                        return next
                      })
                    }
                    type="button"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p>{notification.draftReply}</p>
                <div className="email-notification-actions">
                  {requiresConfirmation ? (
                    <button
                      className="primary-button"
                      disabled={busy}
                      onClick={() => void actOnWhatsAppNotification(notification.id, 'confirm')}
                      type="button"
                    >
                      {busy
                        ? 'Please wait…'
                        : notification.isSpam
                          ? 'Allow reply'
                          : 'Confirm sender'}
                    </button>
                  ) : (
                    <>
                      <button
                        className="primary-button"
                        disabled={busy}
                        onClick={() => void actOnWhatsAppNotification(notification.id, 'send')}
                        type="button"
                      >
                        {busy ? 'Sending…' : 'Send'}
                      </button>
                      <button
                        className="secondary-button"
                        disabled={busy}
                        onClick={() =>
                          setWhatsAppDraftEdits((current) => ({
                            ...current,
                            [notification.id]: notification.draftReply ?? ''
                          }))
                        }
                        type="button"
                      >
                        Edit
                      </button>
                    </>
                  )}
                  <button
                    className="secondary-button"
                    disabled={busy || (!notification.analysisComplete && !notification.draftError)}
                    onClick={() => void actOnWhatsAppNotification(notification.id, 'ignore')}
                    type="button"
                  >
                    Ignore
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="email-notification-actions">
            {notification.draftError && (
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => void actOnWhatsAppNotification(notification.id, 'analyze')}
                type="button"
              >
                {busy ? 'Please wait…' : 'Retry analysis'}
              </button>
            )}
            <button
              className="secondary-button"
              disabled={busy || (!notification.analysisComplete && !notification.draftError)}
              onClick={() => void actOnWhatsAppNotification(notification.id, 'ignore')}
              type="button"
            >
              {busy ? 'Please wait…' : 'Ignore'}
            </button>
          </div>
        )}
        {whatsappActionErrors[notification.id] && (
          <p className="email-notification-error">{whatsappActionErrors[notification.id]}</p>
        )}
      </article>
    )
  }

  function renderMessage(message: Message): React.JSX.Element {
    return (
      <article
        className={`message ${message.role}${message.interim ? ' interim' : ''}${message.working ? ' working' : ''}${message.earlyAction ? ' early-action' : ''}`}
        key={message.id}
      >
        <div className="message-avatar">{message.role === 'assistant' ? 'J' : 'Y'}</div>
        <div className="message-content">
          <div className="message-label">{message.role === 'assistant' ? 'JARVIS' : 'YOU'}</div>
          {message.text && <p>{message.text}</p>}
          {message.interaction?.type === 'user_input_required' && (
            <section aria-label="Website input required" className="interaction-card">
              <div className="interaction-card-heading">
                <span className="interaction-card-icon">⌨</span>
                <div>
                  <strong>Website needs your input</strong>
                  <span>{message.interaction.url}</span>
                </div>
              </div>
              <p className="interaction-card-note">
                Values entered here go directly to the browser and are not sent to Gemini.
              </p>
              <form
                className="interaction-fields"
                onSubmit={(event) => submitInteractionForm(event, message)}
              >
                {message.interaction.fields.map((field) => (
                    <label className="interaction-field" htmlFor={field.key} key={field.key}>
                      <span>{field.label}</span>
                      <input
                        autoComplete={
                          field.type === 'password'
                            ? 'current-password'
                            : field.type === 'email'
                              ? 'email'
                              : field.type === 'otp'
                                ? 'one-time-code'
                                : 'off'
                        }
                        id={field.key}
                        inputMode={field.type === 'otp' ? 'numeric' : undefined}
                        name={field.key}
                        required={field.required !== false}
                        type={
                          field.type === 'password'
                            ? 'password'
                            : field.type === 'email'
                              ? 'email'
                              : field.type === 'tel'
                                ? 'tel'
                                : 'text'
                        }
                      />
                    </label>
                  ))}
                <button className="primary-button interaction-submit" disabled={busy} type="submit">
                  Submit
                </button>
              </form>
              <button
                className="secondary-button interaction-manual"
                disabled={busy}
                onClick={() => void continueWebAgent(message, 'done')}
                type="button"
              >
                I filled it in the browser · Done / Continue
              </button>
            </section>
          )}
          {message.interaction?.type === 'manual_action_required' && (
            <section aria-label="Manual browser action required" className="interaction-card">
              <div className="interaction-card-heading">
                <span className="interaction-card-icon">!</span>
                <div>
                  <strong>Action needed in the browser</strong>
                  <span>{message.interaction.url}</span>
                </div>
              </div>
              <p className="interaction-card-note">{message.interaction.reason}</p>
              <button
                className="primary-button interaction-submit"
                disabled={busy}
                onClick={() => void continueWebAgent(message, 'done')}
                type="button"
              >
                Done / Continue
              </button>
            </section>
          )}
          {message.interaction?.type === 'approval_required' && (
            <section aria-label="Browser action approval required" className="interaction-card">
              <div className="interaction-card-heading">
                <span className="interaction-card-icon">✓</span>
                <div>
                  <strong>Approve this website action?</strong>
                  <span>{message.interaction.site || message.interaction.url}</span>
                </div>
              </div>
              <p className="interaction-card-note">
                {message.interaction.action} · {message.interaction.target}
              </p>
              <p className="interaction-card-note">{message.interaction.reason}</p>
              <div
                className={`interaction-prompt-actions${message.interaction.canRemember ? ' has-remember' : ''}`}
              >
                <button
                  className="primary-button interaction-submit"
                  onClick={() => void answerNativePrompt(message, 'approve')}
                  type="button"
                >
                  Allow once
                </button>
                {message.interaction.canRemember && (
                  <button
                    aria-label={`Always allow on ${message.interaction.site || 'this site'}`}
                    className="secondary-button interaction-submit"
                    onClick={() => void answerNativePrompt(message, 'approve-remember')}
                    type="button"
                  >
                    Always allow
                  </button>
                )}
                <button
                  className="secondary-button interaction-manual"
                  onClick={() => void answerNativePrompt(message, 'decline')}
                  type="button"
                >
                  Deny
                </button>
              </div>
            </section>
          )}
          {message.interaction?.type === 'ask_user_required' &&
            message.interaction.kind === 'input' && (
              <section aria-label="Jarvis asks a question" className="interaction-card">
                <div className="interaction-card-heading">
                  <span className="interaction-card-icon">?</span>
                  <div>
                    <strong>Jarvis needs an answer</strong>
                    <span>{message.interaction.url}</span>
                  </div>
                </div>
                <p className="interaction-card-note">
                  Only enter a non-sensitive answer here. Do not enter passwords, verification
                  codes, or payment information.
                </p>
                <form
                  className="interaction-fields"
                  onSubmit={(event) => submitAskUserForm(event, message)}
                >
                  <label
                    className="interaction-field"
                    htmlFor={`answer-${message.interaction.promptId}`}
                  >
                    <span>Your answer</span>
                    <input
                      autoComplete="off"
                      id={`answer-${message.interaction.promptId}`}
                      maxLength={2000}
                      name="answer"
                      required
                      type="text"
                    />
                  </label>
                  <button className="primary-button interaction-submit" type="submit">
                    Send answer
                  </button>
                  <button
                    className="secondary-button interaction-manual"
                    onClick={() => void answerNativePrompt(message, { outcome: 'cancel' })}
                    type="button"
                  >
                    Cancel
                  </button>
                </form>
              </section>
            )}
          {message.interaction?.type === 'ask_user_required' &&
            message.interaction.kind === 'takeover' && (
              <section aria-label="User action required" className="interaction-card">
                <div className="interaction-card-heading">
                  <span className="interaction-card-icon">!</span>
                  <div>
                    <strong>Complete this step in the browser</strong>
                    <span>{message.interaction.url}</span>
                  </div>
                </div>
                <p className="interaction-card-note">{message.interaction.message}</p>
                <div className="interaction-prompt-actions">
                  <button
                    className="primary-button interaction-submit"
                    onClick={() => void answerNativePrompt(message, { outcome: 'continue' })}
                    type="button"
                  >
                    Done / Continue
                  </button>
                  <button
                    className="secondary-button interaction-manual"
                    onClick={() => void answerNativePrompt(message, { outcome: 'cancel' })}
                    type="button"
                  >
                    Cancel
                  </button>
                </div>
              </section>
            )}
          {message.interaction?.type === 'choice_required' && (
            <section aria-label="Choose an option" className="interaction-card">
              <div className="interaction-card-heading">
                <span className="interaction-card-icon">?</span>
                <div>
                  <strong>Choose how to continue</strong>
                  <span>{message.interaction.url}</span>
                </div>
              </div>
              <p className="interaction-card-note">{message.interaction.message}</p>
              <form
                className="interaction-fields"
                onSubmit={(event) => submitChoiceForm(event, message)}
              >
                <label className="interaction-field" htmlFor={`choice-${message.id}`}>
                  <span>Select an option</span>
                  <select id={`choice-${message.id}`} name="choice" required>
                    <option value="">Choose...</option>
                    {message.interaction.options.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="primary-button interaction-submit" type="submit">
                  Done
                </button>
              </form>
            </section>
          )}
          {renderWhatsAppRecipientChoice(message)}
        </div>
      </article>
    )
  }

  function renderMessageList(): React.JSX.Element[] {
    const rendered: React.JSX.Element[] = [
      ...(emailMonitorState?.notifications.map(renderEmailNotification) ?? []),
      ...(whatsappMonitorState?.notifications.map(renderWhatsAppNotification) ?? [])
    ]
    let index = 0

    while (index < messages.length) {
      const message = messages[index]
      if (message.role !== 'assistant' || !message.isStep || !message.taskId) {
        rendered.push(renderMessage(message))
        index += 1
        continue
      }

      const taskId = message.taskId
      let end = index + 1
      while (
        end < messages.length &&
        messages[end].role === 'assistant' &&
        messages[end].isStep &&
        messages[end].taskId === message.taskId
      ) {
        end += 1
      }
      const steps = messages.slice(index, end)
      if (steps.length > 1) {
        rendered.push(
          <details
            aria-label="Task steps"
            className="task-step-group"
            key={`task-steps-${taskId}`}
            open={
              steps.some((step) => step.interaction !== undefined) ||
              (expandedTaskGroups[taskId] ?? (busy && activeTaskIdRef.current === taskId))
            }
            onToggle={(event) => {
              const isOpen = event.currentTarget.open
              setExpandedTaskGroups((current) => ({ ...current, [taskId]: isOpen }))
            }}
          >
            <summary>
              <span aria-hidden="true" className="task-step-arrow">
                ›
              </span>
              Task steps ({steps.length})
            </summary>
            <div className="task-step-group-content">{steps.map(renderMessage)}</div>
          </details>
        )
      } else {
        rendered.push(renderMessage(message))
      }
      index = end
    }

    return rendered
  }

  function renderInboxPage(): React.JSX.Element {
    const items = [
      ...(emailMonitorState?.notifications ?? []).map((notification) => ({
        timestamp: notification.receivedAt ?? 0,
        render: () => renderEmailNotification(notification)
      })),
      ...(whatsappMonitorState?.notifications ?? []).map((notification) => ({
        timestamp:
          notification.messageTimestamp === undefined
            ? 0
            : notification.messageTimestamp < 100_000_000_000
              ? notification.messageTimestamp * 1000
              : notification.messageTimestamp,
        render: () => renderWhatsAppNotification(notification)
      }))
    ].sort((a, b) => b.timestamp - a.timestamp)

    return (
      <section aria-label="Unified inbox" className="inbox-page">
        <div className="inbox-page-heading">
          <div>
            <div className="eyebrow">GMAIL + WHATSAPP</div>
            <h2>Unified Inbox</h2>
            <p>Review incoming messages and approve each reply before it is sent.</p>
          </div>
          <span className="inbox-count">{inboxUnreadCount} unread</span>
        </div>
        {items.length > 0 ? (
          <div className="inbox-message-list">{items.map((item) => item.render())}</div>
        ) : (
          <div className="inbox-empty-state">
            <span aria-hidden="true">✉</span>
            <strong>Your inbox is clear</strong>
            <p>Important Gmail and WhatsApp messages will appear here.</p>
          </div>
        )}
      </section>
    )
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">J</div>
          <div>
            <strong>JARVIS</strong>
            <span>DESKTOP ASSISTANT</span>
          </div>
        </div>

        <div className="sidebar-label">WORKSPACE</div>
        <button
          className={`nav-item${activePage === 'assistant' ? ' active' : ''}`}
          onClick={() => setActivePage('assistant')}
          type="button"
        >
          <span className="nav-icon">◈</span>
          Assistant
        </button>
        <button
          className={`nav-item inbox-nav-item${activePage === 'inbox' ? ' active' : ''}`}
          onClick={() => setActivePage('inbox')}
          type="button"
        >
          <span className="nav-icon">✉</span>
          Inbox
          {inboxUnreadCount > 0 && (
            <span aria-label={`${inboxUnreadCount} unread messages`} className="inbox-nav-badge">
              {inboxUnreadCount > 99 ? '99+' : inboxUnreadCount}
            </span>
          )}
        </button>
        <div className="sidebar-label">JARVICE FEATURES</div>
        {([
          ['desktop', 'Desktop'],
          ['memory', 'Memory / Brain'],
          ['terminal', 'Terminal'],
          ['tarsier', 'Tarsier / UI'],
          ['system', 'System Awareness'],
          ['screen', 'Screen Share'],
          ['camera', 'Camera Vision']
        ] as const).map(([page, label]) => (
          <button
            className={`nav-item${activePage === page ? ' active' : ''}`}
            key={page}
            onClick={() => setActivePage(page)}
            type="button"
          >
            <span className="nav-icon">◆</span>
            {label}
          </button>
        ))}
        <div className="sidebar-label automation-label">AUTOMATION</div>
        <button
          className="automation-card"
          onClick={() => setAutomationMenu((current) => current === 'web-agent' ? null : 'web-agent')}
          type="button"
        >
          <span className={`automation-indicator ${webAgentStatus}`} />
          <div>
            <strong>Jarvis Web Agent</strong>
            <span>{webAgentStatusText(webAgentStatus, preferredBrowser)}</span>
          </div>
        </button>
        {automationMenu === 'web-agent' && (
          <div className="automation-card-menu">
            <button type="button" onClick={() => { setAutomationDialog('web-agent'); setAutomationMenu(null) }}>Settings</button>
            <button type="button" onClick={() => { void openBrowserExtensionsPage(); setAutomationMenu(null) }}>Open Web Agent</button>
          </div>
        )}
        <button
          className="automation-card gmail-card"
          onClick={() => setAutomationMenu((current) => current === 'gmail' ? null : 'gmail')}
          type="button"
        >
          <span
            className={`automation-indicator ${
              (gmailStatus?.connected ?? emailMonitorState?.connected)
                ? 'connected'
                : gmailStatus === null && emailMonitorState === null
                  ? 'connecting'
                  : 'disconnected'
            }`}
          />
          <div>
            <strong>Gmail</strong>
            <span>
              {gmailStatus?.connected
                ? gmailStatus.email
                : gmailStatus === null && emailMonitorState === null
                  ? 'Checking connection…'
                  : 'Not connected'}
            </span>
            {gmailStatus?.connected && (
              <span>{emailMonitorState?.enabled ? 'Auto monitor on' : 'Auto monitor off'}</span>
            )}
          </div>
        </button>
        {automationMenu === 'gmail' && (
          <div className="automation-card-menu">
            <button type="button" onClick={() => { setAutomationDialog('gmail'); setAutomationMenu(null) }}>Gmail Settings</button>
            <button type="button" onClick={() => { gmailStatus?.connected ? void disconnectGmail() : void connectGmail(); setAutomationMenu(null) }}>
              {gmailStatus?.connected ? 'Disconnect Gmail' : 'Connect Gmail'}
            </button>
          </div>
        )}
        <button
          aria-label={`WhatsApp status: ${whatsappStatus?.status ?? 'connecting'}. Click to show WhatsApp.`}
          className="automation-card whatsapp-status-button"
          onClick={() => setAutomationMenu((current) => current === 'whatsapp' ? null : 'whatsapp')}
          type="button"
        >
          <span
            className={`automation-indicator ${
              whatsappStatus?.status === 'connected'
                ? 'connected'
                : whatsappStatus === null ||
                    whatsappStatus.status === 'connecting' ||
                    whatsappStatus.status === 'qr'
                  ? 'connecting'
                  : 'disconnected'
            }`}
          />
          <div>
            <strong>WhatsApp</strong>
            <span>
              {whatsappStatus?.status === 'connected'
                ? 'Connected'
                : whatsappStatus?.status === 'qr'
                  ? 'Scan QR'
                  : whatsappStatus?.status === 'connecting' || whatsappStatus === null
                    ? 'Connecting…'
                    : whatsappStatus?.error
                      ? 'Connection error'
                      : 'Disconnected'}
            </span>
            {whatsappStatus?.status === 'connected' && (
              <span>{whatsappMonitorState?.enabled ? 'Auto monitor on' : 'Auto monitor off'}</span>
            )}
          </div>
        </button>
        {automationMenu === 'whatsapp' && (
          <div className="automation-card-menu">
            <button type="button" onClick={() => { setAutomationDialog('whatsapp'); setAutomationMenu(null) }}>WhatsApp Settings</button>
            <button type="button" onClick={() => { whatsappStatus?.status === 'connected' ? void showWhatsAppWindow() : void connectWhatsApp(); setAutomationMenu(null) }}>
              {whatsappStatus?.status === 'connected' ? 'Show WhatsApp' : 'Connect WhatsApp'}
            </button>
          </div>
        )}
        <div className="sidebar-bottom">
          <button
            className="settings-link"
            onClick={() => void logout()}
            type="button"
          >
            <span className="nav-icon">↪</span>
            Log out
          </button>
          <button className="settings-link" onClick={() => { setSettingsSection('general'); setSettingsOpen(true) }} type="button">
            <span className="nav-icon">⚙</span>
            Settings
          </button>
          <div className={`key-state ${hasApiKey ? 'configured' : ''}`}>
            <span />
            {hasApiKey ? 'Gemini connected' : 'API key required'}
          </div>
        </div>
      </aside>

      <section className="main-panel">
        <header className="topbar">
          <div>
            <span className="eyebrow">PERSONAL AI</span>
            <h1>{activePage === 'inbox'
              ? 'Inbox'
              : activePage === 'desktop'
                ? 'Desktop'
              : activePage === 'memory'
                    ? 'Memory / Brain'
                    : activePage === 'terminal'
                      ? 'Terminal'
                      : activePage === 'tarsier'
                        ? 'Tarsier / UI'
                        : activePage === 'system'
                          ? 'System Awareness'
                          : activePage === 'screen'
                            ? 'Screen Share'
                            : activePage === 'camera'
                                ? 'Camera Vision'
                            : 'Assistant'}</h1>
          </div>
          <div className="topbar-actions">
            <div
              aria-live="polite"
              className={`internet-status ${
                internetStatus === null
                  ? 'checking'
                  : internetStatus.connected
                    ? 'connected'
                    : 'disconnected'
              }`}
              title={
                internetStatus
                  ? `Live network traffic · Updated ${new Date(internetStatus.checkedAt).toLocaleTimeString()}`
                  : 'Checking internet connection'
              }
            >
              <span className="internet-indicator" />
              <div>
                <strong>
                  {internetStatus === null
                    ? 'Checking…'
                    : internetStatus.connected
                      ? 'Internet connected'
                      : 'No internet'}
                </strong>
                <span>
                  {internetStatus?.connected
                    ? internetStatus.downloadSpeedMbps === null ||
                      internetStatus.uploadSpeedMbps === null
                      ? 'Measuring live speed…'
                      : `↓ ${internetStatus.downloadSpeedMbps.toFixed(1)} Mbps · ↑ ${internetStatus.uploadSpeedMbps.toFixed(1)} Mbps`
                    : 'Auto reconnect enabled'}
                </span>
              </div>
            </div>
            <span className="model-pill">
              <span /> Gemini Flash
            </span>
            <button
              aria-label="Open settings"
              className="icon-button"
              onClick={() => { setSettingsSection('general'); setSettingsOpen(true) }}
              type="button"
            >
              ⚙
            </button>
          </div>
        </header>

        <div className="conversation">
          {activePage === 'inbox' ? (
            renderInboxPage()
          ) : activePage !== 'assistant' ? (
            <div className="jarvice-feature-host">
              {activePage === 'memory' && <MemoryPanel />}
              {activePage === 'terminal' && <InteractiveTerminal visible />}
              {activePage === 'screen' && <ScreenSharePage />}
              {activePage === 'camera' && <CameraPage />}
              {activePage === 'desktop' && (
                <div className="jarvice-feature-page">
                  <h2>Desktop Automation</h2>
                  <p>Open applications and control desktop actions through the unified Jarvice assistant.</p>
                  <div className="suggestions">
                    <button type="button" onClick={() => setDraft('Open Notepad')}><span>◆</span> Open Notepad</button>
                  </div>
                </div>
              )}
              {activePage === 'tarsier' && (
                <div className="jarvice-feature-page">
                  <h2>Tarsier / UI Automation</h2>
                  <p>Inspect the active desktop UI and send Tarsier/UI commands through unified chat.</p>
                  <div className="suggestions">
                    <button type="button" onClick={() => setDraft('Inspect the current screen and available UI controls.')}><span>◎</span> Inspect UI</button>
                  </div>
                </div>
              )}
              {activePage === 'system' && (
                <div className="jarvice-feature-page">
                  <h2>System Awareness</h2>
                  <p>Ask Jarvice for current system status, resources and connected-device information.</p>
                  <div className="suggestions">
                    <button type="button" onClick={() => setDraft('Summarize current system status and available resources.')}><span>▦</span> System status</button>
                  </div>
                </div>
              )}
            </div>
          ) : messages.length === 0 &&
            !emailMonitorState?.notifications.length &&
            !whatsappMonitorState?.notifications.length ? (
            <div className="welcome">
              <div className="welcome-orb">
                <span>J</span>
              </div>
              <div className="eyebrow">YOUR ASSISTANT IS READY</div>
              <h2>How can I help?</h2>
              <p>
                Ask a question, start a voice conversation, or let Jarvis test a website in Chrome.
              </p>
              <div className="suggestions">
                <button
                  onClick={() =>
                    setDraft('Open https://www.wikipedia.org in Chrome and show me the page links.')
                  }
                  type="button"
                >
                  <span>↗</span> Explore a website
                </button>
                <button onClick={() => setDraft('What can you help me with?')} type="button">
                  <span>✳</span> Get started
                </button>
              </div>
            </div>
          ) : (
            <div className="message-list">
              {renderMessageList()}
              {desktopConfirmation && (
                <section aria-label="Desktop action approval required" className="interaction-card">
                  <div className="interaction-card-heading">
                    <span className="interaction-card-icon">✓</span>
                    <div>
                      <strong>Approve this desktop action?</strong>
                      <span>Windows desktop automation</span>
                    </div>
                  </div>
                  <p className="interaction-card-note">{desktopConfirmation.summary}</p>
                  <p className="interaction-card-note">{desktopConfirmation.reason}</p>
                  <div className="interaction-prompt-actions">
                    <button
                      className="primary-button interaction-submit"
                      onClick={() => void answerDesktopConfirmation(true)}
                      type="button"
                    >
                      Allow once
                    </button>
                    <button
                      className="secondary-button interaction-manual"
                      onClick={() => void answerDesktopConfirmation(false)}
                      type="button"
                    >
                      Deny
                    </button>
                  </div>
                </section>
              )}
              {busy && (
                <div className="thinking">
                  <span />
                  <span />
                  <span />
                  {webAgentStatus === 'connecting'
                    ? preferredBrowser === 'edge'
                      ? 'Waiting for Edge extension approval…'
                      : 'Waiting for Chrome setup…'
                    : webAgentStatus === 'working'
                      ? `Working in ${preferredBrowser === 'edge' ? 'Edge' : 'Chrome'}…`
                      : 'Jarvis is thinking'}
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {activePage === 'assistant' && (
          <div className="composer-wrap">
            <div className="unified-chat-controls" role="group" aria-label="Unified chat controls">
              <div className="chat-mode-toggle">
                <button
                  className={chatMode === 'text' ? 'active' : ''}
                  onClick={() => {
                    setChatMode('text')
                    if (voiceActive) void stopVoice()
                  }}
                  type="button"
                >
                  Text Chat
                </button>
                <button
                  className={chatMode === 'voice' ? 'active' : ''}
                  onClick={() => {
                    setChatMode('voice')
                    if (!voiceActive) void startVoice()
                  }}
                  type="button"
                >
                  Voice Chat
                </button>
              </div>
              <div className="character-toggle">
                <button
                  className={activeCharacter === 'boy' ? 'active' : ''}
                  onClick={() => selectCharacter('boy')}
                  type="button"
                >
                  Boy · {characterNames.boy}
                </button>
                <button
                  className={activeCharacter === 'girl' ? 'active' : ''}
                  onClick={() => selectCharacter('girl')}
                  type="button"
                >
                  Girl · {characterNames.girl}
                </button>
              </div>
            </div>
            <button
              aria-pressed={voiceReplyInTextChat}
              className={`voice-reply-toggle ${voiceReplyInTextChat ? 'active' : ''}`}
              onClick={() => setVoiceReplyInTextChat((enabled) => !enabled)}
              type="button"
            >
              <span aria-hidden="true">🔊</span>
              <span>Voice Reply in Text Chat</span>
              <span className="toggle-track" aria-hidden="true">
                <span className="toggle-thumb" />
              </span>
            </button>
            {taskStatus !== 'idle' && (
              <div className={`task-status ${taskStatus}`} role="status">
                <span className="task-status-indicator" />
                <span>{taskStatusLabel(taskStatus)}</span>
                {(busy || hasPendingInteraction) && (
                  <button
                    className="task-stop-button"
                      onClick={() => void cancelWebTask()}
                    type="button"
                  >
                      Cancel
                  </button>
                )}
              </div>
            )}
            {(voiceActive || voiceError) && (
              <div className={`voice-banner ${voiceError ? 'has-error' : ''}`}>
                <span className={voiceActive ? 'pulse-dot' : 'status-dot'} />
                <span>{voiceError || voiceStatus}</span>
                {voiceActive && (
                  <button onClick={() => void stopVoice()} type="button">
                    End voice chat
                  </button>
                )}
                {!voiceActive && voiceError && (
                  <button onClick={() => setVoiceError('')} type="button">
                    Dismiss
                  </button>
                )}
              </div>
            )}
            <form className="composer" onSubmit={(event) => void submitMessage(event)}>
              <textarea
                aria-label="Message Jarvis"
                disabled={busy || hasPendingInteraction}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
                placeholder="Message Jarvis..."
                rows={1}
                value={draft}
              />
              <div className="composer-actions">
                <span className="composer-hint">Enter to send · Shift + Enter for a new line</span>
                <div className="composer-buttons">
                  <button
                    aria-label={voiceActive ? 'Stop voice chat' : 'Start voice chat'}
                    className={`voice-button ${voiceActive ? 'recording' : ''}`}
                    disabled={
                      busy ||
                      hasPendingInteraction ||
                      voiceStatus === 'Stopping voice chat'
                    }
                    onClick={() => (voiceActive ? void stopVoice() : void startVoice())}
                    type="button"
                  >
                    {voiceActive ? '■' : '◖'}
                  </button>
                  <button
                    className="send-button"
                    disabled={!draft.trim() || busy || hasPendingInteraction}
                    type="submit"
                    aria-label="Send message"
                  >
                    ↑
                  </button>
                </div>
              </div>
            </form>
            <div className="privacy-note">
              AI responses can be inaccurate. Review website actions before relying on them.
            </div>
          </div>
        )}
      </section>

      {settingsOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSettingsOpen(false)
          }}
        >
          <section
            aria-labelledby="settings-title"
            aria-modal="true"
            className="settings-modal"
            role="dialog"
          >
            <button
              aria-label="Close settings"
              className="modal-close"
              onClick={() => setSettingsOpen(false)}
              type="button"
            >
              ×
            </button>
            <div className="modal-icon" data-settings-section="general">⚙</div>
            <div className="eyebrow">PREFERENCES</div>
            <h2 id="settings-title">Settings</h2>
            {settingsSection === 'general' && (
              <div className="jarvice-settings-host">
                <TestGemini onApiKeyStatusChange={setHasApiKey} />
              </div>
            )}
            {settingsSection !== 'general' && (
              <>
            <p className="modal-description">
              Connect Gemini to power text, voice, and browser automation.
            </p>
            <label className="field-label" htmlFor="gemini-key">
              Gemini API key
            </label>
            <input
              autoComplete="off"
              id="gemini-key"
              onChange={(event) => setApiKeyDraft(event.target.value)}
              placeholder={
                hasApiKey ? 'Saved securely · enter a new key to replace' : 'Paste your API key'
              }
              type="password"
              value={apiKeyDraft}
            />
            <div className="key-storage-note">
              <span>▣</span> Encrypted with Electron safeStorage. Never exposed to the UI.
            </div>
            <div className="email-monitor-settings credit-optimization-settings">
              <label className="email-monitor-toggle">
                <span>Credit Optimization Mode</span>
                <input
                  aria-label="Credit Optimization Mode"
                  checked={creditOptimizationEnabled}
                  disabled={creditOptimizationBusy}
                  onChange={(event) => void setCreditOptimizationMode(event.target.checked)}
                  type="checkbox"
                />
              </label>
              <p>
                When enabled, Jarvis filters, batches, and caches incoming message analysis to
                reduce Gemini calls.
              </p>
            </div>
            {settingsError && <div className="notice error-notice">{settingsError}</div>}
            {settingsNotice && <div className="notice success-notice">{settingsNotice}</div>}
            <div className="modal-actions">
              <button
                className="secondary-button"
                disabled={settingsBusy}
                onClick={() => void testConnection()}
                type="button"
              >
                {settingsBusy ? 'Please wait…' : 'Test connection'}
              </button>
              <button
                className="primary-button"
                disabled={settingsBusy || !apiKeyDraft.trim()}
                onClick={() => void saveApiKey()}
                type="button"
              >
                Save API key
              </button>
            </div>
            {hasApiKey && (
              <div className="configured-note">
                <span /> API key configured
              </div>
            )}
            <section aria-labelledby="gmail-settings-title" className="gmail-settings" data-settings-section="gmail">
              <div className="web-agent-heading">
                <div>
                  <div className="eyebrow">EMAIL INTEGRATION</div>
                  <h3 id="gmail-settings-title">Gmail</h3>
                </div>
              </div>
              <p>
                {gmailStatus === null
                  ? 'Checking connection…'
                  : gmailStatus.connected
                    ? `Connected (${gmailStatus.email})`
                    : 'Not Connected'}
              </p>
              <div className="modal-actions">
                {gmailStatus?.connected ? (
                  <button
                    className="secondary-button"
                    disabled={gmailBusy}
                    onClick={() => void disconnectGmail()}
                    type="button"
                  >
                    {gmailBusy ? 'Please wait…' : 'Disconnect Gmail'}
                  </button>
                ) : (
                  <button
                    className="primary-button"
                    disabled={gmailBusy || gmailStatus === null}
                    onClick={() => void connectGmail()}
                    type="button"
                  >
                    {gmailBusy ? 'Waiting for Google…' : 'Connect Gmail'}
                  </button>
                )}
              </div>
              <div className="email-monitor-settings">
                <label className="email-monitor-toggle">
                  <span>Auto Email Monitor</span>
                  <input
                    aria-label="Auto Email Monitor"
                    checked={emailMonitorState?.enabled ?? false}
                    disabled={
                      emailMonitorBusy || !gmailStatus?.connected || emailMonitorState === null
                    }
                    onChange={(event) => void setEmailMonitorEnabled(event.target.checked)}
                    type="checkbox"
                  />
                </label>
                <p className="email-monitor-status">
                  <span
                    className={`email-monitor-indicator${emailMonitorState?.enabled ? ' active' : ''}`}
                  />
                  {emailMonitorState?.enabled ? 'Monitoring Gmail' : 'Gmail monitoring is off'}
                  {emailMonitorState?.lastCheckedAt
                    ? ` · last checked: ${new Intl.DateTimeFormat(undefined, {
                        hour: 'numeric',
                        minute: '2-digit'
                      }).format(new Date(emailMonitorState.lastCheckedAt))}`
                    : ''}
                </p>
                {emailMonitorState?.error && (
                  <div className="notice error-notice">{emailMonitorState.error}</div>
                )}
              </div>
            </section>
            <section aria-labelledby="whatsapp-settings-title" className="whatsapp-settings" data-settings-section="whatsapp">
              <div className="web-agent-heading">
                <div>
                  <div className="eyebrow">MESSAGING INTEGRATION</div>
                  <h3 id="whatsapp-settings-title">WhatsApp</h3>
                </div>
              </div>
              <p>
                {whatsappStatus === null
                  ? 'Checking connection…'
                  : whatsappStatus.status === 'connected'
                    ? 'Connected'
                    : whatsappStatus.status === 'qr'
                      ? 'Scan the QR code in the Jarvis window.'
                      : whatsappStatus.status === 'connecting'
                        ? 'Opening WhatsApp…'
                        : whatsappStatus.error || 'Not connected'}
              </p>
              <div className="modal-actions">
                {whatsappStatus?.status === 'connected' ? (
                  <button
                    className="secondary-button"
                    disabled={whatsappBusy}
                    onClick={() => void disconnectWhatsApp()}
                    type="button"
                  >
                    {whatsappBusy ? 'Please wait…' : 'Disconnect WhatsApp'}
                  </button>
                ) : (
                  <button
                    className="primary-button"
                    disabled={
                      whatsappBusy ||
                      whatsappStatus === null ||
                      whatsappStatus.status === 'connecting' ||
                      whatsappStatus.status === 'qr'
                    }
                    onClick={() => void connectWhatsApp()}
                    type="button"
                  >
                    {whatsappBusy || whatsappStatus?.status === 'connecting'
                      ? 'Opening WhatsApp…'
                      : 'Connect WhatsApp'}
                  </button>
                )}
              </div>
              <div className="email-monitor-settings">
                <label className="email-monitor-toggle">
                  <span>Auto WhatsApp Monitor</span>
                  <input
                    aria-label="Auto WhatsApp Monitor"
                    checked={whatsappMonitorState?.enabled ?? false}
                    disabled={
                      whatsappMonitorBusy ||
                      whatsappStatus?.status !== 'connected' ||
                      !hasApiKey ||
                      whatsappMonitorState === null
                    }
                    onChange={(event) => void setWhatsAppMonitorEnabled(event.target.checked)}
                    type="checkbox"
                  />
                </label>
                <label className="email-monitor-toggle">
                  <span>Monitor WhatsApp groups</span>
                  <input
                    aria-label="Monitor WhatsApp groups"
                    checked={whatsappMonitorState?.groupsEnabled ?? false}
                    disabled={
                      whatsappMonitorBusy ||
                      whatsappMonitorState === null ||
                      (!whatsappMonitorState.groupsEnabled &&
                        (!whatsappMonitorState.enabled || !hasApiKey))
                    }
                    onChange={(event) =>
                      void setWhatsAppMonitorCategoryEnabled('groups', event.target.checked)
                    }
                    type="checkbox"
                  />
                </label>
                <label className="email-monitor-toggle">
                  <span>Monitor WhatsApp channels</span>
                  <input
                    aria-label="Monitor WhatsApp channels"
                    checked={whatsappMonitorState?.channelsEnabled ?? false}
                    disabled={
                      whatsappMonitorBusy ||
                      whatsappMonitorState === null ||
                      (!whatsappMonitorState.channelsEnabled &&
                        (!whatsappMonitorState.enabled || !hasApiKey))
                    }
                    onChange={(event) =>
                      void setWhatsAppMonitorCategoryEnabled('channels', event.target.checked)
                    }
                    type="checkbox"
                  />
                </label>
                <p className="whatsapp-monitor-note">
                  New messages and unread messages from monitored chats are sent to Gemini for
                  analysis and a reply draft. You can ignore, edit, or send each draft. Group and
                  channel monitoring is controlled separately above. Unsaved senders need your
                  confirmation before a reply is sent. Blocked senders and verification codes are
                  not sent to Gemini.
                </p>
                <p className="email-monitor-status">
                  <span
                    className={`email-monitor-indicator${whatsappMonitorState?.enabled ? ' active' : ''}`}
                  />
                  {whatsappMonitorState?.enabled
                    ? 'Monitoring WhatsApp'
                    : 'WhatsApp monitoring is off'}
                </p>
                {whatsappMonitorState?.error && (
                  <div className="notice error-notice">{whatsappMonitorState.error}</div>
                )}
                {whatsappStatus?.error && (
                  <div className="notice error-notice">{whatsappStatus.error}</div>
                )}
              </div>
            </section>
            <section aria-labelledby="web-agent-title" className="web-agent-settings" data-settings-section="web-agent">
              <div className="web-agent-heading">
                <div>
                  <div className="eyebrow">BROWSER AUTOMATION</div>
                  <h3 id="web-agent-title">Jarvis Web Agent</h3>
                </div>
                <span className={`automation-indicator ${webAgentStatus}`} />
              </div>
              <label className="field-label browser-choice-label" htmlFor="web-agent-browser">
                Preferred Browser for Web Agent
              </label>
              <select
                id="web-agent-browser"
                onChange={(event) => {
                  const browser = event.target.value
                  if (browser === 'edge' || browser === 'chrome') {
                    void changePreferredBrowser(browser)
                  }
                }}
                value={preferredBrowser}
                disabled={webAgentBusy || webAgentStatus === 'working'}
              >
                <option disabled={!availableBrowsers.edge} value="edge">
                  Microsoft Edge{availableBrowsers.edge ? ' (recommended)' : ' (not installed)'}
                </option>
                <option disabled={!availableBrowsers.chrome} value="chrome">
                  Google Chrome{availableBrowsers.chrome ? '' : ' (not installed)'}
                </option>
              </select>
              <p>{webAgentStatusText(webAgentStatus, preferredBrowser)}</p>
              <p className="browser-setup-note">
                To load the bundled extension, open <code>chrome://extensions</code> in Chrome or{' '}
                <code>edge://extensions</code> in Edge. Enable Developer Mode, choose Load unpacked,
                and select the <code>nanobrowser-extension</code> folder inside the Jarvis installation's
                <code> resources</code> folder.
              </p>
              <button
                className="secondary-button"
                onClick={() => void openBundledExtensionFolder()}
                type="button"
              >
                Open bundled extension folder
              </button>
              {preferredBrowser === 'edge' && (
                <p className="browser-setup-note">
                  Edge requires Developer Mode for this locally loaded extension. Installing without
                  Developer Mode requires publishing Jarvis Web Agent to Microsoft Edge Add-ons.
                </p>
              )}
              {preferredBrowser === 'chrome' && (
                <div className="browser-setup-note chrome-setup">
                  <button
                    className="secondary-button"
                    disabled={!availableBrowsers.chrome}
                    onClick={() => void openBrowserExtensionsPage()}
                    type="button"
                  >
                    Open Chrome Extensions
                  </button>
                </div>
              )}
              <button
                className="primary-button web-agent-button"
                disabled={
                  webAgentBusy ||
                  webAgentStatus === 'connecting' ||
                  webAgentStatus === 'working' ||
                  !availableBrowsers[preferredBrowser]
                }
                onClick={() => void enableWebAgent()}
                type="button"
              >
                {webAgentBusy || webAgentStatus === 'connecting' ? (
                  <>
                    <span aria-hidden="true" className="web-agent-spinner" />
                    {preferredBrowser === 'edge'
                      ? 'Waiting for Edge extension…'
                      : 'Waiting for Chrome setup…'}
                  </>
                ) : (
                  'Install / Enable Jarvis Web Agent'
                )}
              </button>
              <div aria-live="polite">
                {webAgentError && <div className="notice error-notice">{webAgentError}</div>}
                {webAgentNotice && <div className="notice success-notice">{webAgentNotice}</div>}
              </div>
            </section>
              </>
            )}
          </section>
        </div>
      )}
      {automationDialog && (
        <div className="modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setAutomationDialog(null)
        }}>
          <section aria-modal="true" className="settings-modal" role="dialog">
            <button aria-label="Close" className="modal-close" onClick={() => setAutomationDialog(null)} type="button">×</button>
            {automationDialog === 'gmail' && (
              <div data-settings-section="gmail">
                <div className="eyebrow">EMAIL INTEGRATION</div>
                <h2>Gmail</h2>
                <p>{gmailStatus?.connected ? `Connected (${gmailStatus.email})` : 'Not connected'}</p>
                <div className="modal-actions">
                  {gmailStatus?.connected ? (
                    <button className="secondary-button" disabled={gmailBusy} onClick={() => void disconnectGmail()} type="button">Disconnect Gmail</button>
                  ) : (
                    <button className="primary-button" disabled={gmailBusy} onClick={() => void connectGmail()} type="button">Connect Gmail</button>
                  )}
                </div>
                <label className="email-monitor-toggle">
                  <span>Auto Email Monitor</span>
                  <input
                    checked={emailMonitorState?.enabled ?? false}
                    disabled={emailMonitorBusy || !gmailStatus?.connected}
                    onChange={(event) => void setEmailMonitorEnabled(event.target.checked)}
                    type="checkbox"
                  />
                </label>
              </div>
            )}
            {automationDialog === 'whatsapp' && (
              <div data-settings-section="whatsapp">
                <div className="eyebrow">MESSAGING INTEGRATION</div>
                <h2>WhatsApp</h2>
                <p>{whatsappStatus?.status === 'connected' ? 'Connected' : whatsappStatus?.error || 'Not connected'}</p>
                <div className="modal-actions">
                  {whatsappStatus?.status === 'connected' ? (
                    <>
                      <button className="secondary-button" onClick={() => void showWhatsAppWindow()} type="button">Show WhatsApp</button>
                      <button className="secondary-button" onClick={() => void disconnectWhatsApp()} type="button">Disconnect</button>
                    </>
                  ) : (
                    <button className="primary-button" onClick={() => void connectWhatsApp()} type="button">Connect WhatsApp</button>
                  )}
                </div>
                <label className="email-monitor-toggle">
                  <span>Auto WhatsApp Monitor</span>
                  <input
                    checked={whatsappMonitorState?.enabled ?? false}
                    disabled={whatsappMonitorBusy || whatsappStatus?.status !== 'connected'}
                    onChange={(event) => void setWhatsAppMonitorEnabled(event.target.checked)}
                    type="checkbox"
                  />
                </label>
              </div>
            )}
            {automationDialog === 'web-agent' && (
              <div data-settings-section="web-agent">
                <div className="eyebrow">BROWSER AUTOMATION</div>
                <h2>Jarvis Web Agent</h2>
                <p>{webAgentStatusText(webAgentStatus, preferredBrowser)}</p>
                <label className="field-label" htmlFor="automation-web-agent-browser">Preferred Browser</label>
                <select
                  id="automation-web-agent-browser"
                  onChange={(event) => {
                    if (event.target.value === 'edge' || event.target.value === 'chrome') void changePreferredBrowser(event.target.value)
                  }}
                  value={preferredBrowser}
                >
                  <option value="edge">Microsoft Edge</option>
                  <option value="chrome">Google Chrome</option>
                </select>
                <div className="modal-actions">
                  <button className="secondary-button" onClick={() => void openBrowserExtensionsPage()} type="button">Open Extensions</button>
                  <button className="primary-button" disabled={!availableBrowsers[preferredBrowser]} onClick={() => void enableWebAgent()} type="button">Enable Web Agent</button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  )
}

export default App
