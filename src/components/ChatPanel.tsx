import { formatDateTime, nowMillis } from '../../lib/date'
import { useState, useEffect, useRef, useCallback } from 'react'
import InteractiveTerminal from './InteractiveTerminal'
import './ChatPanel.css'

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  citations?: { title: string; uri: string }[]
}

interface DownloadProgress {
  id: string
  state: 'downloading' | 'complete' | 'cancelled' | 'error'
  received: number
  total?: number
  percent?: number
  cancellable?: boolean
  error?: string
  path?: string
  title?: string
  totalMB?: string
  receivedMB?: string
  speedMB?: string | null
  type?: 'video' | 'audio' | 'file'
  timestamp?: number
}

interface DesktopTaskProgress {
  taskId: string
  status: 'started' | 'running' | 'step' | 'restored'
  toolName?: string
  message: string
  request?: string
  employeeDone?: boolean
  employeeError?: boolean
  codePreview?: {
    filePath: string
    content: string
    truncated: boolean
  }
}

interface EccLiveActivity {
  taskId: string
  request: string
  message: string
  isActive: boolean
  isCancelling: boolean
  isFailed: boolean
  isCancelled: boolean
  entries: Array<{ message: string; codePreview?: DesktopTaskProgress['codePreview'] }>
  codePreview?: DesktopTaskProgress['codePreview']
}

interface AgentStateUpdate {
  id: string
  name: string
  role: string
  status: 'idle' | 'working' | 'cancelling' | 'done' | 'error' | 'cancelled'
  currentTask: string | null
  progress: number
  taskId: string | null
  message: string
  updatedAt: number
}

type VisionSource = 'screen' | 'camera'
const MAX_VISION_FRAME_BASE64_LENGTH = 1_000_000

