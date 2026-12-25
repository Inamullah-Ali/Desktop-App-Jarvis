import { useEffect, useRef, useState } from 'react'
import { Terminal } from 'xterm'
import { FitAddon } from 'xterm-addon-fit'
import 'xterm/css/xterm.css'

interface InteractiveTerminalProps {
  visible: boolean
}

export default function InteractiveTerminal({ visible }: InteractiveTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const lastAiEntryIdRef = useRef(0)
  const [initialized, setInitialized] = useState(false)
  const [commandBusy, setCommandBusy] = useState(false)

  useEffect(() => {
    if (visible) setInitialized(true)
  }, [visible])

  useEffect(() => {
    if (!initialized) return
    const container = containerRef.current
    if (!container) return

    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      disableStdin: true,
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 13,
      scrollback: 5_000,
      theme: {
        background: '#1e1e1e',
        foreground: '#d4d4d4',
        cursor: '#d4d4d4',
        selectionBackground: '#264f78',
      },
    })
    const fitAddon = new FitAddon()
    fitAddonRef.current = fitAddon
    terminal.loadAddon(fitAddon)
    terminal.open(container)
    terminalRef.current = terminal

    let lastSize = ''
    const fitAndResize = () => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return
      fitAddon.fit()
      const size = `${terminal.cols}:${terminal.rows}`
      if (size === lastSize) return
      lastSize = size
      void window.jarvis.resizeTerminal(terminal.cols, terminal.rows).catch((error: unknown) => {
        console.error('[AI terminal] Could not resize the shell:', error)
      })
    }

    const observer = new ResizeObserver(fitAndResize)
    observer.observe(container)
    const inputSubscription = terminal.onData((data) => window.jarvis.sendTerminalKeystroke(data))
    const unsubscribeTerminalData = window.jarvis.onTerminalIncomingData((data) => terminal.write(data))
    const unsubscribeCommandState = window.jarvis.onTerminalCommandState(setCommandBusy)
    const unsubscribeExit = window.jarvis.onTerminalExit(({ exitCode }) => {
      terminal.writeln(`\r\n[PowerShell exited with code ${exitCode}]`)
    })
    const unsubscribeAiOutput = window.jarvis.onAiTerminalData((entry) => {
      if (entry.id <= lastAiEntryIdRef.current) return
      lastAiEntryIdRef.current = entry.id
      terminal.write(`\r\n[${entry.stream}] ${entry.text}`)
    })
    const unsubscribeClear = window.jarvis.onAiTerminalCleared(() => terminal.clear())

    fitAndResize()
    terminal.focus()
    void window.jarvis.startTerminal(terminal.cols, terminal.rows).then(
      () => {
        if (terminalRef.current !== terminal) return
        terminal.options.disableStdin = false
        terminal.focus()
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        terminal.writeln(`\r\n[Could not start PowerShell: ${message}]`)
        console.error('[AI terminal] Could not start PowerShell:', error)
      },
    )

    return () => {
      observer.disconnect()
      inputSubscription.dispose()
      unsubscribeTerminalData()
      unsubscribeCommandState()
      unsubscribeExit()
      unsubscribeAiOutput()
      unsubscribeClear()
      terminalRef.current = null
      fitAddonRef.current = null
      terminal.dispose()
    }
  }, [initialized])

  useEffect(() => {
    const terminal = terminalRef.current
    if (!visible || !initialized || !terminal) return
    const fitFrame = window.requestAnimationFrame(() => {
      const container = containerRef.current
      if (!container || container.clientWidth === 0 || container.clientHeight === 0) return
      fitAddonRef.current?.fit()
      void window.jarvis.resizeTerminal(terminal.cols, terminal.rows).catch((error: unknown) => {
        console.error('[AI terminal] Could not resize the shell:', error)
      })
      terminal.focus()
    })
    let active = true
    void window.jarvis.getAiTerminalState()
      .then(({ entries }) => {
        if (!active || terminalRef.current !== terminal) return
        entries.forEach((entry) => {
          if (entry.id <= lastAiEntryIdRef.current) return
          lastAiEntryIdRef.current = entry.id
          terminal.write(`\r\n[${entry.stream}] ${entry.text}`)
        })
      })
      .catch((error: unknown) => {
        console.error('[AI terminal] Could not restore command output:', error)
      })
    return () => {
      active = false
      window.cancelAnimationFrame(fitFrame)
    }
  }, [initialized, visible])

  return (
    <div className="chat-ai-terminal-body">
      {commandBusy && <div className="chat-ai-terminal-status">AI command running - press Ctrl+C to interrupt.</div>}
      <div
        className="chat-ai-terminal-xterm"
        ref={containerRef}
        aria-label="Interactive PowerShell terminal"
        onClick={() => terminalRef.current?.focus()}
      />
    </div>
  )
}
