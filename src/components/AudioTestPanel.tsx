import { nowMillis } from '../../lib/date'
import { useState, useRef, useEffect } from 'react'
import { VadRecorder } from 'vad-recorder'
import { cosineSimilarity, getVoiceEmbedding, loadVoiceModel } from '../utils/voiceVerification'

// ══════════════════════════════════════════════════════════════════════════
// ✅ VOICE VERIFICATION — WavLM Speaker Embedding (Offline & Local)
// ══════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════
// ✅ SIRI-STYLE ENROLLMENT PHRASES
// ══════════════════════════════════════════════════════════════════════════

const ENROLL_PHRASES = [
  'Chrome kholo',
  'Time kya hai',
  'Mausam batao',
  'Aaj ki news sunao',
  'System status dikhao',
]

// ══════════════════════════════════════════════════════════════════════════
// ✅ MAIN COMPONENT
// ══════════════════════════════════════════════════════════════════════════

export default function AudioTestPanel() {
  const [permissionGranted, setPermissionGranted] = useState(false)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedDevice, setSelectedDevice] = useState('')

  // Voice Profile State
  const [voiceProfile, setVoiceProfile] = useState<{ embedding: number[]; createdAt: number; sampleCount: number } | null>(null)
  const [verificationEnabled, setVerificationEnabled] = useState(true)
  const [similarityScore, setSimilarityScore] = useState<number | null>(null)

  // UI & Mode State
  const [continuousMode, setContinuousMode] = useState(false)
  const [echoSafeMode, setEchoSafeMode] = useState(true)
  const [enrollMode, setEnrollMode] = useState(false)
  const [voiceModelReady, setVoiceModelReady] = useState(false)
  const [vadReady, setVadReady] = useState(false)
  const [modelLoadingMsg, setModelLoadingMsg] = useState('')
  const [vadStatus, setVadStatus] = useState('idle')

  // ✅ Siri-style Enrollment Dialog States
  const [enrollDialogOpen, setEnrollDialogOpen] = useState(false)
  const [enrollPhraseIndex, setEnrollPhraseIndex] = useState(0)
  const [enrollSamples, setEnrollSamples] = useState<number[][]>([])
  const [enrollPhraseStatus, setEnrollPhraseStatus] = useState<'idle' | 'recording' | 'done'>('idle')
  const [enrollComplete, setEnrollComplete] = useState(false)
  const modelReady = voiceModelReady && vadReady

  // UI Text State
  const [userText, setUserText] = useState('')
  const [replyText, setReplyText] = useState('')
  const [ackText, setAckText] = useState('')
  const [toolsUsed, setToolsUsed] = useState<string[]>([])
  const [speaking, setSpeaking] = useState(false)
  const [detectedLang, setDetectedLang] = useState<'ur' | 'en' | ''>('')
  const [error, setError] = useState('')

  // ✅ Streaming State
  const [streamingReply, setStreamingReply] = useState('')
  const streamingReplyRef = useRef('')
  const streamBufferRef = useRef<string>('')

  // Refs
  const voicesRef = useRef<SpeechSynthesisVoice[]>([])
  const speakQueueRef = useRef<string[]>([])
  const isSpeakingRef = useRef<boolean>(false)
  const voiceProfileRef = useRef<{ embedding: number[]; createdAt: number; sampleCount: number } | null>(null)
  const verificationEnabledRef = useRef<boolean>(true)
  const continuousModeRef = useRef<boolean>(false)
  const echoSafeModeRef = useRef<boolean>(true)
  const enrollModeRef = useRef<boolean>(false)
  const sendingRef = useRef(false)
  const pendingAudioBlobsRef = useRef<Blob[]>([])
  const queuedAudioBlobsRef = useRef<WeakSet<Blob>>(new WeakSet())
  const sendToGeminiRef = useRef<(blob: Blob) => void>(() => {})
  const liveAudioContextRef = useRef<AudioContext | null>(null)
  const livePlaybackTimeRef = useRef(0)
  const liveAudioSourcesRef = useRef(new Set<AudioBufferSourceNode>())
  const speakTextRef = useRef<(text: string, onDone?: () => void) => void>(() => {})
  const processSpeakQueueRef = useRef<() => void>(() => {})
  const flushStreamSpeechRef = useRef<(force: boolean) => void>(() => {})
  const vadRecorderRef = useRef<any>(null)
  const audioBlobRef = useRef<Blob | null>(null)
  const processedAudioBlobsRef = useRef<WeakSet<Blob>>(new WeakSet())
  const ignoreCurrentSpeechRef = useRef(false)
  const ttsActiveRef = useRef<boolean>(false)
  const bargeInCooldownRef = useRef<number>(0)
  const enrollPhraseIndexRef = useRef<number>(0)
  const enrollSamplesRef = useRef<number[][]>([])

  // ── Load devices ───────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true })
        tempStream.getTracks().forEach((t) => t.stop())
        setPermissionGranted(true)
        const allDevices = await navigator.mediaDevices.enumerateDevices()
        const audioInputs = allDevices.filter((d) => d.kind === 'audioinput')
        setDevices(audioInputs)
        if (audioInputs.length > 0) setSelectedDevice(audioInputs[0].deviceId)
      } catch (e: any) {
        setError(`Permission denied: ${e?.message || String(e)}`)
      }
    })()
  }, [])

  // ✅ Sync Refs
  useEffect(() => { verificationEnabledRef.current = verificationEnabled }, [verificationEnabled])
  useEffect(() => { continuousModeRef.current = continuousMode }, [continuousMode])
  useEffect(() => { echoSafeModeRef.current = echoSafeMode }, [echoSafeMode])
  useEffect(() => { enrollModeRef.current = enrollMode }, [enrollMode])
  useEffect(() => { enrollPhraseIndexRef.current = enrollPhraseIndex }, [enrollPhraseIndex])
  useEffect(() => { enrollSamplesRef.current = enrollSamples }, [enrollSamples])

  // ✅ Load voice profile
  useEffect(() => {
    window.jarvis.getVoiceProfile().then((profile) => {
      if (profile) { setVoiceProfile(profile); voiceProfileRef.current = profile }
    })
  }, [])

  useEffect(() => window.jarvis.onVoiceChatEvent((event) => {
    if (event.type === 'transcription') {
      if (event.role === 'user') setUserText(event.text)
      else {
        setReplyText(event.text)
        setStreamingReply('')
      }
    } else if (event.type === 'audio') {
      try {
        let context = liveAudioContextRef.current
        if (!context || context.state === 'closed') {
          context = new AudioContext({ sampleRate: event.sampleRate })
          liveAudioContextRef.current = context
        }
        if (context.state === 'suspended') void context.resume()
        const binary = window.atob(event.data)
        const count = Math.floor(binary.length / 2)
        const buffer = context.createBuffer(1, count, event.sampleRate)
        const samples = buffer.getChannelData(0)
        for (let index = 0; index < count; index++) {
          const sample = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8)
          samples[index] = (sample & 0x8000) ? (sample - 0x10000) / 0x8000 : sample / 0x7fff
        }
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(context.destination)
        const startAt = Math.max(context.currentTime, livePlaybackTimeRef.current)
        livePlaybackTimeRef.current = startAt + buffer.duration
        liveAudioSourcesRef.current.add(source)
        source.onended = () => liveAudioSourcesRef.current.delete(source)
        source.start(startAt)
      } catch (audioError) {
        setError(`Live audio playback failed: ${audioError instanceof Error ? audioError.message : String(audioError)}`)
      }
    } else if (event.type === 'status') {
      setSpeaking(event.status === 'speaking')
    } else if (event.type === 'error') {
      setError(event.message)
    }
  }), [])

  // ✅ Model pre-load
  useEffect(() => {
    setModelLoadingMsg('Voice model load ho raha hai...')
    loadVoiceModel()
      .then(() => setVoiceModelReady(true))
      .catch((e) => setModelLoadingMsg(`Voice model failed: ${e.message}`))
  }, [])

  // ══════════════════════════════════════════════════════════════════════
  // ✅ VAD RECORDER INITIALIZATION
  // ══════════════════════════════════════════════════════════════════════
  useEffect(() => {
    if (!permissionGranted) return

    let disposed = false
    let recorder: VadRecorder | null = null

    void (async () => {
      try {
        const initializedRecorder = new VadRecorder({
          threshold: 0.55,
          minSpeechDuration: 250,
          minSilenceDuration: 900,
          prependSilence: 120,
          appendSilence: 300,
        })

        recorder = initializedRecorder
        initializedRecorder.onReady(() => console.log('[VAD] ✅ Ready'))

        initializedRecorder.onSpeechStart(() => {
          console.log('[VAD] 🎤 Speech detected')
          setVadStatus('speech')
          if (enrollModeRef.current) setEnrollPhraseStatus('recording')

          ignoreCurrentSpeechRef.current = echoSafeModeRef.current
            && (ttsActiveRef.current || isSpeakingRef.current)

          if (!echoSafeModeRef.current && (ttsActiveRef.current || isSpeakingRef.current)) {
            const now = nowMillis()
            if (now - bargeInCooldownRef.current > 500) {
              console.log('[BargeIn] 🛑 Interrupt! TTS Cancel.')
              window.speechSynthesis.cancel()
              speakQueueRef.current = []
              isSpeakingRef.current = false
              ttsActiveRef.current = false
              setSpeaking(false)
              bargeInCooldownRef.current = now
            }
          }
        })

        initializedRecorder.onSpeechEnd(() => {
          console.log('[VAD] 🔇 Speech ended')
          setVadStatus('processing')
        })

        initializedRecorder.onRecord((blob: Blob) => {
          console.log('[VAD] 📦 Blob:', blob.size, 'bytes')
          if (
            (echoSafeModeRef.current && ignoreCurrentSpeechRef.current)
            || (echoSafeModeRef.current && (ttsActiveRef.current || isSpeakingRef.current))
          ) {
            console.log('[VAD] ⏭️ Ignoring speech captured during assistant playback')
            ignoreCurrentSpeechRef.current = false
            setVadStatus('listening')
            return
          }
          ignoreCurrentSpeechRef.current = false
          audioBlobRef.current = blob
          setTimeout(() => sendToGeminiRef.current(blob), 150)
        })

        initializedRecorder.onError((err: any) => {
          console.error('[VAD] Error:', err)
          setError(`Microphone error: ${err?.message || String(err)}`)
          setVadStatus('idle')
        })

        // Progress metadata probes a config.json that the custom Silero model does not provide.
        await initializedRecorder.initialize()

        if (disposed) {
          await initializedRecorder.destroy()
          return
        }
        vadRecorderRef.current = initializedRecorder
        setVadReady(true)
        setModelLoadingMsg('')
      } catch (e: any) {
        if (!disposed) setError(`VAD init failed: ${e?.message}`)
      }
    })()

    return () => {
      disposed = true
      const recorderToDestroy = recorder
      if (recorderToDestroy && vadRecorderRef.current === recorderToDestroy) {
        vadRecorderRef.current = null
        void recorderToDestroy.destroy().catch((error: unknown) => {
          console.error('[VAD] Cleanup failed:', error)
        })
      }
    }
  }, [permissionGranted])

  // ── Helper: Command verb check ─────────────────────────────────────────
  // ── ACKNOWLEDGMENT LISTENER ────────────────────────────────────────────
  useEffect(() => {
    if (!window.jarvis.onChatAcknowledgment) return
    const unsub = window.jarvis.onChatAcknowledgment(({ id, text, requiresPlayback }) => {
      console.log(`[AudioTest] 🔊 Ack: "${text}"`)
      setAckText(text)
      if (!requiresPlayback) return
      speakTextRef.current(text, () => window.jarvis.chatAcknowledgmentPlayed(id))
    })
    return () => unsub()
  }, [])

  // ══════════════════════════════════════════════════════════════════════
  // ✅ CHAT CHUNK LISTENER — streaming display + TTS
  // ══════════════════════════════════════════════════════════════════════
  useEffect(() => {
    if (!window.jarvis.onChatChunk) return
    const unsub = window.jarvis.onChatChunk((data: { chunk: string; done: boolean }) => {
      if (data.chunk) {
        streamingReplyRef.current += data.chunk
        setStreamingReply(streamingReplyRef.current)
        streamBufferRef.current += data.chunk

        flushStreamSpeechRef.current(false)
      }

      if (data.done) {
        flushStreamSpeechRef.current(true)
        setReplyText(streamingReplyRef.current)
      }
    })
    return () => unsub()
  }, [])

  // ── Reminder TTS ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!window.jarvis.onReminderSpeak) return
    const unsub = window.jarvis.onReminderSpeak((data: any) => { speakTextRef.current(data.text) })
    return () => unsub()
  }, [])

  // ── Speak (Single) ─────────────────────────────────────────────────────
  const speakText = (text: string, onDone?: () => void) => {
    if (!text.trim() || !window.speechSynthesis) { if (onDone) onDone(); return }
    setSpeaking(true); ttsActiveRef.current = true; bargeInCooldownRef.current = nowMillis()
    window.speechSynthesis.cancel()
    const lang = detectLanguage(text)
    setDetectedLang(lang)
    const voices = voicesRef.current.length > 0 ? voicesRef.current : window.speechSynthesis.getVoices()
    let voice: SpeechSynthesisVoice | null = null
    if (lang === 'ur') { voice = voices.find(v => v.lang.startsWith('ur')) || voices.find(v => v.lang.startsWith('hi')) || voices.find(v => v.lang === 'en-IN') || null }
    if (!voice) voice = voices.find(v => v.lang === 'en-US' || v.lang === 'en-GB' || v.lang.startsWith('en')) || voices[0] || null
    const utt = new SpeechSynthesisUtterance(text)
    if (voice) { utt.voice = voice; utt.lang = voice.lang } else { utt.lang = lang === 'ur' ? 'ur-PK' : 'en-US' }
    utt.onend = () => { setSpeaking(false); ttsActiveRef.current = false; if (onDone) setTimeout(onDone, 400) }
    utt.onerror = () => { setSpeaking(false); ttsActiveRef.current = false; if (onDone) setTimeout(onDone, 400) }
    window.speechSynthesis.speak(utt)
  }

  speakTextRef.current = speakText

  // ══════════════════════════════════════════════════════════════════════
  // ✅ SPEAK QUEUE (Echo-Safe Logic)
  // ══════════════════════════════════════════════════════════════════════
  const processSpeakQueue = async () => {
    if (isSpeakingRef.current) return
    const nextText = speakQueueRef.current.shift()
    if (!nextText) return

    if (echoSafeModeRef.current && vadRecorderRef.current) {
      try {
        await vadRecorderRef.current.stop?.()
        console.log('[VAD] ⏹️ EchoSafe: VAD Stopped (TTS ke doran)')
        setVadStatus('idle')
      } catch (e) {}
    }

    isSpeakingRef.current = true
    ttsActiveRef.current = true
    bargeInCooldownRef.current = nowMillis()
    setSpeaking(true)
    window.speechSynthesis.cancel()

    const lang = detectLanguage(nextText)
    setDetectedLang(lang)
    const voice = pickVoice(lang)
    const utt = new SpeechSynthesisUtterance(nextText)
    if (voice) { utt.voice = voice; utt.lang = voice.lang } else { utt.lang = lang === 'ur' ? 'ur-PK' : 'en-US' }

    const onTtsDone = async () => {
      isSpeakingRef.current = false
      ttsActiveRef.current = false
      setSpeaking(false)

      if (speakQueueRef.current.length > 0) {
        setTimeout(processSpeakQueue, 200)
      } else {
        if (echoSafeModeRef.current && vadRecorderRef.current && continuousModeRef.current) {
          setTimeout(async () => {
            try {
              await vadRecorderRef.current.start()
              setVadStatus('listening')
              console.log('[VAD] ▶️ EchoSafe: VAD Restarted (TTS complete)')
            } catch (e) {
              console.error('[VAD] Restart failed:', e)
            }
          }, 800)
        }
      }
    }

    utt.onend = onTtsDone
    utt.onerror = onTtsDone
    window.speechSynthesis.speak(utt)
  }

  processSpeakQueueRef.current = () => { void processSpeakQueue() }
  flushStreamSpeechRef.current = (force) => {
    if (!continuousModeRef.current) {
      if (force) streamBufferRef.current = ''
      return
    }

    const buffer = streamBufferRef.current
    const sentenceBoundary = /[.!?؟۔](?:["'”’)]*)\s+/.exec(buffer)
    if (!force && !sentenceBoundary) return

    const length = force ? buffer.length : sentenceBoundary!.index + sentenceBoundary![0].length
    const text = buffer.slice(0, length).trim()
    streamBufferRef.current = buffer.slice(length)
    if (text) {
      speakQueueRef.current.push(text)
      processSpeakQueueRef.current()
    }
  }

  const detectLanguage = (text: string): 'ur' | 'en' => {
    const urduRegex = /[\u0600-\u06FF]/
    if (urduRegex.test(text)) return 'ur'
    const roman = ['kya','kaise','kaisa','kaisi','haal','hai','hain','mujhe','tum','aap','mera','meri','tera','teri','uska','uski','nahi','haan','ji','bhai','yaar','acha','theek','salam','khuda','hafiz','shukriya','kro','karo','batao','bata','raha','rahi','kar','sun']
    const lower = text.toLowerCase()
    const words = lower.split(/\s+/)
    if (words.filter(w => roman.includes(w)).length >= 2) return 'ur'
    return 'en'
  }

  const pickVoice = (lang: 'ur' | 'en'): SpeechSynthesisVoice | null => {
    const voices = voicesRef.current.length > 0 ? voicesRef.current : window.speechSynthesis.getVoices()
    if (lang === 'ur') { let v = voices.find(v => v.lang.startsWith('ur')); if (v) return v; v = voices.find(v => v.lang.startsWith('hi')); if (v) return v; v = voices.find(v => v.lang === 'en-IN'); if (v) return v }
    return voices.find(v => v.lang === 'en-US' || v.lang === 'en-GB' || v.lang.startsWith('en')) || voices[0] || null
  }

  // ── VAD CONTROL ────────────────────────────────────────────────────────
  const startVad = async () => {
    if (!vadRecorderRef.current) { setError('VAD not ready'); return }
    setError(''); audioBlobRef.current = null
    if (!enrollDialogOpen) {
      setUserText(''); setReplyText(''); setAckText(''); setToolsUsed([])
      setStreamingReply('')
      streamingReplyRef.current = ''
      streamBufferRef.current = ''
    }
    try {
      await vadRecorderRef.current.start()
      setVadStatus('listening')
      console.log('[VAD] ▶️ Listening...')
    } catch (e: any) { setError(`VAD start failed: ${e.message}`) }
  }

  const stopVad = async () => {
    if (!vadRecorderRef.current) return
    try { await vadRecorderRef.current.stop() } catch {}
    setVadStatus('idle')
    console.log('[VAD] ⏹️ Stopped')
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ SIRI-STYLE ENROLLMENT (5 Phrases)
  // ══════════════════════════════════════════════════════════════════════
  const enrollVoice = async (blob: Blob) => {
    try {
      setError('')
      const currentIndex = enrollPhraseIndexRef.current
      console.log(`[Enroll] Phrase ${currentIndex + 1}/5 process ho raha hai...`)

      const embedding = await getVoiceEmbedding(blob)
      const newSamples = [...enrollSamplesRef.current, embedding]
      setEnrollSamples(newSamples)
      enrollSamplesRef.current = newSamples

      if (newSamples.length < 5) {
        const nextIndex = newSamples.length
        setEnrollPhraseIndex(nextIndex)
        enrollPhraseIndexRef.current = nextIndex
        setEnrollPhraseStatus('done')
        console.log(`[Enroll] ✅ Phrase ${newSamples.length}/5 complete`)

        setTimeout(() => {
          setEnrollPhraseStatus('idle')
          speakText(ENROLL_PHRASES[nextIndex])
          setTimeout(() => startVad(), 1500)
        }, 1000)
      } else {
        console.log('[Enroll] ✅ Sab phrases complete — average embedding ban rahi hai...')

        const dim = newSamples[0].length
        const avgEmbedding = new Array(dim).fill(0)
        for (const emb of newSamples) {
          for (let i = 0; i < dim; i++) avgEmbedding[i] += emb[i]
        }
        for (let i = 0; i < dim; i++) avgEmbedding[i] /= newSamples.length

        let norm = 0
        for (const v of avgEmbedding) norm += v * v
        norm = Math.sqrt(norm) || 1
        const normalizedEmbedding = avgEmbedding.map(v => v / norm)

        const profile = {
          embedding: normalizedEmbedding,
          createdAt: nowMillis(),
          sampleCount: 5,
        }

        await window.jarvis.saveVoiceProfile(profile)
        setVoiceProfile(profile)
        voiceProfileRef.current = profile

        setEnrollComplete(true)
        setEnrollDialogOpen(false)
        setEnrollMode(false)
        setEnrollSamples([])
        enrollSamplesRef.current = []
        setEnrollPhraseIndex(0)
        enrollPhraseIndexRef.current = 0
        setEnrollPhraseStatus('idle')

        console.log('[Enroll] ✅ Enrollment complete (5 samples)')
        speakText('Perfect! Aapki awaaz enroll ho gayi. Ab aap baat kar sakte hain.')
        setVadStatus('idle')
      }
    } catch (e: any) {
      setError(`Enrollment failed: ${e?.message || String(e)}`)
      setEnrollPhraseStatus('idle')
    }
  }

  const deleteVoiceProfile = async () => {
    await window.jarvis.deleteVoiceProfile()
    setVoiceProfile(null); voiceProfileRef.current = null
    setReplyText('Voice profile deleted.')
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ SEND TO GEMINI (Streaming)
  // ══════════════════════════════════════════════════════════════════════
  const sendToGemini = async (recordedBlob?: Blob) => {
    const audioBlob = recordedBlob || audioBlobRef.current
    if (!audioBlob || processedAudioBlobsRef.current.has(audioBlob)) return
    if (echoSafeModeRef.current && (ttsActiveRef.current || isSpeakingRef.current)) {
      console.log('[AudioTest] ⏭️ Ignoring queued speech during assistant playback')
      return
    }
    if (sendingRef.current) {
      if (!queuedAudioBlobsRef.current.has(audioBlob)) {
        queuedAudioBlobsRef.current.add(audioBlob)
        pendingAudioBlobsRef.current.push(audioBlob)
      }
      return
    }
    queuedAudioBlobsRef.current.delete(audioBlob)
    processedAudioBlobsRef.current.add(audioBlob)
    if (audioBlobRef.current === audioBlob) audioBlobRef.current = null
    sendingRef.current = true
    setError('')

    try {
      // Enrollment mode
      if (enrollModeRef.current && enrollDialogOpen) {
        console.log('[AudioTest] 🎓 Enrollment mode')
        await enrollVoice(audioBlob)
        return
      }

      // Voice Verification (50% Threshold)
      if (verificationEnabledRef.current && voiceProfileRef.current) {
        const newEmbedding = await getVoiceEmbedding(audioBlob)
        const similarity = cosineSimilarity(newEmbedding, voiceProfileRef.current.embedding)
        setSimilarityScore(similarity)
        console.log(`[AudioTest] Similarity: ${(similarity * 100).toFixed(1)}%`)
        if (similarity < 0.50) {
          setError(`❌ Voice match fail (${(similarity * 100).toFixed(0)}%)`)
          setVadStatus('listening'); return
        }
      }

      const liveSession = await window.jarvis.chatSendVoice()
      if (!liveSession.ok) throw new Error(liveSession.error || 'Could not connect to Gemini Live.')
      const pcmAudio = await blobToPcm(audioBlob)
      for (let offset = 0; offset < pcmAudio.length; offset += 1024) {
        const chunk = pcmAudio.slice(offset, Math.min(offset + 1024, pcmAudio.length))
        window.jarvis.sendVoiceAudio(chunk.buffer)
      }
      window.jarvis.sendVoiceAudio(new ArrayBuffer(1024 * 2))
      console.log('[AudioTest] Audio sent to Gemini Live.')
      setStreamingReply('')
      streamingReplyRef.current = ''
      streamBufferRef.current = ''
      setVadStatus('listening')
    } catch (e: any) {
      setError(`Send failed: ${e.message}`)
      setVadStatus('listening')
    } finally {
      sendingRef.current = false
      const nextBlob = pendingAudioBlobsRef.current.shift()
      if (nextBlob) {
        queuedAudioBlobsRef.current.delete(nextBlob)
        sendToGeminiRef.current(nextBlob)
      }
    }
  }

  sendToGeminiRef.current = (blob) => { void sendToGemini(blob) }

  const blobToPcm = async (blob: Blob): Promise<Int16Array> => {
    const arrayBuffer = await blob.arrayBuffer()
    const audioCtx = new AudioContext({ sampleRate: 16000 })
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer)
    const ch0 = audioBuffer.getChannelData(0)
    const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0
    const mono = new Float32Array(ch0.length)
    for (let i = 0; i < ch0.length; i++) mono[i] = (ch0[i] + ch1[i]) / 2
    const int16 = new Int16Array(mono.length)
    for (let i = 0; i < mono.length; i++) { const s = Math.max(-1, Math.min(1, mono[i])); int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff }
    await audioCtx.close()
    return int16
  }

  // ── Cleanup ────────────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      window.speechSynthesis.cancel()
      if (vadRecorderRef.current) {
        const recorder = vadRecorderRef.current
        vadRecorderRef.current = null
        void recorder.destroy().catch((error: unknown) => {
          console.error('[VAD] Cleanup failed:', error)
        })
      }
    }
  }, [])

  // ── Styles ─────────────────────────────────────────────────────────────
  const box: React.CSSProperties = { padding: 20, fontFamily: 'system-ui', maxWidth: 700, margin: '0 auto', color: '#e0e0e0' }
  const section: React.CSSProperties = { marginBottom: 20, padding: 16, background: '#1e1e1e', borderRadius: 8, border: '1px solid #333' }
  const select: React.CSSProperties = { width: '100%', padding: 10, fontSize: 14, background: '#2a2a2a', color: '#fff', border: '1px solid #444', borderRadius: 4, boxSizing: 'border-box', marginBottom: 10 }
  const btn = (color: string): React.CSSProperties => ({ padding: '10px 20px', fontSize: 14, background: color, color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', marginRight: 8 })

  const statusColor = vadStatus === 'listening' ? '#4caf50' : vadStatus === 'speech' ? '#f44336' : vadStatus === 'processing' ? '#ff9800' : '#888'
  const statusText = vadStatus === 'listening' ? '🎙️ Listening...' : vadStatus === 'speech' ? '🔴 Recording...' : vadStatus === 'processing' ? '⏳ Processing...' : '⏹️ Idle'

  return (
    <div style={box}>
      <h1 style={{ color: '#4a90d9' }}>🎤 Voice Assistant</h1>
      {modelLoadingMsg && <p style={{ color: '#888', fontSize: 13 }}>{modelLoadingMsg}</p>}
      <p style={{ color: '#888', fontSize: 13 }}>
        Stonic-style: Bas bolein — koi command prefix nahi, koi wake word nahi
      </p>

      {/* Profile Status */}
      <div style={{ ...section, background: voiceProfile ? '#1b3a1b' : '#3a2a1b', borderColor: voiceProfile ? '#4caf50' : '#ff9800', padding: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong style={{ color: voiceProfile ? '#4caf50' : '#ff9800' }}>
              {voiceProfile ? `✅ Voice Enrolled (${voiceProfile.sampleCount} samples)` : '⚠️ Voice Not Enrolled'}
            </strong>
          </div>
          <div>
            <button onClick={() => setVerificationEnabled(!verificationEnabled)} style={{ padding: '6px 12px', fontSize: 12, background: verificationEnabled ? '#4caf50' : '#666', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', marginRight: 8 }}>
              {verificationEnabled ? '🔒 Verify ON' : '🔓 Verify OFF'}
            </button>
            {voiceProfile && <button onClick={deleteVoiceProfile} style={{ padding: '6px 12px', fontSize: 12, background: '#c62828', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer' }}>🗑 Delete</button>}
          </div>
        </div>
      </div>

      {/* Enrollment Button */}
      {!voiceProfile && !enrollDialogOpen && (
        <div style={{ ...section, background: '#1b2a3a', borderColor: '#4a90d9' }}>
          <h3>🎓 Voice Enrollment</h3>
          <p style={{ fontSize: 13, color: '#aaa' }}>
            Siri jaisa setup — 5 phrases bolein, aapki awaaz enroll ho jayegi
          </p>
          <button
            onClick={() => {
              setEnrollMode(true)
              setEnrollDialogOpen(true)
              setEnrollPhraseIndex(0)
              enrollPhraseIndexRef.current = 0
              setEnrollSamples([])
              enrollSamplesRef.current = []
              setEnrollComplete(false)
              setEnrollPhraseStatus('idle')

              setTimeout(() => {
                speakText(ENROLL_PHRASES[0])
                setTimeout(() => startVad(), 1500)
              }, 500)
            }}
            disabled={!modelReady}
            style={btn(modelReady ? '#4caf50' : '#444')}
          >
            {modelReady ? '🎤 Voice Enrollment (5 Phrases)' : '⏳ Loading...'}
          </button>
        </div>
      )}

      {/* Siri-Style Enrollment Dialog */}
      {enrollDialogOpen && !enrollComplete && (
        <div style={{ ...section, background: '#1b2a3a', borderColor: '#4a90d9', padding: 24 }}>
          <h2 style={{ margin: '0 0 16px 0', color: '#4a90d9', textAlign: 'center' }}>🎤 Voice Setup</h2>

          <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 20 }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} style={{
                width: 40, height: 40, borderRadius: '50%',
                background: i < enrollSamples.length ? '#4caf50' : i === enrollPhraseIndex ? '#4a90d9' : '#333',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#fff', fontWeight: 'bold', fontSize: 14,
                transition: 'background 0.3s',
              }}>
                {i < enrollSamples.length ? '✓' : i + 1}
              </div>
            ))}
          </div>

          <div style={{ background: '#0d1b2a', padding: 24, borderRadius: 8, marginBottom: 20, textAlign: 'center' }}>
            <p style={{ fontSize: 13, color: '#888', marginBottom: 8 }}>
              Phrase {enrollPhraseIndex + 1} / 5 — Bolein:
            </p>
            <p style={{ fontSize: 22, color: '#4caf50', fontWeight: 'bold', margin: 0 }}>
              "{ENROLL_PHRASES[enrollPhraseIndex]}"
            </p>
          </div>

          <div style={{ textAlign: 'center', fontSize: 14, color: '#aaa' }}>
            {enrollPhraseStatus === 'idle' && '🎙️ Taiyar hain? Bolein...'}
            {enrollPhraseStatus === 'recording' && '🔴 Sun raha hoon...'}
            {enrollPhraseStatus === 'done' && '✅ Shukriya! Agla phrase aa raha hai...'}
          </div>

          <div style={{ marginTop: 20, textAlign: 'center' }}>
            <button
              onClick={() => {
                setEnrollDialogOpen(false)
                setEnrollMode(false)
                setEnrollSamples([])
                enrollSamplesRef.current = []
                setEnrollPhraseIndex(0)
                enrollPhraseIndexRef.current = 0
                setEnrollPhraseStatus('idle')
                stopVad()
                window.speechSynthesis.cancel()
              }}
              style={{
                padding: '8px 16px', fontSize: 13,
                background: 'transparent', color: '#888',
                border: '1px solid #555', borderRadius: 4, cursor: 'pointer',
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Enrollment Complete */}
      {enrollComplete && (
        <div style={{ ...section, background: '#1b3a1b', borderColor: '#4caf50', padding: 24, textAlign: 'center' }}>
          <h2 style={{ margin: '0 0 8px 0', color: '#4caf50' }}>✅ Voice Setup Complete!</h2>
          <p style={{ color: '#aaa', margin: 0 }}>
            Aapki awaaz 5 phrases se enroll ho gayi. Ab aap baat kar sakte hain.
          </p>
          <button
            onClick={() => setEnrollComplete(false)}
            style={{
              marginTop: 16, padding: '10px 24px', fontSize: 14,
              background: '#4caf50', color: '#fff',
              border: 'none', borderRadius: 4, cursor: 'pointer',
            }}
          >
            Theek Hai
          </button>
        </div>
      )}

      {/* Main Control Panel */}
      {!enrollDialogOpen && (
        <div style={{ ...section, background: continuousMode ? '#1b3a1b' : '#2a2a2a', borderColor: continuousMode ? '#4caf50' : '#555', padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div>
              <h3 style={{ margin: 0, color: continuousMode ? '#4caf50' : '#e0e0e0' }}>{continuousMode ? statusText : '🎙️ Voice Assistant'}</h3>
              <p style={{ margin: '4px 0 0 0', fontSize: 12, color: '#888' }}>
                {continuousMode ? (echoSafeMode ? 'Echo-Safe Mode: TTS ke doran mic pause' : 'Full-Duplex Mode: Barge-in enabled') : 'Start dabayein → bas baat karein jaise dost se'}
              </p>
            </div>
            <span style={{ width: 12, height: 12, borderRadius: '50%', background: statusColor, display: 'inline-block' }} />
          </div>

          {!continuousMode ? (
            <button onClick={() => { setContinuousMode(true); setTimeout(() => startVad(), 300) }} disabled={!permissionGranted} style={{ padding: '12px 24px', fontSize: 15, fontWeight: 'bold', background: permissionGranted ? '#4caf50' : '#444', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
              ▶ Start Assistant
            </button>
          ) : (
            <button onClick={() => { setContinuousMode(false); stopVad(); window.speechSynthesis.cancel(); isSpeakingRef.current = false; ttsActiveRef.current = false; speakQueueRef.current = []; setSpeaking(false); setVadStatus('idle') }} style={{ padding: '12px 24px', fontSize: 15, fontWeight: 'bold', background: '#c62828', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
              ⏹ Stop Assistant
            </button>
          )}
        </div>
      )}

      {/* Settings */}
      {!enrollDialogOpen && (
        <div style={{ ...section, background: '#1b2a3a', borderColor: '#4a90d9', padding: 12 }}>
          <h3 style={{ marginTop: 0 }}>⚙️ Settings</h3>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
            <input type="checkbox" id="echoSafe" checked={echoSafeMode} onChange={(e) => setEchoSafeMode(e.target.checked)} style={{ marginRight: 8 }} />
            <label htmlFor="echoSafe" style={{ fontSize: 13 }}>Echo-Safe Mode (Use without Headphones)</label>
          </div>
          <p style={{ fontSize: 11, color: '#888', margin: 0 }}>Agar aap headphone use nahi kar rahe, to ye ON rakhein. TTS ke doran mic pause ho jayega.</p>
          <div style={{ marginTop: 10 }}>
            <label style={{ fontSize: 13 }}>Microphone: </label>
            <select value={selectedDevice} onChange={(e) => setSelectedDevice(e.target.value)} style={{ ...select, marginTop: 4 }} disabled={continuousMode}>
              {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Mic ${d.deviceId.slice(0, 6)}`}</option>)}
            </select>
          </div>
        </div>
      )}

      {/* Status */}
      {!enrollDialogOpen && (
        <div style={{ ...section, background: '#2a2a2a', borderColor: statusColor, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span><strong>Status:</strong> {statusText}</span>
            {similarityScore !== null && <span style={{ color: similarityScore >= 0.5 ? '#4caf50' : '#f44336' }}>🎤 {(similarityScore * 100).toFixed(1)}%</span>}
          </div>
        </div>
      )}

      {userText && !enrollDialogOpen && <div style={{ ...section, background: '#1b2a3a', borderColor: '#4a90d9' }}><h3>🗣️ You said</h3><p>{userText}</p></div>}
      {ackText && !enrollDialogOpen && <div style={{ ...section, background: '#3a2a1b', borderColor: '#ff9800' }}><h3>💬 Ack</h3><p>{ackText}</p></div>}

      {/* ✅ Streaming Reply — word by word */}
      {(streamingReply || replyText) && !enrollDialogOpen && (
        <div style={{ ...section, background: '#1b3a1b', borderColor: '#4caf50' }}>
          <h3>🤖 Reply {detectedLang && `(${detectedLang})`}</h3>
          <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
            {streamingReply || replyText}
            {streamingReply && !replyText && <span style={{ opacity: 0.5, marginLeft: 2 }}>▌</span>}
          </p>
          {toolsUsed.length > 0 && <p style={{ fontSize: 12, color: '#888', marginTop: 8 }}>🔧 {toolsUsed.join(', ')}</p>}
        </div>
      )}

      {speaking && !enrollDialogOpen && <div style={{ ...section, background: '#2a1b3a', borderColor: '#9c27b0' }}>🔊 <strong>Speaking…</strong></div>}
      {error && permissionGranted && !enrollDialogOpen && <div style={{ ...section, background: '#3a1b1b', borderColor: '#f44336' }}><strong>{error}</strong></div>}
    </div>
  )
}