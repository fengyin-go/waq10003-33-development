import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
// 每个业务模块各占一个键（survey-station:entries:<模块>），写某个模块时只序列化
// 该模块自己的记录——校准台账涨到上万条时，全站仪读数的办理落盘不会被它拖慢。
// 旧版合在一起的 survey-station:entries 会在首次读取时拆分迁移，随后删除。
const STORAGE_PREFIX = 'survey-station:entries:'
const LEGACY_STORAGE_KEY = 'survey-station:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function moduleKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`
}

let migrated = false

function migrateLegacy(): void {
  if (!hasStorage()) return
  const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY)
  if (!raw) return
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    for (const [key, rows] of Object.entries(parsed)) {
      if (Array.isArray(rows)) {
        window.localStorage.setItem(moduleKey(key), JSON.stringify(rows))
      }
    }
  } catch {
    // 旧键内容损坏时按放弃处理，各模块回落到示例数据
  }
  window.localStorage.removeItem(LEGACY_STORAGE_KEY)
}

function ensureMigrated(): void {
  if (migrated) return
  migrated = true
  migrateLegacy()
}

const cache = new Map<string, EntryRow[]>()

export function listRows(key: string): EntryRow[] {
  const hit = cache.get(key)
  if (hit) return hit
  ensureMigrated()
  let rows: EntryRow[]
  if (hasStorage()) {
    const raw = window.localStorage.getItem(moduleKey(key))
    if (raw === null) {
      rows = clone(SEED_ROWS[key] ?? [])
      window.localStorage.setItem(moduleKey(key), JSON.stringify(rows))
    } else {
      try {
        rows = JSON.parse(raw) as EntryRow[]
      } catch {
        rows = clone(SEED_ROWS[key] ?? [])
        window.localStorage.setItem(moduleKey(key), JSON.stringify(rows))
      }
    }
  } else {
    rows = clone(SEED_ROWS[key] ?? [])
  }
  cache.set(key, rows)
  return rows
}

export function allRows(): Record<string, EntryRow[]> {
  const merged: Record<string, EntryRow[]> = {}
  for (const key of Object.keys(SEED_ROWS)) {
    merged[key] = listRows(key)
  }
  return merged
}

export function saveRows(key: string, rows: EntryRow[]): void {
  cache.set(key, rows)
  if (hasStorage()) {
    ensureMigrated()
    window.localStorage.setItem(moduleKey(key), JSON.stringify(rows))
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return LEGACY_STORAGE_KEY
}

export function storagePrefix(): string {
  return STORAGE_PREFIX
}
