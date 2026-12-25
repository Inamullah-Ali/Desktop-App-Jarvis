import { useEffect, useRef, useState } from 'react'
import { addDoc, collection, doc, getDoc, onSnapshot, query, updateDoc, where } from 'firebase/firestore'
import { db } from '../../electron/core/firebase'

type ShareStatus = { state: string; message: string }

export default function MobileScreenShareBridge({ uid }: { uid: string }) {
  const previewRef = useRef<HTMLVideoElement>(null)
  const [stream, setStream] = useState<MediaStream | null>(null)
  const [status, setStatus] = useState<ShareStatus>({
    state: 'waiting',
    message: 'Waiting for mobile request'
  })
  const appStartTime = useRef(Date.now())

  useEffect(() => {
    const preview = previewRef.current
    if (!preview) return
    preview.srcObject = stream
    if (stream) void preview.play().catch(() => {})
  }, [stream])

  useEffect(() => {
    let active = true
    let activeSessionId: string | null = null
    let offerGeneration = 0
    let pc: RTCPeerConnection | null = null
    let capturedStream: MediaStream | null = null
    let statsInterval: ReturnType<typeof setInterval> | null = null
    let pendingCandidates: RTCIceCandidateInit[] = []
    let unsubscribeSession: (() => void) | null = null
    let unsubscribeMobileCandidates: (() => void) | null = null

    const closeConnection = () => {
      if (statsInterval) clearInterval(statsInterval)
      statsInterval = null
      unsubscribeSession?.()
      unsubscribeSession = null
      unsubscribeMobileCandidates?.()
      unsubscribeMobileCandidates = null
      pc?.close()
      pc = null
      capturedStream?.getTracks().forEach((track) => track.stop())
      capturedStream = null
      pendingCandidates = []
      if (active) setStream(null)
    }

    const handleOffer = async (sessionId: string, offer: RTCSessionDescriptionInit) => {
      const generation = ++offerGeneration
      const isCurrent = () => active && generation === offerGeneration
      activeSessionId = sessionId
      closeConnection()
      activeSessionId = sessionId
      setStatus({ state: 'preparing', message: 'Preparing desktop capture' })
      const sessionRef = doc(db, 'screen_mirror_sessions', sessionId)

      try {
        await updateDoc(sessionRef, { status: 'preparing' })
        const current = await getDoc(sessionRef)
        if (!isCurrent() || !current.exists() || current.data().status !== 'preparing') return
      } catch (error) {
        if (!isCurrent()) return
        setStatus({ state: 'error', message: `Could not accept the screen-sharing request: ${error instanceof Error ? error.message : String(error)}` })
        return
      }

      unsubscribeSession = onSnapshot(sessionRef, (snapshot) => {
        if (activeSessionId !== sessionId) return
        const sessionStatus = snapshot.data()?.status
        if (!snapshot.exists() || sessionStatus === 'stopped' || sessionStatus === 'failed') {
          offerGeneration += 1
          activeSessionId = null
          closeConnection()
          setStatus({
            state: sessionStatus === 'failed' ? 'error' : 'waiting',
            message: snapshot.data()?.error || 'Mobile stopped screen sharing'
          })
        }
      })

      try {
        const sourceId = await window.jarvis.getScreenSource(true)
        if (!isCurrent()) return
        if (!sourceId) throw new Error('No desktop screen source was found')
        capturedStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: sourceId,
              maxWidth: 1280,
              maxHeight: 720,
              maxFrameRate: 30
            }
          } as MediaTrackConstraints
        })
        if (!isCurrent()) {
          capturedStream.getTracks().forEach((track) => track.stop())
          capturedStream = null
          return
        }
      } catch (error) {
        if (!isCurrent()) return
        setStatus({ state: 'error', message: `Desktop screen capture failed: ${error instanceof Error ? error.message : String(error)}` })
        void updateDoc(sessionRef, { status: 'failed', error: String(error) }).catch(() => {})
        return
      }

      setStream(capturedStream)
      setStatus({ state: 'connecting', message: 'Screen captured; connecting to mobile' })

      try {
        const connection = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
        pc = connection
        capturedStream!.getVideoTracks().forEach((track) => connection.addTrack(track, capturedStream!))

        connection.onicecandidate = (event) => {
          if (event.candidate && isCurrent()) {
            void addDoc(collection(sessionRef, 'desktopCandidates'), event.candidate.toJSON()).catch(() => {})
          }
        }
        connection.onconnectionstatechange = () => {
          if (!isCurrent()) return
          if (connection.connectionState === 'connected') {
            setStatus({ state: 'sharing', message: 'Sending desktop video to mobile' })
          } else if (connection.connectionState === 'failed') {
            setStatus({ state: 'error', message: 'WebRTC connection failed' })
          }
        }

        await connection.setRemoteDescription(new RTCSessionDescription(offer))
        unsubscribeMobileCandidates = onSnapshot(collection(sessionRef, 'mobileCandidates'), (snapshot) => {
          snapshot.docChanges().forEach((change) => {
            if (change.type !== 'added' || !isCurrent()) return
            const candidate = change.doc.data() as RTCIceCandidateInit
            if (connection.remoteDescription) {
              void connection.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {})
            } else {
              pendingCandidates.push(candidate)
            }
          })
        })
        for (const candidate of pendingCandidates) await connection.addIceCandidate(new RTCIceCandidate(candidate))
        pendingCandidates = []

        const answer = await connection.createAnswer()
        await connection.setLocalDescription(answer)
        if (!isCurrent()) return
        await updateDoc(sessionRef, { answer: connection.localDescription?.toJSON(), status: 'answered' })
      } catch (error) {
        if (!isCurrent()) return
        const message = error instanceof Error ? error.message : String(error)
        setStatus({ state: 'error', message: `WebRTC setup failed: ${message}` })
        void updateDoc(sessionRef, { status: 'failed', error: message }).catch(() => {})
      }
    }

    const unsubscribeRequests = onSnapshot(
      query(collection(db, 'screen_mirror_sessions'), where('userId', '==', uid)),
      (snapshot) => {
        snapshot.docChanges().forEach((change) => {
          if (activeSessionId) return
          const data = change.doc.data()
          const createdAt = Number(data.createdAt)
          if (data.status !== 'waiting') return
          if (!Number.isFinite(createdAt) || createdAt <= appStartTime.current || Date.now() - createdAt > 120_000) {
            void updateDoc(change.doc.ref, {
              status: 'failed',
              error: 'Screen-sharing request expired because the desktop was unavailable.'
            }).catch(() => {})
            return
          }
          const offer = data.offer as RTCSessionDescriptionInit | undefined
          if (offer) void handleOffer(change.doc.id, offer)
        })
      },
      (error) => setStatus({ state: 'error', message: `Firebase signaling failed: ${error.message}` })
    )

    return () => {
      active = false
      unsubscribeRequests()
      closeConnection()
    }
  }, [uid])

  return (
    <aside className={`screen-share-status screen-share-status--${status.state}`} role="status" aria-live="polite">
      <div className="screen-share-status__heading">
        <span className="screen-share-status__indicator" />
        <strong>Screen share</strong>
      </div>
      {stream ? (
        <video ref={previewRef} className="screen-share-status__preview" muted autoPlay playsInline />
      ) : (
        <div className="screen-share-status__placeholder">Desktop preview appears when a request arrives</div>
      )}
      <span className="screen-share-status__message">{status.message}</span>
    </aside>
  )
}
