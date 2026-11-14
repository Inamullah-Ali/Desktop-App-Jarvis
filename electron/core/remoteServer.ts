// electron/core/remoteServer.ts
import { nowMillis } from '../../lib/date'
import { collection, query, where, onSnapshot, doc, getDocs, getDoc, setDoc, updateDoc, type DocumentReference } from 'firebase/firestore'
import { db } from './firebase'
import { chatSession } from './chatSession'
import { WebSocketServer, WebSocket } from 'ws'
import { app, BrowserWindow, ipcMain } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'

// Nut.js ko dynamic import kar rahe hain (Vite build issue se bachne ke liye)
let nutModule: any = null
async function getNut() {
  if (!nutModule) {
    nutModule = await import('@nut-tree-fork/nut-js')
  }
  return nutModule
}

const APP_START_TIME = nowMillis()
const TWO_MINUTES_AGO = APP_START_TIME - 2 * 60 * 1000

const activeListeners = new Set<string>()
const processedMessageIds = new Set<string>()
const processedCommandIds = new Set<string>()
let activeRemoteControlUserId: string | null = null
let activeRemoteControlToken: string | null = null
let unsubscribeRemoteCommandListener: (() => void) | null = null
let commandExecutionQueue: Promise<void> = Promise.resolve()
let cursorVisibilityProcess: ChildProcess | null = null
let cursorVisibilityTimer: ReturnType<typeof setTimeout> | null = null

const cursorVisibilityScript = `
$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class JarvisRemoteCursor {
  [StructLayout(LayoutKind.Sequential)]
  private struct ICONINFO {
    public bool fIcon;
    public uint xHotspot;
    public uint yHotspot;
    public IntPtr hbmMask;
    public IntPtr hbmColor;
  }

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool SetSystemCursor(IntPtr cursor, uint id);
  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr CreateIconIndirect(ref ICONINFO iconInfo);
  [DllImport("gdi32.dll", SetLastError = true)]
  private static extern IntPtr CreateBitmap(int width, int height, uint planes, uint bitsPerPixel, byte[] bits);
  [DllImport("gdi32.dll")]
  private static extern bool DeleteObject(IntPtr handle);
  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool SystemParametersInfo(uint action, uint parameter, IntPtr value, uint flags);
  [DllImport("user32.dll")]
  private static extern bool DestroyCursor(IntPtr cursor);

  private static readonly uint[] CursorIds = new uint[] {
    32512, 32513, 32514, 32515, 32516, 32640, 32641, 32642, 32643,
    32644, 32645, 32646, 32648, 32649, 32650, 32651, 32671, 32672
  };

  public static int Hide() {
    byte[] maskBits = new byte[] { 0x80, 0x00 };
    byte[] colorBits = new byte[] { 0x00, 0x00, 0x00, 0x00 };
    int replaced = 0;
    try {
      foreach (uint id in CursorIds) {
        IntPtr mask = CreateBitmap(1, 1, 1, 1, maskBits);
        IntPtr color = CreateBitmap(1, 1, 1, 32, colorBits);
        if (mask == IntPtr.Zero || color == IntPtr.Zero) {
          if (mask != IntPtr.Zero) DeleteObject(mask);
          if (color != IntPtr.Zero) DeleteObject(color);
          throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not create transparent cursor bitmaps.");
        }

        ICONINFO info = new ICONINFO {
          fIcon = false,
          xHotspot = 0,
          yHotspot = 0,
          hbmMask = mask,
          hbmColor = color
        };
        IntPtr cursor = CreateIconIndirect(ref info);
        DeleteObject(mask);
        DeleteObject(color);
        if (cursor == IntPtr.Zero) {
          throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not create a transparent cursor.");
        }
        if (!SetSystemCursor(cursor, id)) {
          DestroyCursor(cursor);
          continue;
        }
        replaced++;
      }
      if (replaced == 0) throw new InvalidOperationException("Windows did not replace any system cursors.");
      return replaced;
    } catch {
      Restore();
      throw;
    }
  }

  public static void Restore() {
    if (!SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0)) {
      throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not restore the system cursors.");
    }
  }
}
'@
Add-Type -TypeDefinition $source
$hidden = $false
try {
  while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -eq 'hide' -and -not $hidden) {
      [void][JarvisRemoteCursor]::Hide()
      $hidden = $true
    } elseif ($line -eq 'show' -and $hidden) {
      [JarvisRemoteCursor]::Restore()
      $hidden = $false
    }
  }
} finally {
  if ($hidden) { [JarvisRemoteCursor]::Restore() }
}
`

