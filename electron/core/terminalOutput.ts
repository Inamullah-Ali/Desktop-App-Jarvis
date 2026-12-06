const MAX_TERMINAL_OUTPUT_LINES = 50

export function truncateTerminalOutput(output: string): string {
  const lines = output.trimEnd().split(/\r?\n/)
  if (lines.length <= MAX_TERMINAL_OUTPUT_LINES) return output
  const omittedLines = lines.length - MAX_TERMINAL_OUTPUT_LINES
  return `[${omittedLines} earlier output lines omitted; showing the last ${MAX_TERMINAL_OUTPUT_LINES}.]\n${lines.slice(-MAX_TERMINAL_OUTPUT_LINES).join('\n')}`
}
