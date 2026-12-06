import { desktopCapturer, screen } from 'electron'
import { geminiJson, FAST } from '../core/gemini'

export const INSPECT_SCREEN_TOOL = {
  name: 'inspect_screen',
  description: 'Emergency fallback only when get_ui_tree explicitly returns an empty tree for this window. Locate a visible target and return screen coordinates; semantic UI tools remain preferred.',
  parameters: {
    type: 'OBJECT',
    properties: {
      window_name: { type: 'STRING', description: 'The exact window name passed to get_ui_tree, whose tree was explicitly empty.' },
      query: { type: 'STRING', description: 'The visible UI element to locate.' },
    },
    required: ['window_name', 'query'],
  },
}

export const CLICK_AT_TOOL = {
  name: 'click_at',
  description: 'Move the mouse to screen coordinates and click.',
  parameters: {
    type: 'OBJECT',
    properties: {
      x: { type: 'NUMBER', description: 'Horizontal screen coordinate.' },
      y: { type: 'NUMBER', description: 'Vertical screen coordinate.' },
    },
    required: ['x', 'y'],
  },
}

export const TYPE_TEXT_TOOL = {
  name: 'type_text',
  description: 'Type text into the currently focused field.',
  parameters: {
    type: 'OBJECT',
    properties: {
      text: { type: 'STRING', description: 'Text to type into the focused field.' },
    },
    required: ['text'],
  },
}

export const PRESS_KEY_TOOL = {
  name: 'press_key',
  description: 'Press a keyboard key such as ENTER, TAB, or ESC.',
  parameters: {
    type: 'OBJECT',
    properties: {
      key: { type: 'STRING', description: 'Key name, for example ENTER, TAB, ESC, or A.' },
    },
    required: ['key'],
  },
}

export const SCROLL_TOOL = {
  name: 'scroll',
  description: 'Scroll the screen up or down by the requested amount.',
  parameters: {
    type: 'OBJECT',
    properties: {
      direction: { type: 'STRING', description: 'Scroll direction: up or down.' },
      amount: { type: 'NUMBER', description: 'Scroll distance in pixels.' },
    },
    required: ['direction', 'amount'],
  },
}

export const WAIT_TOOL = {
  name: 'wait',
  description: 'Wait briefly for an app or page to finish loading before inspecting it again.',
  parameters: {
    type: 'OBJECT',
    properties: {
      ms: { type: 'NUMBER', description: 'Wait duration in milliseconds, from 100 to 5000.' },
    },
    required: ['ms'],
  },
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor(args: Record<string, unknown>): Promise<string> {
  const ms = args.ms
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 100 || ms > 5000) {
    throw new Error('Wait duration must be an integer from 100 to 5000 milliseconds.')
  }
  await wait(ms)
  return `Waited ${ms} milliseconds.`
}

type ScreenCapture = {
  base64: string
  width: number
  height: number
  pointerWidth: number
  pointerHeight: number
}