function showRemoteCursor() {
  if (cursorVisibilityTimer) clearTimeout(cursorVisibilityTimer)
  cursorVisibilityTimer = null

  if (process.platform !== 'win32' || !cursorVisibilityProcess?.stdin?.writable) return
  cursorVisibilityProcess.stdin.write('show\n')
}

function hideRemoteCursor() {
  if (process.platform !== 'win32') return

  if (!cursorVisibilityProcess || cursorVisibilityProcess.killed) {
    const encodedScript = Buffer.from(cursorVisibilityScript, 'utf16le').toString('base64')
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodedScript,
    ], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
    cursorVisibilityProcess = child
    child.stderr?.on('data', (data: Buffer) => {
      console.error('[Remote] Cursor visibility helper failed:', data.toString().trim())
    })
    child.on('error', (error) => {
      console.error('[Remote] Could not start the cursor visibility helper:', error)
      if (cursorVisibilityProcess === child) cursorVisibilityProcess = null
    })
    child.on('exit', () => {
      if (cursorVisibilityProcess === child) cursorVisibilityProcess = null
    })
  }

  if (cursorVisibilityProcess.stdin?.writable) {
    cursorVisibilityProcess.stdin.write('hide\n')
  }
  if (cursorVisibilityTimer) clearTimeout(cursorVisibilityTimer)
  cursorVisibilityTimer = setTimeout(showRemoteCursor, 1200)
}

app.on('before-quit', () => {
  showRemoteCursor()
  cursorVisibilityProcess?.stdin?.end()
})

export function setRemoteControlUser(userId: string | null, token: string | null) {
  if (activeRemoteControlUserId === userId && activeRemoteControlToken === token) return

  unsubscribeRemoteCommandListener?.()
  unsubscribeRemoteCommandListener = null
  activeRemoteControlUserId = userId
  activeRemoteControlToken = userId ? token : null
  wss?.clients.forEach((client) => client.close(1008, 'Remote-control account changed'))

  if (userId) unsubscribeRemoteCommandListener = listenToCommandsForUser(userId)
}

function isValidRemoteControlToken(candidate: unknown): boolean {
  if (typeof candidate !== 'string' || !activeRemoteControlToken) return false
  const expected = Buffer.from(activeRemoteControlToken, 'hex')
  const received = Buffer.from(candidate, 'hex')
  return expected.length === received.length && timingSafeEqual(expected, received)
}

function waitForMobileAcknowledgment(acknowledgmentRef: DocumentReference): Promise<void> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {}
    const timeout = setTimeout(() => {
      unsubscribe()
      console.warn('[Remote] Mobile acknowledgment was not confirmed; continuing with the command')
      resolve()
    }, 15_000)

    unsubscribe = onSnapshot(
      acknowledgmentRef,
      (snapshot) => {
        if (snapshot.data()?.acknowledged !== true) return
        clearTimeout(timeout)
        unsubscribe()
        resolve()
      },
      (error) => {
        clearTimeout(timeout)
        unsubscribe()
        reject(error)
      },
    )
  })
}

let wss: WebSocketServer | null = null

// ✅ WebRTC signaling ke liye active WebSocket connections
const activeWsClients = new Set<WebSocket>()

