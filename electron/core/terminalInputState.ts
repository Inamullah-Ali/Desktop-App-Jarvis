export type UnsubmittedInputState = 'none' | 'tracked' | 'unknown'

function isTerminalReply(data: string, escape: string): boolean {
  const csi = data.startsWith(`${escape}[`) ? data.slice(2) : ''
  if (
    /^(?:\?[0-9;]*|>[0-9;]*)c$/.test(csi)
    || /^\??\d+n$/.test(csi)
    || /^\??\d+;\d+R$/.test(csi)
    || /^\d+(?:;\d+)*t$/.test(csi)
    || /^\?[0-9;]*u$/.test(csi)
    || /^[IO]$/.test(csi)
  ) {
    return true
  }
  const osc = `${escape}]`
  return data.startsWith(osc) && (data.endsWith('\u0007') || data.endsWith(`${escape}\\`))
}

export class TerminalInputTracker {
  private characterCount = 0
  private unknown = false

  get hasUnsubmittedInput(): boolean {
    return this.unknown || this.characterCount > 0
  }

  get status(): { state: UnsubmittedInputState; characterCount: number } {
    return {
      state: this.unknown ? 'unknown' : this.characterCount > 0 ? 'tracked' : 'none',
      characterCount: this.characterCount,
    }
  }

  reset(): void {
    this.characterCount = 0
    this.unknown = false
  }

  update(data: string): 'submit' | 'clear' | 'edit' {
    const escape = String.fromCharCode(27)
    if (isTerminalReply(data, escape)) return 'edit'
    if (data.includes('\r') || data.includes('\n') || data === '\u0003') {
      this.reset()
      return 'submit'
    }
    if (data === '\u0015' || data === '\u001b') {
      this.reset()
      return 'clear'
    }
    const csiInput = data.startsWith(`${escape}[`) ? data.slice(2) : ''
    if (/^[0-9;]*[CDFH]$/.test(csiInput) || /^[1245678]~$/.test(csiInput) || data === '\u0001' || data === '\u0005') {
      return 'edit'
    }
    if (data === '\u007f' || data === '\b') {
      if (!this.unknown) this.characterCount = Math.max(0, this.characterCount - 1)
      return 'edit'
    }
    if (Array.from(data).some((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 0x20 || code === 0x7f
    })) {
      this.unknown = true
      return 'edit'
    }
    this.characterCount += Array.from(data).length
    return 'edit'
  }
}