export async function captureScreen(): Promise<ScreenCapture> {
  const display = screen.getPrimaryDisplay()
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1280, height: 720 },
    fetchWindowIcons: false,
  })
  const source = sources.find((candidate) => candidate.display_id === String(display.id))
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error('The primary screen could not be captured.')
  }

  const image = source.thumbnail
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0) throw new Error('The screen capture has invalid dimensions.')
  const nut = await import('@nut-tree-fork/nut-js')
  const pointerWidth = await nut.screen.width()
  const pointerHeight = await nut.screen.height()
  if (pointerWidth <= 0 || pointerHeight <= 0) {
    throw new Error('The mouse-control screen dimensions are invalid.')
  }

  return {
    base64: image.toJPEG(70).toString('base64'),
    width,
    height,
    pointerWidth,
    pointerHeight,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export async function inspectScreen(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' && args.query.trim()
    ? args.query.trim()
    : 'the most prominent interactive UI element'

  try {
    const capture = await captureScreen()
    const result: unknown = await geminiJson(
      [{
        role: 'user',
        parts: [
          {
            text: `Find the center of the visible target "${query}" in this screenshot. ` +
              `The image is ${capture.width}x${capture.height} pixels. Return x and y in these image pixels, ` +
              'not percentages or normalized coordinates. Only set found=true if the exact target is visibly present. ' +
              'Return only JSON with shape {"found": boolean, "x": number, "y": number}. ' +
              'If it is not visible, return {"found": false, "x": 0, "y": 0}.',
          },
          { inlineData: { mimeType: 'image/jpeg', data: capture.base64 } },
        ],
      }],
      FAST,
      { responseMimeType: 'application/json' },
    )

    if (
      !isRecord(result)
      || typeof result.found !== 'boolean'
      || typeof result.x !== 'number'
      || typeof result.y !== 'number'
      || !Number.isFinite(result.x)
      || !Number.isFinite(result.y)
    ) {
      throw new Error('Vision AI returned invalid screen coordinates.')
    }

    if (
      result.found
      && (result.x < 0 || result.y < 0 || result.x >= capture.width || result.y >= capture.height)
    ) {
      throw new Error('Vision AI returned coordinates outside the captured screen.')
    }

    const x = result.found
      ? Math.min(capture.pointerWidth - 1, Math.round(result.x * capture.pointerWidth / capture.width))
      : 0
    const y = result.found
      ? Math.min(capture.pointerHeight - 1, Math.round(result.y * capture.pointerHeight / capture.height))
      : 0
    const response = { found: result.found, x, y }
    console.info('[vision] inspect_screen', {
      query,
      ...response,
      screenshot: { width: capture.width, height: capture.height },
      pointerScreen: { width: capture.pointerWidth, height: capture.pointerHeight },
    })
    return JSON.stringify(response)
  } catch (error) {
    console.error('[vision] inspect_screen failed', { query, error })
    throw error
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function clickAt(args: Record<string, unknown>): Promise<string> {
  const x = args.x
  const y = args.y
  if (
    typeof x !== 'number'
    || typeof y !== 'number'
    || !Number.isFinite(x)
    || !Number.isFinite(y)
    || x < 0
    || y < 0
  ) {
    throw new Error('Click coordinates must be finite, non-negative numbers.')
  }

  try {
    const { Button, mouse, screen: nutScreen } = await import('@nut-tree-fork/nut-js')
    const width = await nutScreen.width()
    const height = await nutScreen.height()
    if (x >= width || y >= height) {
      throw new Error(`Click coordinates must be within the ${width}x${height} mouse-control screen.`)
    }
    console.info('[vision] click_at', { x, y })
    await mouse.setPosition({ x: Math.round(x), y: Math.round(y) })
    await wait(100)
    await mouse.click(Button.LEFT)
    await wait(200)
    return `Clicked at (${Math.round(x)}, ${Math.round(y)}).`
  } catch (error) {
    console.error('[vision] click_at failed', { x, y, error })
    throw new Error(`Could not click at (${x}, ${y}): ${getErrorMessage(error)}`)
  }
}

export async function typeText(args: Record<string, unknown>): Promise<string> {
  if (typeof args.text !== 'string') throw new Error('Text to type must be a string.')

  try {
    const { keyboard } = await import('@nut-tree-fork/nut-js')
    console.info('[vision] type_text', { characterCount: args.text.length })
    await keyboard.type(args.text)
    await wait(150)
    return `Typed ${args.text.length} characters.`
  } catch (error) {
    console.error('[vision] type_text failed', { characterCount: args.text.length, error })
    throw new Error(`Could not type text: ${getErrorMessage(error)}`)
  }
}

export async function pressKey(args: Record<string, unknown>): Promise<string> {
  if (typeof args.key !== 'string' || !args.key.trim()) {
    throw new Error('A keyboard key is required.')
  }

  try {
    const { keyboard, Key } = await import('@nut-tree-fork/nut-js')
    const requestedKey = args.key.trim().toUpperCase()
    const aliases: Record<string, string> = {
      ENTER: 'Enter',
      RETURN: 'Enter',
      TAB: 'Tab',
      ESC: 'Escape',
      ESCAPE: 'Escape',
      BACKSPACE: 'Backspace',
      DELETE: 'Delete',
      SPACE: 'Space',
      UP: 'Up',
      DOWN: 'Down',
      LEFT: 'Left',
      RIGHT: 'Right',
      PAGEUP: 'PageUp',
      PAGEDOWN: 'PageDown',
      ARROWUP: 'Up',
      ARROWDOWN: 'Down',
      ARROWLEFT: 'Left',
      ARROWRIGHT: 'Right',
      HOME: 'Home',
      END: 'End',
      CTRL: 'LeftControl',
      CONTROL: 'LeftControl',
      SHIFT: 'LeftShift',
      ALT: 'LeftAlt',
    }
    const keyName = aliases[requestedKey] ?? (requestedKey.length === 1
      ? requestedKey
      : `${requestedKey[0]}${requestedKey.slice(1).toLowerCase()}`)
    const key = Key[keyName as keyof typeof Key]
    if (key === undefined) throw new Error(`Unsupported key: ${args.key}`)

    await keyboard.pressKey(key)
    await keyboard.releaseKey(key)
    await wait(100)
    return `Pressed ${args.key.trim()}.`
  } catch (error) {
    console.error('[vision] press_key failed', { key: args.key, error })
    throw new Error(`Could not press key "${args.key}": ${getErrorMessage(error)}`)
  }
}

export async function scroll(args: Record<string, unknown>): Promise<string> {
  const direction = args.direction
  const amount = args.amount
  if (direction !== 'up' && direction !== 'down') {
    throw new Error('Scroll direction must be "up" or "down".')
  }
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 5000) {
    throw new Error('Scroll amount must be a number between 1 and 5000.')
  }

  try {
    const { mouse } = await import('@nut-tree-fork/nut-js')
    if (direction === 'up') await mouse.scrollUp(Math.round(amount))
    else await mouse.scrollDown(Math.round(amount))
    await wait(250)
    return `Scrolled ${direction} by ${Math.round(amount)} pixels.`
  } catch (error) {
    console.error('[vision] scroll failed', { direction, amount, error })
    throw new Error(`Could not scroll ${direction}: ${getErrorMessage(error)}`)
  }
}