function encodeVisionFrame(video: HTMLVideoElement): string {
  if (!video.videoWidth || !video.videoHeight) throw new Error('No video frame is available yet.')

  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight)
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare a frame for vision.')

  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const imageData = canvas.toDataURL('image/jpeg', 0.6).slice('data:image/jpeg;base64,'.length)
  if (!imageData || imageData.length > MAX_VISION_FRAME_BASE64_LENGTH) {
    throw new Error('The captured frame is too large to send safely.')
  }
  return imageData
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ HELPERS
// ══════════════════════════════════════════════════════════════════════════
function isImageUrl(url: string): boolean {
  if (/\.(jpg|jpeg|png|gif|webp|bmp|svg)(\?|$|#)/i.test(url)) return true
  if (url.includes('encrypted-tbn') || url.includes('gstatic.com/images')) return true
  if (url.includes('pexels.com') || url.includes('unsplash.com') || url.includes('pixabay.com')) return true
  return false
}

function isGoogleRedirect(url: string): boolean {
  return url.includes('google.com/goto') || url.includes('google.com/url')
}

function renderContent(content: string) {
  const urlRegex = /(https?:\/\/[^\s)\]]+)/g
  const parts: (string | { url: string; text?: string })[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  const markdownLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g

  if (markdownLinkRegex.test(content)) {
    let mdMatch: RegExpExecArray | null
    const mdRegex = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g
    let mdLastIndex = 0
    while ((mdMatch = mdRegex.exec(content)) !== null) {
      if (mdMatch.index > mdLastIndex) {
        parts.push(content.slice(mdLastIndex, mdMatch.index))
      }
      parts.push({ url: mdMatch[2], text: mdMatch[1] })
      mdLastIndex = mdMatch.index + mdMatch[0].length
    }
    if (mdLastIndex < content.length) {
      parts.push(content.slice(mdLastIndex))
    }
  } else {
    while ((match = urlRegex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        parts.push(content.slice(lastIndex, match.index))
      }
      parts.push({ url: match[1] })
      lastIndex = match.index + match[1].length
    }
    if (lastIndex < content.length) {
      parts.push(content.slice(lastIndex))
    }
  }

  return parts.map((part, i) => {
    if (typeof part === 'string') {
      const boldParts = part.split(/(\*\*[^*]+\*\*)/g)
      return (
        <span key={i}>
          {boldParts.map((bp, bi) => {
            if (bp.startsWith('**') && bp.endsWith('**')) {
              return <strong key={bi}>{bp.slice(2, -2)}</strong>
            }
            return <span key={bi}>{bp}</span>
          })}
        </span>
      )
    }

    const url = part.url
    const displayText = part.text || url

    if (isImageUrl(url) && !isGoogleRedirect(url)) {
      return (
        <div key={i} className="chat-image-preview">
          <a href={url} target="_blank" rel="noopener noreferrer" className="chat-image-link">
            <img
              src={url}
              alt="Preview"
              referrerPolicy="no-referrer" 
              className="chat-image"
              onError={(e) => {
                const img = e.target as HTMLImageElement
                img.style.display = 'none'
                const parent = img.parentElement
                if (parent && !parent.querySelector('.img-error')) {
                  const err = document.createElement('div')
                  err.className = 'img-error'
                  err.style.cssText = 'color:#888;font-size:12px;padding:8px'
                  err.textContent = '⚠️ Preview load nahi hui — click karke dekhein'
                  parent.appendChild(err)
                }
              }}
            />
          </a>
          <div className="chat-image-actions">
            <a href={url} target="_blank" rel="noopener noreferrer" className="chat-image-open">
              🔗 Open
            </a>
          </div>
        </div>
      )
    }

    return (
      <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="chat-link">
        {displayText}
      </a>
    )
  })
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ MAIN COMPONENT
// ══════════════════════════════════════════════════════════════════════════
export default function ChatPanel() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [assistantName, setAssistantName] = useState('JARVIS')
  const [userName, setUserName] = useState('')
  const [lastTools, setLastTools] = useState<string[]>([])
  const [desktopTaskProgress, setDesktopTaskProgress] = useState<DesktopTaskProgress[]>([])
  const [elevationFailure, setElevationFailure] = useState<{ message: string; detail: string } | null>(null)
  const [adminRestarting, setAdminRestarting] = useState(false)
  const [adminRestartError, setAdminRestartError] = useState('')
  const [aiTerminalVisible, setAiTerminalVisible] = useState(false)
  const [aiTerminalError, setAiTerminalError] = useState('')
  const [eccLiveActivity, setEccLiveActivity] = useState<EccLiveActivity | null>(null)
  const [showEccDetails, setShowEccDetails] = useState(false)
  const [ttsEnabled, setTtsEnabled] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [voiceChatStatus, setVoiceChatStatus] = useState<'idle' | 'connecting' | 'listening' | 'speaking' | 'fallback'>('idle')
  const [voiceChatError, setVoiceChatError] = useState('')
  const [visionSource, setVisionSource] = useState<VisionSource | null>(null)
  const [visionStream, setVisionStream] = useState<MediaStream | null>(null)
  const [screenPreviewImage, setScreenPreviewImage] = useState<string | null>(null)
  const [visionRequestSource, setVisionRequestSource] = useState<VisionSource | null>(null)
  const [screenVisionAllowed, setScreenVisionAllowed] = useState(false)
  const [cameraVisionAllowed, setCameraVisionAllowed] = useState(false)
  const [aiVisionRequests, setAiVisionRequests] = useState<Array<{ requestId: string; source: VisionSource }>>([])
  const [lastAiVisionCapture, setLastAiVisionCapture] = useState<{
    source: VisionSource
    data: string
    frameCount: number
  } | null>(null)
  const [visionError, setVisionError] = useState('')
  const [chatVisionImage, setChatVisionImage] = useState<{ source: VisionSource; data: string } | null>(null)
  const [snapshotRequestSource, setSnapshotRequestSource] = useState<VisionSource | null>(null)
  
  const [downloadHistory, setDownloadHistory] = useState<DownloadProgress[]>([])
  const [activeDownloads, setActiveDownloads] = useState<DownloadProgress[]>([])
  
  // ✅ History Modal State
  const [showHistory, setShowHistory] = useState(false)

  const bottomRef = useRef<HTMLDivElement>(null)
  const voicesRef = useRef<SpeechSynthesisVoice[]>([])
  const pendingDisplayAcknowledgment = useRef<{ id: string; message: ChatMessage } | null>(null)
  const lastAcknowledgment = useRef<ChatMessage | null>(null)
  const voiceStreamRef = useRef<MediaStream | null>(null)
  const voiceContextRef = useRef<AudioContext | null>(null)
  const voiceProcessorRef = useRef<ScriptProcessorNode | null>(null)
  const voiceSourcesRef = useRef(new Set<AudioBufferSourceNode>())
  const nextPlaybackTimeRef = useRef(0)
  const voiceStartingRef = useRef(false)
  const voiceChatStatusRef = useRef(voiceChatStatus)
  voiceChatStatusRef.current = voiceChatStatus
  const screenVisionAllowedRef = useRef(screenVisionAllowed)
  screenVisionAllowedRef.current = screenVisionAllowed
  const cameraVisionAllowedRef = useRef(cameraVisionAllowed)
  cameraVisionAllowedRef.current = cameraVisionAllowed
  const visionStreamRef = useRef<MediaStream | null>(null)
  const visionRequestSourceRef = useRef<VisionSource | null>(null)
  const visionRequestGenerationRef = useRef(0)
  const snapshotRequestSourceRef = useRef<VisionSource | null>(null)
  const snapshotRequestGenerationRef = useRef(0)
  const visionPreviewRef = useRef<HTMLVideoElement>(null)
  const visionFrameSendingRef = useRef(false)
  const screenFrameSendingRef = useRef(false)
  const screenCaptureActiveRef = useRef(false)

  useEffect(() => window.jarvis.onDesktopTaskProgress((progress) => {
    if (!progress.codePreview) {
      setDesktopTaskProgress((current) =>
        progress.status === 'started' ? [progress] : [...current, progress],
      )
    }
    if (progress.toolName === 'delegate_to_ecc') {
      setEccLiveActivity((current) => {
        const sameTask = current?.taskId === progress.taskId
        const codePreview = progress.codePreview ?? (sameTask ? current.codePreview : undefined)
        const entries = [
          ...(sameTask ? current.entries : []),
          { message: progress.message, codePreview: progress.codePreview },
        ].slice(-100)
        return {
          taskId: progress.taskId,
          request: progress.request || (sameTask ? current.request : ''),
          message: progress.message,
          isActive: progress.employeeDone !== true,
          isCancelling: false,
          isFailed: progress.employeeError === true,
          isCancelled: false,
          entries,
          codePreview,
        }
      })
    }
  }), [])

  useEffect(() => {
    let active = true
    void window.jarvis.getAiTerminalState()
      .then((state) => {
        if (!active) return
        setAiTerminalVisible(state.visible)
      })
      .catch((error: unknown) => {
        console.error('[AI terminal] Could not load terminal state:', error)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => window.jarvis.onElevationFailure((failure) => {
    setElevationFailure(failure)
    setAdminRestartError('')
  }), [])

  useEffect(() => {
    let latestUpdateAt = 0
    let latestTaskId: string | null = null
    const applyAgentState = (state: AgentStateUpdate) => {
      if (state.id !== 'ecc' || !state.taskId || state.updatedAt < latestUpdateAt) return
      const taskId = state.taskId
      latestUpdateAt = state.updatedAt
      latestTaskId = taskId
      setEccLiveActivity((current) => {
        const sameTask = current?.taskId === taskId
        const message = state.status === 'working'
          ? `${state.message} (${state.progress}%)`
          : state.message
        const entries = sameTask && current.entries[current.entries.length - 1]?.message === message
          ? current.entries
          : [...(sameTask ? current.entries : []), { message }].slice(-100)
        return {
          taskId,
          request: state.currentTask || current?.request || '',
          message,
          isActive: state.status === 'working' || state.status === 'cancelling',
          isCancelling: state.status === 'cancelling',
          isFailed: state.status === 'error',
          isCancelled: state.status === 'cancelled',
          entries,
          codePreview: sameTask ? current.codePreview : undefined,
        }
      })
    }

    const unsubscribeState = window.jarvis.onAgentStateUpdate(applyAgentState)
    const unsubscribeCompletion = window.jarvis.onAgentTaskCompleted(({ state }) => applyAgentState(state))
    const unsubscribeSystemEvent = window.jarvis.onSystemAgentCompleted((event) => {
      if (event.agentId !== 'ecc') return
      setEccLiveActivity((current) => {
        if (!current || current.taskId !== latestTaskId) return current
        return { ...current, message: event.message }
      })
    })
    void window.jarvis.getAgentStates()
      .then((states) => states.forEach(applyAgentState))
      .catch((error: unknown) => {
        console.error('[ECC] Could not load current agent states:', error)
      })

    return () => {
      unsubscribeState()
      unsubscribeCompletion()
      unsubscribeSystemEvent()
    }
  }, [])

  const stopVisionCapture = useCallback(() => {
    visionRequestGenerationRef.current += 1
    visionRequestSourceRef.current = null
    if (screenCaptureActiveRef.current) {
      screenCaptureActiveRef.current = false
      void window.jarvis.stopScreenCapture().catch((error: unknown) => {
        console.error('[Screen capture] Could not stop screen capture:', error)
      })
    }
    const stream = visionStreamRef.current
    visionStreamRef.current = null
    stream?.getTracks().forEach((track) => track.stop())
    setVisionStream(null)
    setScreenPreviewImage(null)
    setVisionSource(null)
    setVisionRequestSource(null)
  }, [])

  const stopVoiceMicrophone = useCallback(() => {
    voiceProcessorRef.current?.disconnect()
    voiceProcessorRef.current = null
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
    voiceStreamRef.current = null
  }, [])

  const stopVoicePlayback = useCallback(() => {
    voiceSourcesRef.current.forEach((source) => source.stop())
    voiceSourcesRef.current.clear()
    nextPlaybackTimeRef.current = voiceContextRef.current?.currentTime || 0
  }, [])

  const captureGeminiVisionRequest = useCallback(async (
    request: { requestId: string; source: VisionSource },
  ) => {
    const { requestId, source } = request
    const permissionEnabled = source === 'screen' ? screenVisionAllowedRef.current : cameraVisionAllowedRef.current
    if (!permissionEnabled) {
      try {
        await window.jarvis.resolveVisionRequest(requestId, source, undefined, `${source} access is turned off.`)
      } catch (error) {
        console.error('[Vision] Could not reject a disabled vision request:', error)
      }
      return
    }

    setAiVisionRequests((current) => [...current, request])
    let stream: MediaStream | null = null
    let video: HTMLVideoElement | null = null
    try {
      if (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking') {
        throw new Error('Live Chat is not active.')
      }

      if (source === 'camera' && visionStreamRef.current && visionPreviewRef.current && visionPreviewRef.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        video = visionPreviewRef.current
      } else if (source === 'camera') {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { frameRate: { ideal: 5, max: 10 }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        })
        if (!cameraVisionAllowedRef.current) throw new Error('Camera access was turned off.')

        const cameraVideo = document.createElement('video')
        video = cameraVideo
        cameraVideo.muted = true
        cameraVideo.playsInline = true
        cameraVideo.srcObject = stream
        const frameReady = cameraVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
          ? Promise.resolve()
          : new Promise<void>((resolve, reject) => {
              const timeout = window.setTimeout(() => reject(new Error('Timed out waiting for a camera frame.')), 10_000)
              cameraVideo.addEventListener('loadeddata', () => {
                window.clearTimeout(timeout)
                resolve()
              }, { once: true })
              cameraVideo.addEventListener('error', () => {
                window.clearTimeout(timeout)
                reject(new Error('Could not read a frame from the camera.'))
              }, { once: true })
            })
        await cameraVideo.play()
        await frameReady
      }

      const frames: string[] = []
      for (let index = 0; index < 3; index++) {
        if (index > 0) await new Promise((resolve) => window.setTimeout(resolve, 1000))
        const stillAllowed = source === 'screen' ? screenVisionAllowedRef.current : cameraVisionAllowedRef.current
        if (!stillAllowed) throw new Error(`${source} access was turned off.`)

        const data = source === 'screen'
          ? await window.jarvis.getScreenCaptureFrame()
          : video ? encodeVisionFrame(video) : ''
        if (!data) throw new Error(`Could not capture a fresh ${source} frame.`)
        if (!(source === 'screen' ? screenVisionAllowedRef.current : cameraVisionAllowedRef.current)) {
          throw new Error(`${source} access was turned off.`)
        }
        frames.push(data)
      }

      if (!(source === 'screen' ? screenVisionAllowedRef.current : cameraVisionAllowedRef.current)) {
        throw new Error(`${source} access was turned off.`)
      }
      const resolved = await window.jarvis.resolveVisionRequest(requestId, source, frames)
      if (!resolved) throw new Error('Gemini is no longer waiting for this frame.')
      setLastAiVisionCapture({ source, data: frames[frames.length - 1], frameCount: frames.length })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setVisionError(message)
      try {
        await window.jarvis.resolveVisionRequest(requestId, source, undefined, message)
      } catch (responseError) {
        console.error('[Vision] Could not return the capture error to Gemini:', responseError)
      }
    } finally {
      stream?.getTracks().forEach((track) => track.stop())
      if (stream && video) {
        video.pause()
        video.srcObject = null
      }
      setAiVisionRequests((current) => current.filter((item) => item.requestId !== requestId))
    }
  }, [])

  const disableVisionPermissions = useCallback(() => {
    screenVisionAllowedRef.current = false
    cameraVisionAllowedRef.current = false
    setScreenVisionAllowed(false)
    setCameraVisionAllowed(false)
    setAiVisionRequests([])
    setLastAiVisionCapture(null)
    void Promise.all([
      window.jarvis.setVisionPermission('screen', false),
      window.jarvis.setVisionPermission('camera', false),
      window.jarvis.stopScreenCapture(),
    ]).catch((error: unknown) => {
      console.error('[Vision] Could not fully revoke vision access:', error)
    })
  }, [])

  const toggleVisionPermission = useCallback(async (source: VisionSource) => {
    if (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking') {
      setVisionError('Start Live Chat before enabling Gemini vision access.')
      return
    }

    const currentlyAllowed = source === 'screen' ? screenVisionAllowedRef.current : cameraVisionAllowedRef.current
    const enabled = !currentlyAllowed
    setVisionError('')
    if (source === 'screen') setVisionRequestSource(enabled ? 'screen' : null)

    if (!enabled) {
      if (source === 'screen') {
        screenVisionAllowedRef.current = false
        setScreenVisionAllowed(false)
      } else {
        cameraVisionAllowedRef.current = false
        setCameraVisionAllowed(false)
      }
      setLastAiVisionCapture((capture) => capture?.source === source ? null : capture)
      try {
        await window.jarvis.setVisionPermission(source, false)
        if (source === 'screen') await window.jarvis.stopScreenCapture()
        if (visionSource === source) stopVisionCapture()
      } catch (error) {
        setVisionError(error instanceof Error ? error.message : String(error))
      } finally {
        if (source === 'screen') setVisionRequestSource(null)
      }
      return
    }

    try {
      if (source === 'screen') {
        const selectedSource = await window.jarvis.getScreenSource(true)
        if (!selectedSource) {
          await window.jarvis.stopScreenCapture()
          return
        }
        if (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking') {
          await window.jarvis.stopScreenCapture()
          return
        }
      }

      if (source === 'screen') {
        screenVisionAllowedRef.current = true
        setScreenVisionAllowed(true)
      } else {
        cameraVisionAllowedRef.current = true
        setCameraVisionAllowed(true)
      }
      await window.jarvis.setVisionPermission(source, true)
    } catch (error) {
      if (source === 'screen') {
        screenVisionAllowedRef.current = false
        setScreenVisionAllowed(false)
        await window.jarvis.stopScreenCapture()
      } else {
        cameraVisionAllowedRef.current = false
        setCameraVisionAllowed(false)
      }
      setVisionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (source === 'screen') setVisionRequestSource(null)
    }
  }, [stopVisionCapture, visionSource])

  const stopVoiceAudio = useCallback(() => {
    stopVoiceMicrophone()
    stopVoicePlayback()
    const context = voiceContextRef.current
    voiceContextRef.current = null
    if (context && context.state !== 'closed') void context.close()
  }, [stopVoiceMicrophone, stopVoicePlayback])

  const startVoiceAudio = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 16_000,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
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
        if (voiceChatStatusRef.current !== 'listening') {
          window.jarvis.sendVoiceAudio(new ArrayBuffer(event.inputBuffer.getChannelData(0).length * 2))
          return
        }
        const samples = event.inputBuffer.getChannelData(0)
        const pcmBuffer = new ArrayBuffer(samples.length * 2)
        const pcm = new DataView(pcmBuffer)
        for (let index = 0; index < samples.length; index++) {
          const sample = Math.max(-1, Math.min(1, samples[index]))
          pcm.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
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

  useEffect(() => {
    if (!visionStream || !visionSource) return

    const preview = visionPreviewRef.current
    if (!preview) return
    preview.srcObject = visionStream
    let active = true
    let interval: number | null = null

    const captureFrame = async () => {
      if (!active || visionFrameSendingRef.current || preview.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return

      let imageData: string
      try {
        imageData = encodeVisionFrame(preview)
      } catch (error) {
        setVisionError(error instanceof Error ? error.message : String(error))
        stopVisionCapture()
        return
      }

      visionFrameSendingRef.current = true
      try {
        await window.jarvis.sendVisionFrame(visionSource, imageData)
      } catch (error) {
        if (active) {
          setVisionError(error instanceof Error ? error.message : String(error))
          stopVisionCapture()
        }
      } finally {
        visionFrameSendingRef.current = false
      }
    }

    void preview.play().then(() => {
      if (!active) return
      void captureFrame()
      interval = window.setInterval(() => { void captureFrame() }, 1000)
    }).catch((error: unknown) => {
      if (!active) return
      setVisionError(error instanceof Error ? error.message : String(error))
      stopVisionCapture()
    })

    return () => {
      active = false
      if (interval !== null) window.clearInterval(interval)
      if (preview.srcObject === visionStream) preview.srcObject = null
    }
  }, [stopVisionCapture, visionSource, visionStream])

  useEffect(() => {
    if (visionSource !== 'screen' || !screenCaptureActiveRef.current) return

    let active = true
    let interval: number | null = null
    const captureFrame = async () => {
      if (!active || screenFrameSendingRef.current) return
      screenFrameSendingRef.current = true
      try {
        const imageData = await window.jarvis.getScreenCaptureFrame()
        if (!active || !screenCaptureActiveRef.current) return
        setScreenPreviewImage(imageData)
        await window.jarvis.sendVisionFrame('screen', imageData)
      } catch (error) {
        if (active) {
          setVisionError(error instanceof Error ? error.message : String(error))
          stopVisionCapture()
        }
      } finally {
        screenFrameSendingRef.current = false
      }
    }

    void captureFrame()
    interval = window.setInterval(() => { void captureFrame() }, 1000)
    return () => {
      active = false
      if (interval !== null) window.clearInterval(interval)
    }
  }, [stopVisionCapture, visionSource])

  const playVoiceAudio = useCallback((base64: string, sampleRate: number) => {
    const context = voiceContextRef.current
    if (!context || context.state === 'closed') return
    if (context.state === 'suspended') void context.resume()
    const binary = window.atob(base64)
    const sampleCount = Math.floor(binary.length / 2)
    const audio = context.createBuffer(1, sampleCount, sampleRate)
    const output = audio.getChannelData(0)
    for (let index = 0; index < sampleCount; index++) {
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

  useEffect(() => {
    window.jarvis.getAssistantName().then(setAssistantName)
    window.jarvis.getUserName().then(setUserName)
    const unsubscribeChatHistory = window.jarvis.onChatHistoryRestored(setMessages)
    window.jarvis.chatHistory().then(setMessages)
    window.jarvis.getTtsInTextChat().then(setTtsEnabled)

    // ✅ Load History on start
    window.jarvis.getDownloadHistory?.().then((history: any) => {
      if (history && history.length > 0) setDownloadHistory(history)
    })
    return unsubscribeChatHistory
  }, [])

  useEffect(() => {
    const unsubscribe = window.jarvis.onVoiceChatEvent((event) => {
      if (event.type === 'status') {
        voiceChatStatusRef.current = event.status
        setVoiceChatStatus(event.status)
        if (event.status === 'fallback' || event.status === 'idle') {
          stopVisionCapture()
          disableVisionPermissions()
        }
        if (event.status === 'fallback') stopVoiceMicrophone()
        if (event.status === 'idle') stopVoiceAudio()
      } else if (event.type === 'transcription') {
        setMessages((current) => [...current, {
          role: event.role,
          content: event.text,
          timestamp: nowMillis(),
        }])
      } else if (event.type === 'audio') {
        try {
          playVoiceAudio(event.data, event.sampleRate)
        } catch (error) {
          setVoiceChatError(error instanceof Error ? error.message : String(error))
          stopVoiceAudio()
          void window.jarvis.chatStopVoice()
        }
      } else if (event.type === 'vision-request') {
        void captureGeminiVisionRequest(event)
      } else if (event.type === 'interrupt') {
        stopVoicePlayback()
      } else {
        setVoiceChatError(event.message)
        voiceChatStatusRef.current = 'idle'
        setVoiceChatStatus('idle')
        stopVisionCapture()
        disableVisionPermissions()
        stopVoiceAudio()
      }
    })
    return () => {
      unsubscribe()
      stopVisionCapture()
      snapshotRequestGenerationRef.current += 1
      snapshotRequestSourceRef.current = null
      stopVoiceAudio()
      void window.jarvis.chatStopVoice()
    }
  }, [
    captureGeminiVisionRequest,
    disableVisionPermissions,
    playVoiceAudio,
    stopVoiceAudio,
    stopVoiceMicrophone,
    stopVoicePlayback,
    stopVisionCapture,
  ])

  // ✅ Download Progress Listener
  useEffect(() => {
    const subscribeToDownloadProgress = window.jarvis.onDownloadProgress
    if (typeof subscribeToDownloadProgress !== 'function') return

    return subscribeToDownloadProgress((progress) => {
      if (progress.state === 'downloading') {
        setActiveDownloads((current) => {
          const exists = current.find((item) => item.id === progress.id)
          if (exists) return current.map((item) => item.id === progress.id ? progress : item)
          return [...current, progress]
        })
      } else {
        setActiveDownloads((current) => current.filter((item) => item.id !== progress.id))
        
        setDownloadHistory((current) => {
          const exists = current.some((item) => item.id === progress.id)
          let newHistory = []
          if (!exists) {
            newHistory = [progress, ...current].slice(0, 100)
          } else {
            newHistory = current.map((item) => item.id === progress.id ? progress : item)
          }
          // ✅ Save to disk
          window.jarvis.saveDownloadHistory?.(newHistory)
          return newHistory
        })
      }
    })
  }, [])

  useEffect(() => {
    const loadVoices = () => { voicesRef.current = window.speechSynthesis.getVoices() }
    loadVoices()
    window.speechSynthesis.onvoiceschanged = loadVoices
    return () => { window.speechSynthesis.onvoiceschanged = null }
  }, [])

  useEffect(() => {
    if (!window.jarvis.onReminderFired) return
    const unsub = window.jarvis.onReminderFired((data) => {
      const reminderMsg: ChatMessage = { role: 'assistant', content: `⏰ REMINDER: ${data.text}`, timestamp: nowMillis() }
      setMessages((prev) => [...prev, reminderMsg])
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    if (!window.jarvis.onSystemAlert) return
    const unsub = window.jarvis.onSystemAlert((data) => {
      const alertMsg: ChatMessage = { role: 'assistant', content: `⚠️ ${data.message}`, timestamp: nowMillis() }
      setMessages((prev) => [...prev, alertMsg])
    })
    return () => unsub()
  }, [])

  useEffect(() => {
    return window.jarvis.onChatAcknowledgment(({ id, text, requiresPlayback }) => {
      if (requiresPlayback) return
      const message: ChatMessage = { role: 'assistant', content: text, timestamp: nowMillis() }
      pendingDisplayAcknowledgment.current = { id, message }
      lastAcknowledgment.current = message
      setMessages((previous) => [...previous, message])
    })
  }, [])

  useEffect(() => {
    const pending = pendingDisplayAcknowledgment.current
    if (!pending) return
    pendingDisplayAcknowledgment.current = null
    window.jarvis.chatAcknowledgmentPlayed(pending.id)
  }, [messages])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading, activeDownloads, desktopTaskProgress])

  const detectLanguage = (text: string): 'ur' | 'en' => {
    const urduRegex = /[\u0600-\u06FF]/
    if (urduRegex.test(text)) return 'ur'
    const romanUrduWords = ['kya', 'kaise', 'kaisa', 'kaisi', 'haal', 'hai', 'hain', 'mujhe', 'tum', 'aap', 'mera', 'meri', 'tera', 'teri', 'uska', 'uski', 'nahi', 'haan', 'ji', 'bhai', 'yaar', 'acha', 'theek', 'salam', 'khuda', 'hafiz', 'shukriya', 'kro', 'karo', 'batao', 'bata', 'raha', 'rahi', 'kar']
    const lower = text.toLowerCase()
    const words = lower.split(/\s+/)
    const matches = words.filter((w) => romanUrduWords.includes(w)).length
    if (matches >= 2) return 'ur'
    return 'en'
  }

  const speakText = (text: string) => {
    if (!text.trim()) return
    if (!window.speechSynthesis) return
    setSpeaking(true)
    window.speechSynthesis.cancel()
    const lang = detectLanguage(text)
    const voices = voicesRef.current.length > 0 ? voicesRef.current : window.speechSynthesis.getVoices()
    let voice: SpeechSynthesisVoice | null = null
    if (lang === 'ur') {
      voice = voices.find((v) => v.lang.startsWith('ur')) || voices.find((v) => v.lang.startsWith('hi')) || voices.find((v) => v.lang === 'en-IN') || null
    }
    if (!voice) {
      voice = voices.find((v) => v.lang === 'en-US' || v.lang === 'en-GB' || v.lang.startsWith('en')) || voices[0] || null
    }
    const utterance = new SpeechSynthesisUtterance(text)
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang } 
    else { utterance.lang = lang === 'ur' ? 'ur-PK' : 'en-US' }
    utterance.rate = 1.0; utterance.pitch = 1.0; utterance.volume = 1.0
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    window.speechSynthesis.speak(utterance)
  }

  const toggleTts = async () => {
    const newValue = !ttsEnabled
    setTtsEnabled(newValue)
    await window.jarvis.saveTtsInTextChat(newValue)
  }

  const toggleVoiceChat = async () => {
    if (voiceStartingRef.current) return
    setVoiceChatError('')
    try {
      if (voiceChatStatus !== 'idle') {
        stopVisionCapture()
        await window.jarvis.chatStopVoice()
        stopVoiceAudio()
        setVoiceChatStatus('idle')
        return
      }

      voiceStartingRef.current = true
      setVoiceChatStatus('connecting')
      setVoiceChatError('')
      const result = await window.jarvis.chatSendVoice()
      if (!result.ok) throw new Error(result.error || 'Could not start voice chat')
      await startVoiceAudio()
      setVoiceChatStatus('listening')
    } catch (error) {
      stopVisionCapture()
      stopVoiceAudio()
      await window.jarvis.chatStopVoice()
      setVoiceChatStatus('idle')
      setVoiceChatError(error instanceof Error ? error.message : String(error))
    } finally {
      voiceStartingRef.current = false
    }
  }

  const startVisionCapture = async (source: VisionSource) => {
    if (visionSource || visionStreamRef.current || visionRequestSourceRef.current || snapshotRequestSourceRef.current) return
    if (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking') {
      setVisionError('Start Live Chat before sharing your screen or camera.')
      return
    }

    setVisionError('')
    const requestGeneration = ++visionRequestGenerationRef.current
    visionRequestSourceRef.current = source
    setVisionRequestSource(source)
    try {
      if (source === 'screen') {
        const sourceId = await window.jarvis.getScreenSource(true)
        if (!sourceId) throw new DOMException('Screen sharing was canceled.', 'AbortError')
        if (
          requestGeneration !== visionRequestGenerationRef.current
          || (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking')
        ) {
          await window.jarvis.stopScreenCapture()
          return
        }

        screenCaptureActiveRef.current = true
        visionRequestSourceRef.current = null
        setVisionRequestSource(null)
        setVisionSource('screen')
        return
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { frameRate: { ideal: 5, max: 10 }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })

      if (
        requestGeneration !== visionRequestGenerationRef.current
        || (voiceChatStatusRef.current !== 'listening' && voiceChatStatusRef.current !== 'speaking')
      ) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }

      visionRequestSourceRef.current = null
      setVisionRequestSource(null)
      visionStreamRef.current = stream
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          if (visionStreamRef.current === stream) stopVisionCapture()
        }, { once: true })
      })
      setVisionSource(source)
      setVisionStream(stream)
    } catch (error) {
      if (requestGeneration === visionRequestGenerationRef.current) {
        visionRequestSourceRef.current = null
        setVisionRequestSource(null)
        setVisionError(error instanceof Error ? error.message : String(error))
      }
    }
  }

  const captureChatSnapshot = async (source: VisionSource) => {
    if (snapshotRequestSourceRef.current) return
    setVisionError('')

    if (source === 'screen' && visionSource === 'screen') {
      if (!screenPreviewImage) {
        setVisionError('Wait for the first screen frame before capturing a snapshot.')
        return
      }
      setChatVisionImage({ source, data: screenPreviewImage })
      return
    }

    if (visionStreamRef.current) {
      if (visionSource !== source) {
        setVisionError(`Stop sharing the ${visionSource} before capturing the ${source}.`)
        return
      }
      const preview = visionPreviewRef.current
      if (!preview || preview.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        setVisionError('The live preview is not ready yet.')
        return
      }
      try {
        setChatVisionImage({ source, data: encodeVisionFrame(preview) })
      } catch (error) {
        setVisionError(error instanceof Error ? error.message : String(error))
      }
      return
    }

    if (visionRequestSourceRef.current) {
      setVisionError('Wait for the current screen or camera permission request to finish.')
      return
    }

    const requestGeneration = ++snapshotRequestGenerationRef.current
    snapshotRequestSourceRef.current = source
    setSnapshotRequestSource(source)
    let stream: MediaStream | null = null
    let preview: HTMLVideoElement | null = null
    try {
      if (source === 'screen') {
        const sourceId = await window.jarvis.getScreenSource()
        if (!sourceId) throw new DOMException('Screen sharing was canceled.', 'AbortError')
        const imageData = await window.jarvis.getScreenCaptureFrame()
        if (requestGeneration !== snapshotRequestGenerationRef.current) return
        setChatVisionImage({ source, data: imageData })
        return
      }

      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      if (requestGeneration !== snapshotRequestGenerationRef.current) return

      const captureVideo = document.createElement('video')
      preview = captureVideo
      captureVideo.muted = true
      captureVideo.playsInline = true
      captureVideo.srcObject = stream
      const frameReady = captureVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        ? Promise.resolve()
        : new Promise<void>((resolve, reject) => {
            captureVideo.addEventListener('loadeddata', () => resolve(), { once: true })
            captureVideo.addEventListener('error', () => reject(new Error('Could not read a frame from the selected source.')), { once: true })
          })
      await captureVideo.play()
      await frameReady
      if (requestGeneration !== snapshotRequestGenerationRef.current) return

      setChatVisionImage({ source, data: encodeVisionFrame(captureVideo) })
    } catch (error) {
      if (requestGeneration === snapshotRequestGenerationRef.current) {
        setVisionError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      stream?.getTracks().forEach((track) => track.stop())
      if (source === 'screen') await window.jarvis.stopScreenCapture()
      if (preview) {
        preview.pause()
        preview.srcObject = null
      }
      if (requestGeneration === snapshotRequestGenerationRef.current) {
        snapshotRequestSourceRef.current = null
        setSnapshotRequestSource(null)
      }
    }
  }

  const send = async () => {
    const snapshot = chatVisionImage
    const text = input.trim() || (snapshot
      ? `Please describe this ${snapshot.source === 'screen' ? 'computer screen' : 'camera'} image and help me with what is visible.`
      : '')
    const msg = snapshot ? `${text}\n[${snapshot.source} snapshot attached]` : text
    if (!msg || loading) return
    setInput('')
    setLastTools([])
    setDesktopTaskProgress([])
    pendingDisplayAcknowledgment.current = null
    lastAcknowledgment.current = null
    const userMsg: ChatMessage = { role: 'user', content: msg, timestamp: nowMillis() }
    setMessages((prev) => [...prev, userMsg])
    setLoading(true)

    try {
      const reply = snapshot
        ? await window.jarvis.chatSendVision(msg, snapshot.source, snapshot.data)
        : await window.jarvis.chatSend(msg)
      if (snapshot) setChatVisionImage(null)
      const history = await window.jarvis.chatHistory()
      const acknowledgment = lastAcknowledgment.current
      const finalMessage = history[history.length - 1]
      setMessages(
        acknowledgment && finalMessage?.role === 'assistant'
          ? [...history.slice(0, -1), acknowledgment, finalMessage]
          : history,
      )
      if (reply.toolsUsed && reply.toolsUsed.length > 0) setLastTools(reply.toolsUsed)
      if (ttsEnabled && reply.text) speakText(reply.text)
    } catch (e: any) {
      const errMsg: ChatMessage = { role: 'assistant', content: `Error: ${e?.message || String(e)}`, timestamp: nowMillis() }
      setMessages((prev) => [...prev, errMsg])
    }
    setLoading(false)
  }

  const clear = async () => {
    await window.jarvis.chatClear()
    setMessages([])
    setChatVisionImage(null)
    setDownloadHistory([])
    window.jarvis.saveDownloadHistory?.([]) // ✅ Clear history from disk too
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  const restartAsAdministrator = async () => {
    setAdminRestarting(true)
    setAdminRestartError('')
    try {
      const result = await window.jarvis.restartAsAdministrator()
      if (!result.ok) setAdminRestartError(result.error || 'Could not restart with administrator rights.')
    } catch (error) {
      setAdminRestartError(error instanceof Error ? error.message : String(error))
    } finally {
      setAdminRestarting(false)
    }
  }

  const toggleAiTerminal = async () => {
    const nextVisible = !aiTerminalVisible
    setAiTerminalError('')
    try {
      const state = await window.jarvis.toggleAiTerminal(nextVisible)
      setAiTerminalVisible(state.visible)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setAiTerminalError(message)
      console.error('[AI terminal] Could not toggle terminal:', error)
    }
  }

  const clearAiTerminal = async () => {
    try {
      await window.jarvis.clearAiTerminal()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setAiTerminalError(message)
      console.error('[AI terminal] Could not clear terminal:', error)
    }
  }

  return (
    <section className="chat-panel" aria-label="Chat">
      <header className="chat-header">
        <h2 className="chat-title">💬 Chat — {assistantName}</h2>
        <div className="chat-header-actions">
          <button
            type="button"
            className={`chat-button${aiTerminalVisible ? ' chat-terminal-toggle is-active' : ''}`}
            onClick={() => { void toggleAiTerminal() }}
            aria-pressed={aiTerminalVisible}
            title={aiTerminalVisible ? 'Hide AI Terminal' : 'Show AI Terminal'}
          >
            {aiTerminalVisible ? '▣ Hide AI Terminal' : '>_ Show AI Terminal'}
          </button>
          
          {/* HISTORY BUTTON */}
          <button
            onClick={() => setShowHistory(true)}
            className="chat-button"
            title="Download History"
            style={{ background: '#202d3e', borderColor: '#35445a' }}
          >
            📋 History
          </button>
          
          <button
            onClick={toggleTts}
            className={`chat-button chat-voice-button${ttsEnabled ? ' is-active' : ''}`}
            title={ttsEnabled ? 'Voice ON' : 'Voice OFF'}
            aria-pressed={ttsEnabled}
          >
            {ttsEnabled ? '🔊 Voice ON' : '🔇 Voice OFF'}
          </button>
          <button
            onClick={() => { void toggleVoiceChat() }}
            className={`chat-button chat-voice-button${voiceChatStatus !== 'idle' ? ' is-active' : ''}`}
            title={voiceChatStatus === 'idle' ? 'Start real-time voice chat' : 'Stop real-time voice chat'}
            aria-pressed={voiceChatStatus !== 'idle'}
          >
            {voiceChatStatus === 'idle' ? '🎙️ Live Chat' : '⏹ Stop'}
          </button>
          <button onClick={clear} className="chat-button chat-clear-button" disabled={messages.length === 0 || loading}>
            Clear
          </button>
        </div>
      </header>
      {voiceChatError && <p role="alert" style={{ color: '#ff8b8b', margin: 0 }}>{voiceChatError}</p>}

      <div className="chat-vision-permissions" aria-label="Gemini vision permissions">
        <div className="chat-vision-actions">
          <button
            className={`chat-button chat-vision-button${screenVisionAllowed ? ' is-active' : ''}`}
            onClick={() => { void toggleVisionPermission('screen') }}
            disabled={(voiceChatStatus !== 'listening' && voiceChatStatus !== 'speaking') || visionRequestSource === 'screen'}
            aria-pressed={screenVisionAllowed}
          >
            {visionRequestSource === 'screen'
              ? 'Choosing screen...'
              : `Gemini screen access: ${screenVisionAllowed ? 'ON' : 'OFF'}`}
          </button>
          <button
            className={`chat-button chat-vision-button${cameraVisionAllowed ? ' is-active' : ''}`}
            onClick={() => { void toggleVisionPermission('camera') }}
            disabled={voiceChatStatus !== 'listening' && voiceChatStatus !== 'speaking'}
            aria-pressed={cameraVisionAllowed}
          >
            {aiVisionRequests.some((request) => request.source === 'camera')
              ? 'Gemini is viewing camera...'
              : `Gemini camera access: ${cameraVisionAllowed ? 'ON' : 'OFF'}`}
          </button>
          <span className="chat-vision-privacy">
            Access is limited to this Live Chat. Gemini captures a frame only when it requests one; turn either toggle off to revoke access.
          </span>
        </div>
        {aiVisionRequests.length > 0 && (
          <span className="chat-vision-live-indicator" role="status">
            Gemini is viewing your {aiVisionRequests.map((request) => request.source).join(' and ')} now.
          </span>
        )}
        {lastAiVisionCapture && (
          <div className="chat-vision-preview">
            <img
              src={`data:image/jpeg;base64,${lastAiVisionCapture.data}`}
              alt={`Most recent Gemini ${lastAiVisionCapture.source} capture`}
            />
            <span>Last {lastAiVisionCapture.frameCount} frames Gemini viewed: {lastAiVisionCapture.source}</span>
          </div>
        )}
      </div>

      <div className="chat-vision-controls" aria-label="Live vision controls">
        <div className="chat-vision-actions">
          <button
            className={`chat-button chat-vision-button${visionSource === 'screen' ? ' is-active' : ''}`}
            onClick={() => visionSource === 'screen' ? stopVisionCapture() : void startVisionCapture('screen')}
            disabled={Boolean(visionRequestSource) || Boolean(snapshotRequestSource) || (!visionSource && voiceChatStatus !== 'listening' && voiceChatStatus !== 'speaking') || visionSource === 'camera'}
            aria-pressed={visionSource === 'screen'}
          >
            {visionSource === 'screen'
              ? 'Stop screen sharing'
              : visionRequestSource === 'screen' ? 'Waiting for screen permission…' : 'Share screen'}
          </button>
          <button
            className={`chat-button chat-vision-button${visionSource === 'camera' ? ' is-active' : ''}`}
            onClick={() => visionSource === 'camera' ? stopVisionCapture() : void startVisionCapture('camera')}
            disabled={Boolean(visionRequestSource) || Boolean(snapshotRequestSource) || (!visionSource && voiceChatStatus !== 'listening' && voiceChatStatus !== 'speaking') || visionSource === 'screen'}
            aria-pressed={visionSource === 'camera'}
          >
            {visionSource === 'camera'
              ? 'Stop camera'
              : visionRequestSource === 'camera' ? 'Waiting for camera permission…' : 'Share camera'}
          </button>
          <span className="chat-vision-privacy">
            Frames are sent to Gemini while sharing and are not saved by this app.
          </span>
        </div>
        {visionStream && visionSource && (
          <div className="chat-vision-preview">
            <video ref={visionPreviewRef} muted autoPlay playsInline aria-label={`Live ${visionSource} preview`} />
            <span>Live {visionSource} preview</span>
          </div>
        )}
        {visionSource === 'screen' && screenPreviewImage && (
          <div className="chat-vision-preview">
            <img src={`data:image/jpeg;base64,${screenPreviewImage}`} alt="Live screen preview" />
            <span>Live screen preview</span>
          </div>
        )}
        {visionError && <p className="chat-vision-error" role="alert">{visionError}</p>}
      </div>

      <div className="chat-snapshot-controls" aria-label="One-time vision capture">
        <div className="chat-vision-actions">
          <button
            className="chat-button"
            onClick={() => { void captureChatSnapshot('screen') }}
            disabled={loading || Boolean(snapshotRequestSource) || Boolean(visionRequestSource) || (Boolean(visionSource) && visionSource !== 'screen')}
          >
            {snapshotRequestSource === 'screen' ? 'Waiting for screen permission…' : 'Capture screen'}
          </button>
          <button
            className="chat-button"
            onClick={() => { void captureChatSnapshot('camera') }}
            disabled={loading || Boolean(snapshotRequestSource) || Boolean(visionRequestSource) || (Boolean(visionSource) && visionSource !== 'camera')}
          >
            {snapshotRequestSource === 'camera' ? 'Waiting for camera permission…' : 'Take camera photo'}
          </button>
          <span className="chat-vision-privacy">
            One frame is sent only with your next message.
          </span>
        </div>
        {chatVisionImage && (
          <div className="chat-snapshot-preview">
            <img src={`data:image/jpeg;base64,${chatVisionImage.data}`} alt={`Attached ${chatVisionImage.source} snapshot`} />
            <span>{chatVisionImage.source === 'screen' ? 'Screen snapshot attached' : 'Camera photo attached'}</span>
            <button type="button" className="chat-button" onClick={() => setChatVisionImage(null)}>Remove</button>
          </div>
        )}
      </div>

      <div className="chat-messages" role="log" aria-live="polite" aria-relevant="additions">
        {messages.length === 0 && (
          <div className="chat-empty-state">
            <span className="chat-empty-icon" aria-hidden="true">✦</span>
            <p>Chat shuru karein{userName ? `, ${userName}` : ''}.</p>
            <span>Assistant aapki baatein yaad rakhega. Voice ON karne par replies bol kar bhi sunai jayengi.</span>
          </div>
        )}

        {messages.map((m, i) => (
          <div key={i} className={`chat-message ${m.role === 'user' ? 'is-user' : 'is-assistant'}`}>
            <div className="chat-message-content">{renderContent(m.content)}</div>
            {m.citations && m.citations.length > 0 && (
              <div className="chat-citations">
                <strong>Sources:</strong>
                <ul>
                  {m.citations.map((c, ci) => (
                    <li key={ci}><a href={c.uri} target="_blank" rel="noreferrer">{c.title || c.uri}</a></li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ))}

        {desktopTaskProgress.length > 0 && (
          <div className="chat-task-progress" role="status" aria-live="polite">
            <strong>Desktop task activity</strong>
            <ol>
              {desktopTaskProgress.map((progress, index) => (
                <li key={`${progress.taskId}-${index}`}>{progress.message}</li>
              ))}
            </ol>
          </div>
        )}

        {loading && (
          <div className="chat-message is-assistant chat-typing" aria-label={`${assistantName} is typing`}>
            <span /><span /><span />
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {elevationFailure && (
        <div className="chat-elevation-failure" role="alert">
          <div className="chat-elevation-message">
            <strong>{elevationFailure.message}</strong>
            <span>{elevationFailure.detail}</span>
            {adminRestartError && <span className="chat-elevation-error">{adminRestartError}</span>}
          </div>
          <div className="chat-elevation-actions">
            <button
              type="button"
              className="chat-button"
              onClick={() => { void restartAsAdministrator() }}
              disabled={adminRestarting}
            >
              {adminRestarting ? 'Restarting…' : 'Restart as Administrator'}
            </button>
            <button
              type="button"
              className="chat-button"
              onClick={() => setElevationFailure(null)}
              disabled={adminRestarting}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <section
        className="chat-ai-terminal"
        aria-label="AI command terminal"
        hidden={!aiTerminalVisible}
      >
          <header className="chat-ai-terminal-header">
            <strong>AI Terminal</strong>
            <div className="chat-ai-terminal-actions">
              <button type="button" className="chat-button" onClick={() => { void clearAiTerminal() }}>Clear</button>
              <button type="button" className="chat-button" onClick={() => { void toggleAiTerminal() }}>Hide</button>
            </div>
          </header>
          {aiTerminalError && <p className="chat-ai-terminal-error" role="alert">{aiTerminalError}</p>}
          <InteractiveTerminal visible={aiTerminalVisible} />
      </section>

      {eccLiveActivity && (
        <>
          <button
            type="button"
            className="chat-ecc-live"
            aria-label="Open ECC employee task details"
            onClick={() => setShowEccDetails(true)}
          >
            <span className="chat-ecc-live-header">
              <span className={`chat-ecc-live-indicator${eccLiveActivity.isActive ? ' is-active' : ''}${eccLiveActivity.isFailed ? ' is-failed' : ''}`} aria-hidden="true" />
              <strong>ECC Software Employee</strong>
              <span className="chat-ecc-live-status">
                {eccLiveActivity.isActive
                  ? eccLiveActivity.isCancelling
                    ? 'Stopping'
                    : 'Working'
                  : eccLiveActivity.isFailed
                    ? 'Failed'
                    : eccLiveActivity.isCancelled
                      ? 'Cancelled'
                      : 'Complete'}
              </span>
            </span>
            <span className="chat-ecc-live-message">{eccLiveActivity.message}</span>
            {eccLiveActivity.codePreview && (
              <span className="chat-ecc-live-file">{eccLiveActivity.codePreview.filePath}</span>
            )}
            <span className="chat-ecc-live-open-hint">Click to view task and live activity</span>
          </button>
          {showEccDetails && (
            <div className="chat-ecc-details-backdrop" onMouseDown={(event) => {
              if (event.target === event.currentTarget) setShowEccDetails(false)
            }}>
              <section className="chat-ecc-details" role="dialog" aria-modal="true" aria-labelledby="chat-ecc-details-title">
                <header className="chat-ecc-details-header">
                  <div>
                    <h2 id="chat-ecc-details-title">ECC Software Employee</h2>
                    <p className={eccLiveActivity.isFailed ? 'is-failed' : ''}>
                      {eccLiveActivity.isActive
                        ? eccLiveActivity.isCancelling
                          ? 'Stopping your request'
                          : 'Working on your request'
                        : eccLiveActivity.isFailed
                          ? 'Task failed'
                          : eccLiveActivity.isCancelled
                            ? 'Task cancelled'
                            : 'Task finished'}
                    </p>
                  </div>
                  <button type="button" className="chat-ecc-live-close" aria-label="Close ECC task details" onClick={() => setShowEccDetails(false)}>×</button>
                </header>
                <div className="chat-ecc-details-body">
                  <section className="chat-ecc-request">
                    <h3>Your request</h3>
                    <p>{eccLiveActivity.request || 'The original request is not available.'}</p>
                  </section>
                  <section className="chat-ecc-timeline" aria-live="polite">
                    <h3>Live work activity</h3>
                    <ol>
                      {eccLiveActivity.entries.map((entry, index) => (
                        <li key={`${eccLiveActivity.taskId}-${index}`}>
                          <span>{entry.message}</span>
                          {entry.codePreview && (
                            <div className="chat-ecc-code-preview">
                              <div className="chat-ecc-live-file">{entry.codePreview.filePath}</div>
                              <pre className="chat-ecc-live-code"><code>{entry.codePreview.content}</code></pre>
                              {entry.codePreview.truncated && (
                                <span className="chat-ecc-live-truncated">Preview limited to the first 4,000 characters</span>
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ol>
                  </section>
                </div>
              </section>
            </div>
          )}
        </>
      )}

      {/* ✅ DOWNLOADS UI: Sirf Active Downloads */}
      {activeDownloads.length > 0 && (
        <div className="chat-downloads" aria-live="polite">
          {activeDownloads.map((download) => (
            <div key={download.id} className="chat-download">
              <span className="chat-download-label">
                📥 {download.title || 'Downloading'}: {download.percent ?? 0}%
                <span style={{ fontSize: '11px', color: '#91a0b4', marginLeft: '8px' }}>
                  ({download.receivedMB || '0'} MB / {download.totalMB || '?'} MB)
                  {download.speedMB && ` | ⚡ ${download.speedMB} MB/s`}
                </span>
              </span>
              {download.percent !== undefined && <progress max={100} value={download.percent} />}
            </div>
          ))}
        </div>
      )}

      <form className="chat-composer" onSubmit={(e) => { e.preventDefault(); void send() }}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Message likhein… (Enter bhejein, Shift+Enter se new line)"
          className="chat-input"
          rows={1}
          disabled={loading}
        />
        <button type="submit" disabled={loading || (!input.trim() && !chatVisionImage)} className="chat-send-button">
          Send
        </button>
      </form>

      {lastTools.length > 0 && <div className="chat-meta">🔧 Tools: {lastTools.join(', ')}</div>}
      {speaking && <div className="chat-meta is-speaking" aria-live="polite">🔊 Speaking…</div>}

      {/* ✅ HISTORY DIALOG (MODAL) */}
      {showHistory && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.7)', zIndex: 9999,
          display: 'flex', alignItems: 'center', justifyContent: 'center'
        }}>
          <div style={{
            background: '#151e2b', border: '1px solid #26364b', borderRadius: 12,
            width: '90%', maxWidth: 600, maxHeight: '80vh', display: 'flex', flexDirection: 'column',
            boxShadow: '0 18px 48px rgba(0,0,0,0.5)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid #26364b' }}>
              <h3 style={{ margin: 0, color: '#8bbcff' }}>📋 Download History</h3>
              <button
                onClick={() => setShowHistory(false)}
                style={{ background: 'transparent', border: 'none', color: '#f44336', fontSize: 20, cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>
            
            <div style={{ padding: 20, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {downloadHistory.length === 0 ? (
                <div style={{ textAlign: 'center', color: '#888', marginTop: 20 }}>Koi download history nahi hai.</div>
              ) : (
                downloadHistory.map((download) => {
                  let icon = '📄'
                  if (download.type === 'video') icon = '🎥'
                  else if (download.type === 'audio') icon = '🎵'
                  else if (download.path?.match(/\.(jpg|jpeg|png|webp|gif)/i)) icon = '🖼️'
                  else if (download.path?.endsWith('.pdf')) icon = '📕'

                  let dateStr = ''
                  if (download.timestamp) {
                    dateStr = formatDateTime(download.timestamp, 'MMM d, h:mm a')
                  }

                  return (
                    <div key={download.id} style={{ background: '#1a2533', padding: '10px 12px', borderRadius: 6, borderLeft: '3px solid #4caf50' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: '#4caf50', fontWeight: 'bold', fontSize: 14 }}>
                          {icon} {download.path || 'File'}
                        </span>
                        <span style={{ fontSize: 11, color: '#888' }}>{dateStr}</span>
                      </div>
                      {download.state === 'error' && (
                        <div style={{ color: '#f44336', fontSize: 12, marginTop: 4 }}>❌ Failed: {download.error}</div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

    </section>
  )
}