import type { gmail_v1 } from 'googleapis'
import { getGmailClient } from './gmailAuth'

export type UnreadEmail = {
  id: string
  from: string
  subject: string
  snippet: string
  labelIds: string[]
}

function header(message: gmail_v1.Schema$Message, name: string): string {
  return (
    message.payload?.headers?.find((item) => item.name?.toLowerCase() === name.toLowerCase())
      ?.value ?? ''
  )
}

function decodeBase64Url(value: string): string {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}

function messageBody(message: gmail_v1.Schema$Message): string {
  const plainText: string[] = []
  const htmlText: string[] = []
  const visit = (part: gmail_v1.Schema$MessagePart | undefined): void => {
    if (!part) return
    if (part.body?.data) {
      const content = decodeBase64Url(part.body.data)
      if (part.mimeType === 'text/plain') plainText.push(content)
      else if (part.mimeType === 'text/html') htmlText.push(content)
    }
    part.parts?.forEach(visit)
  }
  visit(message.payload)
  if (plainText.length) return plainText.join('\n')
  return htmlText
    .join('\n')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

export async function gmailListUnread(userId: string, maxResults = 10): Promise<UnreadEmail[]> {
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50) {
    throw new Error('maxResults must be a whole number from 1 to 50.')
  }
  const gmail = await getGmailClient(userId)
  const { data } = await gmail.users.messages.list({
    userId: 'me',
    q: 'is:unread',
    maxResults,
    includeSpamTrash: true
  })
  return Promise.all(
    (data.messages ?? [])
      .filter((item) => item.id)
      .map(async (item) => {
        const { data: message } = await gmail.users.messages.get({
          userId: 'me',
          id: item.id!,
          format: 'metadata',
          metadataHeaders: ['From', 'Subject']
        })
        return {
          id: message.id ?? item.id!,
          from: header(message, 'From'),
          subject: header(message, 'Subject'),
          snippet: message.snippet ?? '',
          labelIds: message.labelIds ?? []
        }
      })
  )
}

export async function gmailReadMessage(
  userId: string,
  messageId: string
): Promise<{
  id: string
  from: string
  to: string
  subject: string
  date: string
  threadId: string
  labelIds: string[]
  body: string
}> {
  const id = validateMessageId(messageId)
  const gmail = await getGmailClient(userId)
  const { data } = await gmail.users.messages.get({ userId: 'me', id, format: 'full' })
  return {
    id,
    from: header(data, 'From'),
    to: header(data, 'To'),
    subject: header(data, 'Subject'),
    date: header(data, 'Date'),
    threadId: data.threadId ?? '',
    labelIds: data.labelIds ?? [],
    body: messageBody(data)
  }
}

export async function gmailMarkRead(userId: string, messageId: string): Promise<void> {
  const id = validateMessageId(messageId)
  const gmail = await getGmailClient(userId)
  await gmail.users.messages.modify({
    userId: 'me',
    id,
    requestBody: { removeLabelIds: ['UNREAD'] }
  })
}

export async function gmailCreateDraft(
  userId: string,
  to: string,
  subject: string,
  body: string,
  threadId?: string
): Promise<{ draftId: string; threadId: string }> {
  const gmail = await getGmailClient(userId)
  const raw = await buildRawDraft(gmail, to, subject, body, threadId)
  const { data } = await gmail.users.drafts.create({
    userId: 'me',
    requestBody: {
      message: {
        raw,
        ...(threadId ? { threadId } : {})
      }
    }
  })
  if (!data.id) throw new Error('Gmail created the draft without returning its identifier.')
  return { draftId: data.id, threadId: data.message?.threadId ?? threadId ?? '' }
}

export async function gmailUpdateDraft(
  userId: string,
  draftId: string,
  to: string,
  subject: string,
  body: string,
  threadId?: string
): Promise<void> {
  if (!/^[\w-]{1,200}$/.test(draftId)) throw new Error('The Gmail draft identifier is invalid.')
  const gmail = await getGmailClient(userId)
  const raw = await buildRawDraft(gmail, to, subject, body, threadId)
  await gmail.users.drafts.update({
    userId: 'me',
    id: draftId,
    requestBody: {
      message: {
        raw,
        ...(threadId ? { threadId } : {})
      }
    }
  })
}

export async function gmailSendReply(
  userId: string,
  draftId: string
): Promise<{ sent: true; messageId: string }> {
  if (!/^[\w-]{1,200}$/.test(draftId)) throw new Error('The Gmail draft identifier is invalid.')
  const gmail = await getGmailClient(userId)
  const { data } = await gmail.users.drafts.send({
    userId: 'me',
    requestBody: { id: draftId }
  })
  if (!data.id) throw new Error('Gmail sent the draft without returning its message identifier.')
  return { sent: true, messageId: data.id }
}

async function buildRawDraft(
  gmail: gmail_v1.Gmail,
  to: string,
  subject: string,
  body: string,
  threadId?: string
): Promise<string> {
  const recipient = to.trim()
  const cleanSubject = subject.replace(/[\r\n]/g, ' ').trim()
  const isValidAddress = (value: string): boolean => {
    const formattedAddress = value.trim().match(/^[^<>\r\n]*<([^<>\s@,]+@[^<>\s@,]+\.[^<>\s@,]+)>$/)
    const address = (formattedAddress?.[1] ?? value).trim()
    return /^[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+$/.test(address)
  }
  if (
    recipient.length > 320 ||
    (!isValidAddress(recipient) && !recipient.split(',').every(isValidAddress))
  ) {
    throw new Error('Enter a valid recipient email address.')
  }
  if (!cleanSubject || cleanSubject.length > 200) {
    throw new Error('Email subject must be between 1 and 200 characters.')
  }
  if (typeof body !== 'string' || !body.trim() || body.length > 100_000) {
    throw new Error('Email body must be between 1 and 100,000 characters.')
  }
  if (threadId !== undefined && !/^[\w-]{1,200}$/.test(threadId)) {
    throw new Error('The email thread identifier is invalid.')
  }

  let replyHeaders: string[] = []
  if (threadId) {
    const { data: thread } = await gmail.users.threads.get({
      userId: 'me',
      id: threadId,
      format: 'metadata',
      metadataHeaders: ['Message-ID', 'References']
    })
    const latestMessage = thread.messages?.[thread.messages.length - 1]
    const messageId = latestMessage
      ? header(latestMessage, 'Message-ID').replace(/[\r\n]/g, '')
      : ''
    const references = latestMessage
      ? header(latestMessage, 'References').replace(/[\r\n]/g, '')
      : ''
    if (!messageId) {
      throw new Error('Could not find the original message ID for this Gmail reply.')
    }
    replyHeaders = [
      `In-Reply-To: ${messageId}`,
      `References: ${[references, messageId].filter(Boolean).join(' ')}`
    ]
  }
  const rawMessage = [
    `To: ${recipient}`,
    `Subject: =?UTF-8?B?${Buffer.from(cleanSubject, 'utf8').toString('base64')}?=`,
    ...replyHeaders,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    body.replace(/\r?\n/g, '\r\n')
  ].join('\r\n')
  return Buffer.from(rawMessage, 'utf8').toString('base64url')
}

function validateMessageId(messageId: string): string {
  const id = messageId.trim()
  if (!/^[\w-]{1,200}$/.test(id)) throw new Error('The Gmail message identifier is invalid.')
  return id
}
