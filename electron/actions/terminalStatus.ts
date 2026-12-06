import { getInteractiveTerminalStatus } from '../core/interactiveTerminal'

export const GET_TERMINAL_STATUS_TOOL = {
  name: 'get_terminal_status',
  description:
    'Checks whether the shared PowerShell terminal is ready, at a prompt, running an AI or manual command, or holding unsubmitted input. This is read-only and does not change the terminal.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}

export async function getTerminalStatus(): Promise<string> {
  const status = getInteractiveTerminalStatus()
  console.info(
    `[Terminal] Status inspected: state=${status.processState}, atPrompt=${status.shellAtPrompt}, aiRunning=${Boolean(status.aiCommand)}, manualRunning=${status.manualCommandRunning}, input=${status.unsubmittedInput.state}, inputChars=${status.unsubmittedInput.characterCount}.`,
  )
  return JSON.stringify(status)
}