export function startRemoteServer() {
  console.log('[Remote] 🚀 Firebase Listener Started')

  // ✅ 1. Local WebSocket Server
  wss = new WebSocketServer({ port: 8080 })
  console.log('[Remote] ⚡ Local WebSocket Server running on ws://0.0.0.0:8080')

  wss.on('connection', (ws) => {
    console.log('[Remote] 📱 Mobile connected via Local WebSocket')
    let authorized = false
    const authenticationTimeout = setTimeout(() => {
      if (!authorized) ws.close(1008, 'Remote-control authentication required')
    }, 10_000)

    ws.on('close', () => {
      clearTimeout(authenticationTimeout)
      console.log('[Remote] 📴 Mobile disconnected from WebSocket')
      activeWsClients.delete(ws)
    })

    ws.on('message', async (data) => {
      try {
        const cmdData = JSON.parse(data.toString())

        if (!authorized) {
          if (cmdData.type !== 'authenticate' || !isValidRemoteControlToken(cmdData.token)) {
            ws.close(1008, 'Remote-control authentication failed')
            return
          }

          authorized = true
          clearTimeout(authenticationTimeout)
          activeWsClients.add(ws)
          ws.send(JSON.stringify({ type: 'authenticated' }))
          return
        }

        // ═══ WebRTC Signaling (Mobile → Desktop Renderer) ═══
        if (cmdData.type === 'webrtc_offer') {
          console.log('[Remote] 📺 WebRTC Offer received from Mobile')
          BrowserWindow.getAllWindows().forEach(w => {
            w.webContents.send('webrtc_offer', cmdData.offer)
          })
          return
        }

        if (cmdData.type === 'webrtc_ice') {
          console.log('[Remote] 🧊 WebRTC ICE received from Mobile')
          BrowserWindow.getAllWindows().forEach(w => {
            w.webContents.send('webrtc_ice', cmdData.candidate)
          })
          return
        }

        // ═══ Mouse/Keyboard Commands ═══
        await executeCommand(cmdData, true)
      } catch (err) {
        console.error('[WS Command Error]:', err)
      }
    })
  })

  // ✅ 2. IPC Handlers (React se answer/ice receive karke mobile ko bhejna)
  ipcMain.handle('webrtc:send-answer', (_e, answer) => {
    console.log('[Remote] 📤 Sending WebRTC Answer to Mobile')
    let sent = false
    activeWsClients.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'webrtc_answer', answer }))
        sent = true
      }
    })
    if (!sent) throw new Error('No active mobile WebSocket connection to receive the WebRTC answer')
    return true
  })

  ipcMain.handle('webrtc:send-ice', (_e, candidate) => {
    console.log('[Remote] 📤 Sending ICE candidate to Mobile')
    let sent = false
    activeWsClients.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'webrtc_ice', candidate }))
        sent = true
      }
    })
    if (!sent) throw new Error('No active mobile WebSocket connection to receive the ICE candidate')
    return true
  })

  // ✅ 3. Firebase Listener
  const qSessions = query(
    collection(db, 'pairing_sessions'),
    where('status', '==', 'paired')
  )

  onSnapshot(qSessions, (snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type === 'added' || change.type === 'modified') {
        const sessionData = change.doc.data()
        const userId = sessionData.userId

        if (!userId) return
        if (activeListeners.has(userId)) return
        activeListeners.add(userId)

        console.log(`[Remote] 👂 Starting listener for user: ${userId}`)

        listenToMessagesForUser(userId)
        processPendingMessages(userId)
      }
    })
  })
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ CORE COMMAND EXECUTOR (Mouse, Keyboard, Scroll, Drag)
// ══════════════════════════════════════════════════════════════════════════
async function executeCommand(cmdData: any, isLocal: boolean) {
  hideRemoteCursor()
  const execution = commandExecutionQueue.then(() => executeCommandNow(cmdData, isLocal))
  commandExecutionQueue = execution.then(() => undefined, () => undefined)
  await execution
}

