// 当前操作人：外协领用与读数确认都按具名身份办理。
// 身份存在 localStorage 里，刷新、重开都还在；每次办理时现读，
// 这样直接写 localStorage 或换页首选择器都能立刻生效。
const ACTOR_KEY = 'survey-station:actor'

let memoryActor = ''

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

export function currentActor(): string {
  if (hasStorage()) {
    return (window.localStorage.getItem(ACTOR_KEY) ?? '').trim()
  }
  return memoryActor
}

export function setActor(name: string): void {
  const trimmed = name.trim()
  memoryActor = trimmed
  if (hasStorage()) {
    if (trimmed) {
      window.localStorage.setItem(ACTOR_KEY, trimmed)
    } else {
      window.localStorage.removeItem(ACTOR_KEY)
    }
  }
}

export function actorStorageKey(): string {
  return ACTOR_KEY
}
