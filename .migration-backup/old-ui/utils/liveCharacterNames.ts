export type LiveCharacterNames = { boy: string; girl: string }

const LEGACY_BOY_CHARACTER_NAME_KEY = 'jarvice-boy-character-name'
const LEGACY_GIRL_CHARACTER_NAME_KEY = 'jarvice-girl-character-name'

export async function loadLiveCharacterNames(): Promise<LiveCharacterNames> {
  const savedNames = await window.jarvis.getLiveCharacterNames()
  const legacyBoy = localStorage.getItem(LEGACY_BOY_CHARACTER_NAME_KEY)
  const legacyGirl = localStorage.getItem(LEGACY_GIRL_CHARACTER_NAME_KEY)
  if (legacyBoy === null && legacyGirl === null) return savedNames

  const boy = legacyBoy?.trim().slice(0, 40) || savedNames.boy
  const girl = legacyGirl?.trim().slice(0, 40) || savedNames.girl
  const [assistantName, userName] = await Promise.all([
    window.jarvis.getAssistantName(),
    window.jarvis.getUserName(),
  ])
  await window.jarvis.saveAssistant(assistantName, userName, boy, girl)
  localStorage.removeItem(LEGACY_BOY_CHARACTER_NAME_KEY)
  localStorage.removeItem(LEGACY_GIRL_CHARACTER_NAME_KEY)
  return { boy, girl }
}
