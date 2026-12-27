const { ipcRenderer, contextBridge } = require('electron')

contextBridge.exposeInMainWorld('ipcRenderer', {
  on(...args) {
    const [channel, listener] = args
    return ipcRenderer.on(channel, (event, ...callbackArgs) => listener(event, ...callbackArgs))
  },
  off(...args) {
    const [channel, ...remainingArgs] = args
    return ipcRenderer.off(channel, ...remainingArgs)
  },
  send(...args) {
    const [channel, ...remainingArgs] = args
    return ipcRenderer.send(channel, ...remainingArgs)
  },
  invoke(...args) {
    const [channel, ...remainingArgs] = args
    return ipcRenderer.invoke(channel, ...remainingArgs)
  },
})

contextBridge.exposeInMainWorld('jarvis', {
  getAutoStartSettings: () => ipcRenderer.invoke('autostart:get'),
  setAutoStartEnabled: (enabled) => ipcRenderer.invoke('autostart:set', enabled),

  toggleAiTerminal: (visible) => ipcRenderer.invoke('toggle-ai-terminal', visible),
  startTerminal: (cols, rows) => ipcRenderer.invoke('start-terminal', cols, rows),
  sendTerminalKeystroke: (data) => ipcRenderer.send('terminal.keystroke', data),
  resizeTerminal: (cols, rows) => ipcRenderer.invoke('terminal.resize', cols, rows),
  onTerminalIncomingData: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('terminal.incomingData', handler)
    return () => ipcRenderer.off('terminal.incomingData', handler)
  },
  onTerminalCommandState: (callback) => {
    const handler = (_event, busy) => callback(busy)
    ipcRenderer.on('terminal.commandState', handler)
    return () => ipcRenderer.off('terminal.commandState', handler)
  },
  onTerminalExit: (callback) => {
    const handler = (_event, exit) => callback(exit)
    ipcRenderer.on('terminal.exited', handler)
    return () => ipcRenderer.off('terminal.exited', handler)
  },
  getAiTerminalState: () => ipcRenderer.invoke('ai-terminal:get-state'),
  clearAiTerminal: () => ipcRenderer.invoke('ai-terminal:clear'),
  onAiTerminalData: (callback) => {
    const handler = (_event, entry) => callback(entry)
    ipcRenderer.on('terminal-data', handler)
    return () => ipcRenderer.off('terminal-data', handler)
  },
  onAiTerminalCleared: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('ai-terminal:cleared', handler)
    return () => ipcRenderer.off('ai-terminal:cleared', handler)
  },

  onElevationFailure: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('elevation:failed', handler)
    return () => ipcRenderer.off('elevation:failed', handler)
  },
  restartAsAdministrator: () => ipcRenderer.invoke('app:restart-as-administrator'),

  testPushNotification: () => ipcRenderer.invoke('push:test'),

  // ── Setup compatibility ───────────────────────────────────────────────
  checkSetup: () => ipcRenderer.invoke('setup:check'),

  // ── Config ─────────────────────────────────────────────────────────────
  isConfigured: () => ipcRenderer.invoke('config:is-configured'),
  saveKey: (key) => ipcRenderer.invoke('config:save-key', key),
  saveOpenAIKey: (key) => ipcRenderer.invoke('config:save-openai-key', key),
  hasOpenAIApiKey: () => ipcRenderer.invoke('config:openai-configured'),
  listGeminiApiConfigurations: () => ipcRenderer.invoke('config:gemini-list'),
  addGeminiApiConfiguration: (configuration) => ipcRenderer.invoke('config:gemini-add', configuration),
  updateGeminiApiConfiguration: (configuration) => ipcRenderer.invoke('config:gemini-update', configuration),
  testGeminiApiConfiguration: (id) => ipcRenderer.invoke('config:gemini-test', id),
  activateGeminiApiConfiguration: (id) => ipcRenderer.invoke('config:gemini-activate', id),
  removeGeminiApiConfiguration: (id) => ipcRenderer.invoke('config:gemini-remove', id),
  getApiKeySyncState: () => ipcRenderer.invoke('api-key-sync:state'),
  prepareApiKeySync: (passphrase) => ipcRenderer.invoke('api-key-sync:prepare', passphrase),
  createApiKeySyncSnapshot: () => ipcRenderer.invoke('api-key-sync:export'),
  restoreApiKeySyncSnapshot: (snapshot, passphrase) =>
    ipcRenderer.invoke('api-key-sync:restore', snapshot, passphrase),
  restoreCachedApiKeySyncSnapshot: (snapshot) =>
    ipcRenderer.invoke('api-key-sync:restore-cached', snapshot),
  getChatProvider: () => ipcRenderer.invoke('config:get-chat-provider'),
  getAssistantName: () => ipcRenderer.invoke('config:get-assistant-name'),
  getUserName: () => ipcRenderer.invoke('config:get-user-name'),
  getLiveCharacterNames: () => ipcRenderer.invoke('config:get-live-character-names'),
  saveAssistant: (assistant, user, boy, girl) =>
    ipcRenderer.invoke('config:save-assistant', assistant, user, boy, girl),
  getVoice: () => ipcRenderer.invoke('config:get-voice'),
  getVoices: () => ipcRenderer.invoke('config:get-voices'),
  saveVoice: (voice) => ipcRenderer.invoke('config:save-voice', voice),

  // ── TTS in text chat ───────────────────────────────────────────────────
  getTtsInTextChat: () => ipcRenderer.invoke('config:get-tts-text-chat'),
  saveTtsInTextChat: (enabled) => ipcRenderer.invoke('config:save-tts-text-chat', enabled),
  getProactiveAiEnabled: () => ipcRenderer.invoke('config:get-proactive-ai'),
  saveProactiveAiEnabled: (enabled) => ipcRenderer.invoke('config:save-proactive-ai', enabled),
  onProactiveMessage: (callback) => {
    const handler = (_event, message) => callback(message)
    ipcRenderer.on('chat:proactive-message', handler)
    return () => ipcRenderer.off('chat:proactive-message', handler)
  },

  getScreenSource: (autoSelectPrimary = false) => ipcRenderer.invoke('get-screen-source', autoSelectPrimary),
  getScreenCaptureFrame: () => ipcRenderer.invoke('get-screen-frame'),
  stopScreenCapture: () => ipcRenderer.invoke('stop-screen-capture'),

  // ✅ Command prefix
  getCommandPrefix: () => ipcRenderer.invoke('config:get-command-prefix'),
  saveCommandPrefix: (prefix) => ipcRenderer.invoke('config:save-command-prefix', prefix),

  // ✅ Command prefix change listener (event-based sync)
  onCommandPrefixChanged: (callback) => {
    const handler = (_event, prefix) => callback(prefix)
    ipcRenderer.on('command-prefix:changed', handler)
    return () => ipcRenderer.off('command-prefix:changed', handler)
  },

  // ✅ Voice Profile (Speaker Verification)
  getVoiceProfile: () => ipcRenderer.invoke('config:get-voice-profile'),
  saveVoiceProfile: (profile) => ipcRenderer.invoke('config:save-voice-profile', profile),
  deleteVoiceProfile: () => ipcRenderer.invoke('config:delete-voice-profile'),
  onVoiceProfileChanged: (callback) => {
    const handler = (_event, profile) => callback(profile)
    ipcRenderer.on('voice-profile:changed', handler)
    return () => ipcRenderer.off('voice-profile:changed', handler)
  },

  // ✅ Streaming chat
  chatSendStream: (message) => ipcRenderer.invoke('chat:send-stream', message),
  onChatChunk: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('chat:chunk', handler)
    return () => ipcRenderer.off('chat:chunk', handler)
  },
  chatSendVoice: (conversationId) => ipcRenderer.invoke('chat:send-voice', conversationId),
  chatSwitchCharacter: (text) => ipcRenderer.invoke('chat:switch-character', text),
  chatStopVoice: () => ipcRenderer.invoke('chat:stop-voice'),
  setVisionPermission: (source, enabled) => ipcRenderer.invoke('chat:set-vision-permission', source, enabled),
  resolveVisionRequest: (requestId, source, frames, error) =>
    ipcRenderer.invoke('chat:vision-response', requestId, source, frames, error),
  sendVoiceAudio: (audio) => ipcRenderer.send('chat:voice-audio', audio),
  sendVisionFrame: (source, data) => ipcRenderer.invoke('chat:vision-frame', source, data),
  onVoiceChatEvent: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('chat:voice-event', handler)
    return () => ipcRenderer.off('chat:voice-event', handler)
  },

  onDownloadProgress: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('download:progress', handler)
    return () => ipcRenderer.off('download:progress', handler)
  },

  // ✅ Download History APIs
  getDownloadHistory: () => ipcRenderer.invoke('download:get-history'),
  saveDownloadHistory: (history) => ipcRenderer.invoke('download:save-history', history),

  // ── Gemini ─────────────────────────────────────────────────────────────
  geminiText: (contents, tier) => ipcRenderer.invoke('gemini:text', contents, tier),
  geminiJson: (contents, tier) => ipcRenderer.invoke('gemini:json', contents, tier),
  geminiTest: () => ipcRenderer.invoke('gemini:test'),

  // ── Local LLM ──────────────────────────────────────────────────────────
  llmProvider: () => ipcRenderer.invoke('llm:provider'),
  llmText: (prompt, system) => ipcRenderer.invoke('llm:text', prompt, system),
  llmChat: (messages, tools) => ipcRenderer.invoke('llm:chat', messages, tools),

  // ── System alerts ──────────────────────────────────────────────────────
  onSystemAlert: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('system:alert', handler)
    return () => ipcRenderer.off('system:alert', handler)
  },

  userLoggedIn: (userId) => ipcRenderer.invoke('user:logged-in', userId),
  onApiKeyConfigurationsChanged: (callback) => {
    const handler = () => callback()
    ipcRenderer.on('config:api-keys-changed', handler)
    return () => ipcRenderer.off('config:api-keys-changed', handler)
  },
  googleLoginWithSystemBrowser: (clientId) =>
    ipcRenderer.invoke('auth:google-system-browser', clientId),

  // ── Memory ─────────────────────────────────────────────────────────────
  memoryLoad: () => ipcRenderer.invoke('memory:load'),
  memoryUpdate: (update) => ipcRenderer.invoke('memory:update', update),
  memoryRemember: (key, value, category) => ipcRenderer.invoke('memory:remember', key, value, category),
  memoryForget: (key, category) => ipcRenderer.invoke('memory:forget', key, category),
  memorySearch: (query, limit) => ipcRenderer.invoke('memory:search', query, limit),
  memoryAllEntries: () => ipcRenderer.invoke('memory:all-entries'),
  memorySaveSession: (summary, language) => ipcRenderer.invoke('memory:save-session', summary, language),
  memoryPopSession: () => ipcRenderer.invoke('memory:pop-session'),
  memoryFormatPrompt: () => ipcRenderer.invoke('memory:format-prompt'),
  memoryExportBackup: () => ipcRenderer.invoke('memory:export-backup'),
  memoryImportBackup: (json) => ipcRenderer.invoke('memory:import-backup', json),

  // ── Chat ───────────────────────────────────────────────────────────────
  onChatAcknowledgment: (callback) => {
    const handler = (_event, acknowledgment) => callback(acknowledgment)
    ipcRenderer.on('chat:acknowledgment', handler)
    return () => ipcRenderer.off('chat:acknowledgment', handler)
  },
  onDesktopTaskProgress: (callback) => {
    const handler = (_event, progress) => callback(progress)
    ipcRenderer.on('desktop-task:progress', handler)
    return () => ipcRenderer.off('desktop-task:progress', handler)
  },
  chatAcknowledgmentPlayed: (id) => ipcRenderer.send('chat:acknowledgment-played', id),

  chatSend: (message) => ipcRenderer.invoke('chat:send', message),
  chatSendVision: (message, source, data) =>
    ipcRenderer.invoke('chat:send-vision', message, source, data),
  chatHistory: () => ipcRenderer.invoke('chat:history'),
  onChatHistoryRestored: (callback) => {
    const handler = (_event, history) => callback(history)
    ipcRenderer.on('chat:history-restored', handler)
    return () => ipcRenderer.off('chat:history-restored', handler)
  },
  onWebAutomationStatus: (callback) => {
    const handler = (_event, message) => callback(message)
    ipcRenderer.on('web-automation:status', handler)
    return () => ipcRenderer.off('web-automation:status', handler)
  },
  chatClear: () => ipcRenderer.invoke('chat:clear'),

  // ── Audio ──────────────────────────────────────────────────────────────
  audioToTextStream: (base64Audio, mimeType) =>
    ipcRenderer.invoke('audio:to-text-stream', base64Audio, mimeType),
  onAudioChunk: (callback) => {
    const handler = (_event, chunk) => callback(chunk)
    ipcRenderer.on('audio:chunk', handler)
    return () => ipcRenderer.off('audio:chunk', handler)
  },

  // ✅ Reminder TTS
  onReminderSpeak: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('reminder:speak', handler)
    return () => ipcRenderer.off('reminder:speak', handler)
  },

  // ── TTS ────────────────────────────────────────────────────────────────
  ttsSpeak: (text, voice) => ipcRenderer.invoke('tts:speak', text, voice),

  // ── Reminders ──────────────────────────────────────────────────────────
  onReminderFired: (callback) => {
    const handler = (_event, data) => callback(data)
    ipcRenderer.on('reminder:fired', handler)
    return () => ipcRenderer.off('reminder:fired', handler)
  },

  // ══════════════════════════════════════════════════════════════════════
  // ✅ WEBRTC SCREEN SHARING FUNCTIONS (NAYA)
  // ══════════════════════════════════════════════════════════════════════

  // Mobile se aane wala Offer React ko bhejna
  onWebRtcOffer: (callback) => {
    const handler = (_event, offer) => callback(offer)
    ipcRenderer.on('webrtc_offer', handler)
    return () => ipcRenderer.off('webrtc_offer', handler)
  },

  // Mobile se aane wala ICE candidate React ko bhejna
  onWebRtcIce: (callback) => {
    const handler = (_event, candidate) => callback(candidate)
    ipcRenderer.on('webrtc_ice', handler)
    return () => ipcRenderer.off('webrtc_ice', handler)
  },

  // React se Answer le kar Main Process ko bhejna (jo Mobile ko forward karega)
  sendWebRtcAnswer: (answer) => ipcRenderer.invoke('webrtc:send-answer', answer),

  // React se ICE candidate le kar Main Process ko bhejna (jo Mobile ko forward karega)
  sendWebRtcIce: (candidate) => ipcRenderer.invoke('webrtc:send-ice', candidate),
})

