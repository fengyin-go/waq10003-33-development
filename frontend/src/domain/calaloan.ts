import type { EntryRow } from '@/data/types'

export const MODULE = 'calaloan'
export const ENTITY = '外协领用申请'
export const NAME = '外协领用'
export const OPERATION_TERM = '确认签发'
export const FIELDS = ["申请编号", "授权编号", "校准依据", "证明版次", "项目", "外协单位", "作业范围", "可领用名册", "申请人", "实签名单", "签发人", "附注"]
export const REQUIRED_FIELDS = ["申请编号", "授权编号", "校准依据", "证明版次", "项目", "外协单位", "作业范围", "可领用名册", "申请人"]
export const STATUS_ORDER = ["待签发", "已签发", "已驳回"]
export const ACTION_RULES: Record<string, string> = {"签发申请人": "已签发", "签发全体具名": "已签发", "驳回申请": "已驳回"}
// 签发要核对校准原件：页面打开时先读入内存。
export const DEPENDS = ['calibration']

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function splitNames(text: string): string[] {
  return text
    .split(/[、,，;；/\s]+/)
    .map((name) => name.trim())
    .filter(Boolean)
}

export type LoanGuardContext = {
  action: string
  row: EntryRow
  actor: string
  lookup: (key: string) => EntryRow[]
}

// 外协领用签发规则：
// - 校准负责人只能从已确认原件签发，依据与版次须精确对应，
//   另一合同的高版本证明（如 CAL-S33-X V3）不能代替这一版原件；
// - 授权名册是可签发上限，实签名单不得超出，跨单位与名册之外一律拒绝；
// - 同一次签发重复提交只记一次，历史签发保留原归属和范围。
export function actionGuard(ctx: LoanGuardContext) {
  const { action, row, actor, lookup } = ctx
  if (action === '驳回申请') {
    if (row.status === '已签发') {
      return {
        ok: false as const,
        message: `申请 ${row['申请编号']} 已签发给「${row['实签名单']}」，历史签发保留原归属和范围，不能驳回`,
      }
    }
    if (row.status === '已驳回') {
      return { ok: true as const, noop: true as const, message: `申请 ${row['申请编号']} 已驳回，未重复登记` }
    }
    return null
  }
  if (action !== '签发申请人' && action !== '签发全体具名') {
    return null
  }
  if (row.status === '已签发') {
    return {
      ok: true as const,
      noop: true as const,
      message: `申请 ${row['申请编号']} 已签发给「${row['实签名单']}」，重复提交只记一次`,
    }
  }
  if (row.status === '已驳回') {
    return { ok: false as const, message: `申请 ${row['申请编号']} 已驳回，不能签发` }
  }
  const basis = String(row['校准依据'] ?? '')
  const version = String(row['证明版次'] ?? '')
  const original = lookup('calibration').find(
    (item) => String(item['登记编号'] ?? '') === basis && String(item['生效版本'] ?? '') === version,
  )
  if (!original) {
    return { ok: false as const, message: `仪器室没有 ${basis} ${version} 这版校准原件，不能签发` }
  }
  if (original.status !== '已确认') {
    return {
      ok: false as const,
      message: `校准原件 ${basis} ${version} 当前「${original.status}」，校准负责人只能从已确认原件签发`,
    }
  }
  const roster = splitNames(String(row['可领用名册'] ?? ''))
  const applicant = String(row['申请人'] ?? '').trim()
  const names = action === '签发申请人' ? [applicant] : roster
  const outsider = names.find((name) => !roster.includes(name))
  if (outsider) {
    return {
      ok: false as const,
      message: `${outsider} 不在授权 ${row['授权编号']} 的名册内，跨单位或名册之外不得领用`,
    }
  }
  return {
    ok: true as const,
    patch: {
      实签名单: names.join('、'),
      签发人: actor || '仪器室',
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
