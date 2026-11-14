import { setJarvisWindowState } from '../core/windowState'

export const JARVIS_WINDOW_CONTROL_TOOL = {
  name: 'jarvis_window_control',
  description:
    'Minimizes Jarvice and keeps it minimized until the user explicitly asks to maximize it, or maximizes Jarvice and clears that persistent minimize request.',
  parameters: {
    type: 'OBJECT',
    properties: {
      state: {
        type: 'STRING',
        description: 'Use minimize when the user asks Jarvice to stay minimized; use maximize when they ask to restore/maximize it.',
        enum: ['minimize', 'maximize'],
      },
    },
    required: ['state'],
  },
}

export async function controlJarvisWindow(args: Record<string, unknown>): Promise<string> {
  const state = args.state
  if (state !== 'minimize' && state !== 'maximize') {
    return 'Window state "minimize" ya "maximize" hona chahiye.'
  }
  return setJarvisWindowState(state)
}