const invokeSafe = async (channel, payload, fallback) => {
  try {
    return await ipcRenderer.invoke(channel, payload)
  } catch {
    return fallback
  }
}

const onSafe = (channel, callback) => {
  const handler = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.off(channel, handler)
}

contextBridge.exposeInMainWorld('api', {
  getApiKeyStatus: () => invokeSafe('settings:status', undefined, { configured: false }),
  getCreditOptimizationSetting: () => invokeSafe('settings:credit-optimization-status', undefined, { enabled: false }),
  setCreditOptimizationEnabled: (enabled) => invokeSafe('settings:set-credit-optimization', enabled, { enabled }),
  saveApiKey: (key) => invokeSafe('settings:save-key', key, { configured: Boolean(key) }),
  testApiKey: (key) => invokeSafe('settings:test-key', key, { message: 'API key testing is not available in this build.' }),
  getGmailStatus: () => invokeSafe('gmail:status', undefined, { connected: false, email: null }),
  getInternetStatus: (forceConnectivityCheck) => invokeSafe('internet:status', forceConnectivityCheck, { connected: false, downloadSpeedMbps: null, uploadSpeedMbps: null, checkedAt: Date.now() }),
  getWhatsAppStatus: () => invokeSafe('whatsapp:status', undefined, { connected: false, status: 'disconnected' }),
  connectWhatsApp: () => invokeSafe('whatsapp:connect', undefined, { connected: false, status: 'disconnected', error: 'WhatsApp automation is not yet connected.' }),
  showWhatsAppWindow: () => invokeSafe('whatsapp:show-window', undefined, undefined),
  chooseWhatsAppRecipient: (promptId, optionId) => invokeSafe('whatsapp:choose-recipient', { promptId, optionId }, { recipient: '' }),
  cancelWhatsAppRecipientChoice: (promptId) => invokeSafe('whatsapp:cancel-recipient-choice', promptId, { cancelled: true }),
  disconnectWhatsApp: () => invokeSafe('whatsapp:disconnect', undefined, { connected: false, status: 'disconnected' }),
  getWhatsAppMonitorState: () => invokeSafe('whatsapp-monitor:state', undefined, { enabled: false, categories: {}, notifications: [] }),
  setWhatsAppMonitorEnabled: (enabled) => invokeSafe('whatsapp-monitor:set-enabled', enabled, { enabled, categories: {}, notifications: [] }),
  setWhatsAppMonitorCategoryEnabled: (category, enabled) => invokeSafe('whatsapp-monitor:set-category-enabled', { category, enabled }, { enabled: false, categories: {}, notifications: [] }),
  actOnWhatsAppNotification: (notificationId, action, editedReply) => invokeSafe('whatsapp-monitor:action', { notificationId, action, editedReply }, { enabled: false, categories: {}, notifications: [] }),
  onWhatsAppStatus: (callback) => onSafe('whatsapp:status', callback),
  onWhatsAppMonitorState: (callback) => onSafe('whatsapp-monitor:state', callback),
  connectGmail: () => invokeSafe('gmail:connect', undefined, { connected: false, email: null, error: 'Gmail automation is not yet connected.' }),
  disconnectGmail: () => invokeSafe('gmail:disconnect', undefined, { disconnected: true }),
  getEmailMonitorState: () => invokeSafe('email-monitor:state', undefined, { enabled: false, notifications: [] }),
  setEmailMonitorEnabled: (enabled) => invokeSafe('email-monitor:set-enabled', enabled, { enabled, notifications: [] }),
  actOnEmailNotification: (notificationId, action, editedReply) => invokeSafe('email-monitor:action', { notificationId, action, editedReply }, { enabled: false, notifications: [] }),
  onEmailMonitorState: (callback) => onSafe('email-monitor:state', callback),
  onWebAgentAutoContinue: (callback) => onSafe('web-agent:auto-continued', (payload) => callback(payload.conversationId, payload.response)),
  sendChat: (conversationId, turns, streamId, inputMode = 'text') => ipcRenderer.invoke('chat:send', { conversationId, turns, streamId, inputMode }),
  onChatStream: (callback) => onSafe('chat:stream', callback),
  onChatTaskProgress: (callback) => onSafe('chat:task-progress', (payload) => {
    const { conversationId, ...progress } = payload
    callback(conversationId, progress)
  }),
  continueWebAgent: (conversationId, turns, action, values, choice, streamId) => ipcRenderer.invoke('web-agent:continue', { conversationId, turns, action, values, choice, streamId }),
  stopWebAgent: (conversationId) => invokeSafe('web-agent:stop', conversationId, { status: 'stopped' }),
  answerWebAgentPrompt: (promptId, answer) => invokeSafe('web-agent:prompt-answer', { promptId, answer }, undefined),
  getWebAgentStatus: () => invokeSafe('web-agent:status', undefined, 'disconnected'),
  getWebAgentBrowserSettings: () => invokeSafe('web-agent:browsers', undefined, { preferred: 'edge', available: { edge: false, chrome: false } }),
  setPreferredWebAgentBrowser: (browser) => invokeSafe('web-agent:set-browser', browser, { preferred: browser, available: { edge: false, chrome: false } }),
  enableWebAgent: (browser) => invokeSafe('web-agent:enable', browser, { status: 'disconnected' }),
  openWebAgentExtensionsPage: (browser) => invokeSafe('web-agent:open-extensions', browser, undefined),
  openBundledExtensionFolder: () => ipcRenderer.invoke('web-agent:open-extension-folder'),
  onWebAgentStatus: (callback) => onSafe('web-agent:status', callback),
  onWebAgentPrompt: (callback) => onSafe('web-agent:prompt', (payload) => callback(payload.conversationId, payload.interaction)),
  onWebAgentPromptClosed: (callback) => onSafe('web-agent:prompt-closed', (payload) => callback(payload.conversationId, payload.promptId)),
  onDesktopAgentEvent: (callback) => onSafe('desktop-agent:event', callback)
})