async function executeCommandNow(cmdData: any, isLocal: boolean) {
  try {
    const nut = await getNut()
    const { mouse, keyboard, Point, Button, Key } = nut

    mouse.config.mouseSpeed = isLocal ? 6000 : 3000
    console.log(`[Remote] 🖱️ Executing: ${cmdData.type}`)

    if (cmdData.type === 'mouse_move') {
      const currentPos = await mouse.getPosition()
      await mouse.setPosition(new Point(
        currentPos.x + Math.round(cmdData.dx),
        currentPos.y + Math.round(cmdData.dy)
      ))
    }
    else if (cmdData.type === 'screen_control') {
      if (
        typeof cmdData.x !== 'number'
        || !Number.isFinite(cmdData.x)
        || cmdData.x < 0
        || cmdData.x > 1
        || typeof cmdData.y !== 'number'
        || !Number.isFinite(cmdData.y)
        || cmdData.y < 0
        || cmdData.y > 1
      ) {
        throw new Error('Screen tap coordinates must be normalized values between 0 and 1.')
      }

      const width = await nut.screen.width()
      const height = await nut.screen.height()
      if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
        throw new Error('Could not determine the desktop screen dimensions.')
      }

      const position = new Point(
        Math.round(cmdData.x * (width - 1)),
        Math.round(cmdData.y * (height - 1)),
      )

      if (cmdData.action === 'move') {
        await mouse.setPosition(position)
      } else if (cmdData.action === 'mouse_down') {
        await mouse.setPosition(position)
        await mouse.pressButton(Button.LEFT)
      } else if (cmdData.action === 'mouse_up') {
        await mouse.setPosition(position)
        await mouse.releaseButton(Button.LEFT)
      } else if (cmdData.action === 'click') {
        await mouse.setPosition(position)
        await mouse.click(Button.LEFT)
      } else if (cmdData.action === 'double_click') {
        await mouse.setPosition(position)
        await mouse.doubleClick(Button.LEFT)
      } else if (cmdData.action === 'right_click') {
        await mouse.setPosition(position)
        await mouse.click(Button.RIGHT)
      } else if (cmdData.action === 'scroll') {
        if (
          typeof cmdData.dy !== 'number'
          || !Number.isFinite(cmdData.dy)
          || Math.abs(cmdData.dy) > 1200
        ) {
          throw new Error('Screen scroll distance must be a finite value between -1200 and 1200.')
        }
        await mouse.setPosition(position)
        if (cmdData.dy > 0) await mouse.scrollDown(cmdData.dy)
        else if (cmdData.dy < 0) await mouse.scrollUp(Math.abs(cmdData.dy))
      } else {
        throw new Error(`Unsupported screen control action: ${String(cmdData.action)}`)
      }
    }
    else if (cmdData.type === 'click') {
      const btn = cmdData.button === 'right' ? Button.RIGHT
        : (cmdData.button === 'middle' ? Button.MIDDLE : Button.LEFT)
      await mouse.click(btn)
    }
    else if (cmdData.type === 'mouse_down') {
      await mouse.pressButton(Button.LEFT)
    }
    else if (cmdData.type === 'mouse_up') {
      await mouse.releaseButton(Button.LEFT)
    }
    else if (cmdData.type === 'scroll') {
      if (cmdData.dy > 0) await mouse.scrollDown(cmdData.dy)
      else await mouse.scrollUp(Math.abs(cmdData.dy))
    }
    else if (cmdData.type === 'type') {
      await keyboard.type(cmdData.text)
    }
    else if (cmdData.type === 'key') {
      if (cmdData.key === 'ENTER') await keyboard.pressKey(Key.Enter)
      else if (cmdData.key === 'ESC') await keyboard.pressKey(Key.Escape)
      else if (cmdData.key === 'TAB') await keyboard.pressKey(Key.Tab)
    }
  } catch (err: any) {
    console.error('[Remote] Command execution failed:', err?.message || err)
  }
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ FIREBASE COMMANDS LISTENER (Cloud Fallback)
// ══════════════════════════════════════════════════════════════════════════
function listenToCommandsForUser(userId: string): () => void {
  const q = query(
    collection(db, 'commands'),
    where('userId', '==', userId)
  )

  return onSnapshot(q, (snapshot) => {
    snapshot.docChanges().forEach(async (change) => {
      if (change.type === 'added') {
        const cmdData = change.doc.data()
        const cmdId = change.doc.id

        if (cmdData.processed) return
        if (
          typeof cmdData.timestamp !== 'number'
          || !Number.isFinite(cmdData.timestamp)
          || cmdData.timestamp <= APP_START_TIME
        ) {
          console.log(`[Remote] Discarding stale offline command: ${cmdId}`)
          try {
            await updateDoc(change.doc.ref, { processed: true })
          } catch (error) {
            console.error(`[Remote] Could not discard stale offline command ${cmdId}:`, error)
          }
          return
        }
        if (processedCommandIds.has(cmdId)) return
        processedCommandIds.add(cmdId)

        try {
          await executeCommand(cmdData, false)
          await updateDoc(change.doc.ref, { processed: true })
        } catch (err: any) {
          console.error('[Remote Command Error]:', err?.message || err)
        }
      }
    })
  })
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ CHAT MESSAGES LISTENER
// ══════════════════════════════════════════════════════════════════════════
function listenToMessagesForUser(userId: string) {
  const q = query(
    collection(db, 'messages'),
    where('userId', '==', userId)
  )

  onSnapshot(q, (snapshot) => {
    snapshot.docChanges().forEach(async (change) => {
      if (change.type === 'added') {
        const msgData = change.doc.data()
        const msgId = change.doc.id

        if (msgData.from !== 'phone') return
        if (typeof msgData.timestamp !== 'number' || !Number.isFinite(msgData.timestamp)
          || msgData.timestamp < APP_START_TIME) return
        if (msgData.processed) return
        if (processedMessageIds.has(msgId)) return

        processedMessageIds.add(msgId)
        console.log(`[Remote] 📱 New message: ${msgData.content}`)

        try {
          const reply = await chatSession.send(msgData.content, async (acknowledgment) => {
            const acknowledgmentRef = doc(db, 'messages', `remote-ack-${msgId}`)
            const existing = await getDoc(acknowledgmentRef)
            if (!existing.exists()) {
              await setDoc(acknowledgmentRef, {
                userId,
                from: 'desktop',
                role: 'assistant',
                kind: 'acknowledgment',
                content: acknowledgment,
                timestamp: nowMillis(),
                replyTo: msgId,
                inputMode: msgData.inputMode || 'text',
                acknowledged: false,
              })
            }
            await waitForMobileAcknowledgment(acknowledgmentRef)
          }, undefined, undefined, {
            persistToFirestore: false,
            userTimestamp: msgData.timestamp,
          })
          await setDoc(doc(db, 'messages', `remote-reply-${msgId}`), {
            userId: userId,
            from: 'desktop',
            role: 'assistant',
            content: reply.text,
            timestamp: reply.messageTimestamp ?? nowMillis(),
            processed: true,
            replyTo: msgId
          })
          await updateDoc(change.doc.ref, { processed: true })
          console.log('[Remote] ✅ Reply sent')
        } catch (e) {
          console.error('[Remote] Error:', e)
        }
      }
    })
  })
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ OFFLINE QUEUE PROCESS
// ══════════════════════════════════════════════════════════════════════════
async function processPendingMessages(userId: string) {
  console.log('[Remote] 🔄 Checking for pending messages...')

  try {
    const q = query(
      collection(db, 'messages'),
      where('userId', '==', userId),
      where('from', '==', 'phone'),
      where('processed', '==', false)
    )

    const snapshot = await getDocs(q)

    const recentMessages = snapshot.docs
      .filter((doc) => {
        const data = doc.data()
        return data.timestamp >= TWO_MINUTES_AGO && data.timestamp <= APP_START_TIME
      })
      .sort((a, b) => a.data().timestamp - b.data().timestamp)

    if (recentMessages.length === 0) {
      console.log('[Remote] ✅ No pending messages found.')
      return
    }

    for (const messageDoc of recentMessages) {
      if (processedMessageIds.has(messageDoc.id)) continue
      processedMessageIds.add(messageDoc.id)

      console.log(`[Remote] 📱 Processing offline message: ${messageDoc.data().content}`)
      try {
        const messageData = messageDoc.data()
        const reply = await chatSession.send(messageData.content, async (acknowledgment) => {
          const acknowledgmentRef = doc(db, 'messages', `remote-ack-${messageDoc.id}`)
          const existing = await getDoc(acknowledgmentRef)
          if (!existing.exists()) {
            await setDoc(acknowledgmentRef, {
              userId,
              from: 'desktop',
              role: 'assistant',
              kind: 'acknowledgment',
              content: acknowledgment,
              timestamp: nowMillis(),
              replyTo: messageDoc.id,
              inputMode: messageData.inputMode || 'text',
              acknowledged: false,
            })
          }
          await waitForMobileAcknowledgment(acknowledgmentRef)
        }, undefined, undefined, {
          persistToFirestore: false,
          userTimestamp: messageData.timestamp,
        })
        await setDoc(doc(db, 'messages', `remote-reply-${messageDoc.id}`), {
          userId: userId,
          from: 'desktop',
          role: 'assistant',
          content: reply.text,
          timestamp: reply.messageTimestamp ?? nowMillis(),
          processed: true,
          replyTo: messageDoc.id
        })
        await updateDoc(messageDoc.ref, { processed: true })
      } catch (e) {
        console.error('[Remote] Error processing offline message:', e)
      }
    }
  } catch (error: any) {
    console.log('[Remote] ⚠️ Pending query error:', error.message?.slice(0, 100))
  }
}