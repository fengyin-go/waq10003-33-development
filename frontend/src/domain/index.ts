import type { EntryRow } from '@/data/types'

import * as cpoint from './cpoint'
import * as leveling from './leveling'
import * as traverse_st from './traverse_st'
import * as gnss from './gnss'
import * as tsreading from './tsreading'
import * as benchmark from './benchmark'
import * as monument from './monument'
import * as adjustment from './adjustment'
import * as transform from './transform'
import * as errorbudget from './errorbudget'
import * as calibration from './calibration'
import * as calaloan from './calaloan'
import * as observset from './observset'
import * as networkadj from './networkadj'
import * as datum from './datum'
import * as projection from './projection'
import * as sketchbook from './sketchbook'
import * as qacheck from './qacheck'
import * as datapack from './datapack'

const DOMAINS = {
  cpoint,
  leveling,
  traverse_st,
  gnss,
  tsreading,
  benchmark,
  monument,
  adjustment,
  transform,
  errorbudget,
  calibration,
  calaloan,
  observset,
  networkadj,
  datum,
  projection,
  sketchbook,
  qacheck,
  datapack,
}

export function domainFor(key: string) {
  const domain = DOMAINS[key as keyof typeof DOMAINS]
  if (!domain) throw new Error(`没有登记名为 ${key} 的本地领域模块`)
  return domain
}

// 模块可选的动作把关：在办理前校验业务规则，并可要求落盘额外字段或跳过本次写入。
export type ActionGuardContext = {
  action: string
  row: EntryRow
  actor: string
  lookup: (key: string) => EntryRow[]
}

export type ActionVerdict = {
  ok: boolean
  message?: string
  noop?: boolean
  patch?: Record<string, string>
}

export type GuardedDomain = {
  validate: (values: Record<string, string>) => string[]
  actionTarget: (action: string) => string | undefined
  actionGuard?: (ctx: ActionGuardContext) => ActionVerdict | null
  DEPENDS?: string[]
}

export function guardFor(key: string): GuardedDomain {
  return domainFor(key) as GuardedDomain
}
