import type { EntryRow } from '@/data/types'

export const MODULE = 'tsreading'
export const ENTITY = '全站仪读数'
export const NAME = '全站仪读数'
export const OPERATION_TERM = "确认记录"
export const FIELDS = ["水平角", "垂直角", "斜距", "项目", "作业类型", "作业单位", "登记编号", "负责人", "生效版本", "附注", "复核凭据", "实际复核人", "凭据名单", "证明版次"]
export const REQUIRED_FIELDS = ["水平角", "垂直角", "斜距"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认记录": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}
// 办理时要核对的关联模块：页面打开时先读入内存，不计入单次办理耗时。
export const DEPENDS = ['calaloan']

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

function splitNames(text: string): string[] {
  return text
    .split(/[、,，;；/\s]+/)
    .map((name) => name.trim())
    .filter(Boolean)
}

export type ReadingGuardContext = {
  action: string
  row: EntryRow
  actor: string
  lookup: (key: string) => EntryRow[]
}

// 外协读数的确认由实签凭据决定：
// - 当前操作人须为原单负责人，不能替别人确认另一笔；
// - 须持有仪器室签出的具名凭据，项目、作业单位、作业范围逐项对应，
//   跨单位、名册之外与斜距等范围外作业一律不得确认；
// - 办理结果（复核凭据、实际复核人、凭据名单、证明版次）落回本条台账，
//   重开原单可核对真正签发的名单与当时领用的证明版次。
export function actionGuard(ctx: ReadingGuardContext) {
  const { action, row, actor, lookup } = ctx
  if (action !== '确认记录') {
    return null
  }
  const unit = String(row['作业单位'] ?? '').trim()
  if (!unit) {
    return null // 队内读数走原流程
  }
  const owner = String(row['负责人'] ?? '').trim()
  const project = String(row['项目'] ?? '').trim()
  const work = String(row['作业类型'] ?? '').trim()
  if (!actor) {
    return { ok: false as const, message: '请先在页首选择当前操作人，再确认外协读数' }
  }
  if (owner && actor !== owner) {
    return { ok: false as const, message: `这张原单的负责人是${owner}，${actor}不能代为确认` }
  }
  const credential = lookup('calaloan')
    .filter((item) => item.status === '已签发')
    .find((item) => {
      const names = splitNames(String(item['实签名单'] ?? ''))
      return (
        names.includes(actor) &&
        String(item['项目'] ?? '') === project &&
        String(item['外协单位'] ?? '') === unit &&
        String(item['作业范围'] ?? '') === work
      )
    })
  if (!credential) {
    return {
      ok: false as const,
      message: `${actor}没有覆盖「${project}·${work}」的具名凭据，跨单位与范围之外的作业不得确认`,
    }
  }
  return {
    ok: true as const,
    patch: {
      复核凭据: String(credential['申请编号'] ?? ''),
      实际复核人: actor,
      凭据名单: String(credential['实签名单'] ?? ''),
      证明版次: String(credential['证明版次'] ?? ''),
    },
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
