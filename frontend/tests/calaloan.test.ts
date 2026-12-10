import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createEntry, listEntries, runAction } from '@/api/local-service'
import { listRows, resetRows, saveRows } from '@/data/local-store'
import { setActor } from '@/data/actor'
import { MODULES } from '@/data/modules'

// 外协领用与全站仪读数确认的业务链路测试。
// 场景：东堤 P-33，授权 AU-S33 指向 TS-S33 的 CAL-S33 V2，
// 青汊测量的方宁、程禾可领用，范围限本工点水平角复核。

const CAL_S33 = 1 // calibration 里 CAL-S33 V2（待确认）
const BR_S33 = 1 // calaloan 里方宁提交的申请
const BR_S28 = 2 // 历史已签发
const BR_S33_C = 3 // 跨单位申请
const RD_A = 1 // tsreading 里方宁的 RD-S33-A
const RD_B = 2 // 程禾的 RD-S33-B
const RD_X = 3 // 异单位 RD-S33-X
const RD_D = 4 // 斜距 RD-S33-D

function rowOf(key: string, id: number) {
  return listRows(key).find((row) => Number(row.id) === id)
}

function confirmOriginal() {
  const result = runAction('calibration', CAL_S33, '确认记录')
  expect(result.ok).toBe(true)
}

beforeEach(() => {
  MODULES.forEach((m) => resetRows(m.key))
  setActor('')
})

describe('外协领用签发', () => {
  it('校准原件未确认时不能签发，另一合同的 CAL-S33-X V3 已确认也不能代替', () => {
    // CAL-S33-X V3 已是已确认，但 CAL-S33 V2 仍待确认
    expect(rowOf('calibration', 2)?.status).toBe('已确认')
    expect(rowOf('calibration', CAL_S33)?.status).toBe('待确认')
    const result = runAction('calaloan', BR_S33, '签发申请人')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('已确认原件')
    expect(rowOf('calaloan', BR_S33)?.status).toBe('待签发')
    expect(rowOf('calaloan', BR_S33)?.['实签名单']).toBe('')
  })

  it('仪器室确认原件后可签发给申请人，实签名单只有申请人', () => {
    confirmOriginal()
    setActor('秦蔚')
    const result = runAction('calaloan', BR_S33, '签发申请人')
    expect(result.ok).toBe(true)
    const row = rowOf('calaloan', BR_S33)
    expect(row?.status).toBe('已签发')
    expect(row?.['实签名单']).toBe('方宁')
    expect(row?.['签发人']).toBe('秦蔚')
  })

  it('也可同时签给两名具名人员', () => {
    confirmOriginal()
    const result = runAction('calaloan', BR_S33, '签发全体具名')
    expect(result.ok).toBe(true)
    expect(rowOf('calaloan', BR_S33)?.['实签名单']).toBe('方宁、程禾')
  })

  it('重复提交同一次签发只记一次，历史签发留原归属和范围', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发申请人')
    const again = runAction('calaloan', BR_S33, '签发全体具名')
    expect(again.ok).toBe(true)
    expect(again.message).toContain('只记一次')
    // 归属与范围不被后来的提交改写
    expect(rowOf('calaloan', BR_S33)?.['实签名单']).toBe('方宁')
    expect(listRows('calaloan').filter((row) => row['申请编号'] === 'BR-S33').length).toBe(1)
  })

  it('跨单位、名册之外的申请须拒绝', () => {
    confirmOriginal()
    const result = runAction('calaloan', BR_S33_C, '签发申请人')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('名册')
    expect(rowOf('calaloan', BR_S33_C)?.status).toBe('待签发')
  })

  it('历史签发保留原归属和范围，不能驳回已签发的申请', () => {
    const result = runAction('calaloan', BR_S28, '驳回申请')
    expect(result.ok).toBe(false)
    const row = rowOf('calaloan', BR_S28)
    expect(row?.status).toBe('已签发')
    expect(row?.['实签名单']).toBe('方宁')
    expect(row?.['作业范围']).toBe('水平角复核')
  })
})

describe('全站仪读数按实签凭据确认', () => {
  it('仅方宁持用：方宁办成 RD-S33-A 并落台账，程禾的 RD-S33-B 保持待核', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发申请人')
    setActor('方宁')
    const own = runAction('tsreading', RD_A, '确认记录')
    expect(own.ok).toBe(true)
    const done = rowOf('tsreading', RD_A)
    expect(done?.status).toBe('已确认')
    expect(done?.['复核凭据']).toBe('BR-S33')
    expect(done?.['实际复核人']).toBe('方宁')
    expect(done?.['凭据名单']).toBe('方宁')
    expect(done?.['证明版次']).toBe('V2')
    expect(done?.['项目']).toBe('东堤 P-33')
    setActor('程禾')
    const other = runAction('tsreading', RD_B, '确认记录')
    expect(other.ok).toBe(false)
    expect(rowOf('tsreading', RD_B)?.status).toBe('待确认')
  })

  it('双人具名持用：程禾办成自己的 RD-S33-B，不能替方宁确认 RD-S33-A', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发全体具名')
    setActor('方宁')
    expect(runAction('tsreading', RD_A, '确认记录').ok).toBe(true)
    setActor('程禾')
    const own = runAction('tsreading', RD_B, '确认记录')
    expect(own.ok).toBe(true)
    const done = rowOf('tsreading', RD_B)
    expect(done?.status).toBe('已确认')
    expect(done?.['实际复核人']).toBe('程禾')
    expect(done?.['凭据名单']).toBe('方宁、程禾')
    expect(done?.['证明版次']).toBe('V2')
    const forOther = runAction('tsreading', RD_A, '确认记录')
    expect(forOther.ok).toBe(false)
    expect(forOther.message).toContain('代为确认')
    // 方宁已办妥的记录保持原样
    expect(rowOf('tsreading', RD_A)?.['实际复核人']).toBe('方宁')
  })

  it('异单位的 RD-S33-X 不得确认', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发全体具名')
    setActor('岑砺')
    const result = runAction('tsreading', RD_X, '确认记录')
    expect(result.ok).toBe(false)
    expect(rowOf('tsreading', RD_X)?.status).toBe('待确认')
    setActor('方宁')
    const byOther = runAction('tsreading', RD_X, '确认记录')
    expect(byOther.ok).toBe(false)
  })

  it('非本作业的斜距 RD-S33-D 不得确认', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发全体具名')
    setActor('方宁')
    const result = runAction('tsreading', RD_D, '确认记录')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('凭据')
    expect(rowOf('tsreading', RD_D)?.status).toBe('待确认')
  })

  it('未选择当前操作人不能确认外协读数', () => {
    confirmOriginal()
    runAction('calaloan', BR_S33, '签发全体具名')
    const result = runAction('tsreading', RD_A, '确认记录')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('当前操作人')
  })

  it('队内读数不受外协凭据限制', () => {
    const result = runAction('tsreading', 7, '确认记录') // TSRE-0002 无作业单位
    expect(result.ok).toBe(true)
    expect(rowOf('tsreading', 7)?.status).toBe('已确认')
  })

  it('此前已经办妥的记录仍可按原据查回', () => {
    const found = listEntries('tsreading', { 复核凭据: 'BR-S28' })
    expect(found.total).toBe(1)
    const row = found.items[0]
    expect(row['登记编号']).toBe('RD-S28-H')
    expect(row.status).toBe('已确认')
    expect(row['证明版次']).toBe('V1')
    expect(row['实际复核人']).toBe('方宁')
  })
})

function localStorageMock() {
  const map = new Map<string, string>()
  const calls = { setItem: [] as string[], getItem: [] as string[] }
  return {
    calls,
    getItem(key: string) {
      calls.getItem.push(key)
      return map.has(key) ? map.get(key)! : null
    },
    setItem(key: string, value: string) {
      calls.setItem.push(key)
      map.set(key, String(value))
    },
    removeItem(key: string) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    get length() {
      return map.size
    },
  }
}

describe('大台账下的办理性能', () => {
  it('校准台账 16000 条时，读数确认不读写校准存储键且耗时有界', () => {
    const mock = localStorageMock()
    ;(globalThis as Record<string, unknown>).window = { localStorage: mock }
    try {
      MODULES.forEach((m) => resetRows(m.key))
      // 只增加无关历史，把校准台账从 24 条增到 16000 条
      const base = listRows('calibration')
      expect(base.length).toBe(24)
      const big = [...base]
      for (let i = base.length + 1; i <= 16000; i += 1) {
        big.push({
          id: i,
          status: '已确认',
          pending: false,
          abnormal: false,
          仪器编号: `TS-B-${i}`,
          校准项目: '周期检定',
          校准日期: '2026-01-01',
          登记编号: `CAL-B-${String(i).padStart(5, '0')}`,
          负责人: '贺兰',
          生效版本: 'V1',
          附注: '无关历史',
        })
      }
      saveRows('calibration', big)
      expect(listRows('calibration').length).toBe(16000)

      confirmOriginal()
      runAction('calaloan', BR_S33, '签发申请人')
      setActor('方宁')

      mock.calls.setItem.length = 0
      mock.calls.getItem.length = 0
      const started = performance.now()
      const result = runAction('tsreading', RD_A, '确认记录')
      const elapsed = performance.now() - started
      expect(result.ok).toBe(true)
      // 不读、不写校准台账的存储键
      expect(mock.calls.getItem.filter((key) => key.includes('calibration'))).toEqual([])
      expect(mock.calls.setItem.filter((key) => key.includes('calibration'))).toEqual([])
      // 落盘的只有全站仪读数自己的键，且载荷与校准台账规模无关
      expect(mock.calls.setItem).toEqual(['survey-station:entries:tsreading'])
      expect(elapsed).toBeLessThan(100)
    } finally {
      delete (globalThis as Record<string, unknown>).window
      MODULES.forEach((m) => resetRows(m.key))
    }
  })
})

describe('本地存储兼容', () => {
  it('旧版合并存储键在首次读取时拆分迁移', async () => {
    const mock = localStorageMock()
    ;(globalThis as Record<string, unknown>).window = { localStorage: mock }
    try {
      const legacy = {
        cpoint: [
          {
            id: 99,
            status: '已确认',
            pending: false,
            abnormal: false,
            点名: '迁移控制点',
            等级: '一等',
            所在区域: '东堤',
            登记编号: 'CPOI-0099',
            负责人: '秦蔚',
            生效版本: 'V1',
            附注: '',
          },
        ],
      }
      mock.setItem('survey-station:entries', JSON.stringify(legacy))
      vi.resetModules()
      const store = await import('@/data/local-store')
      const rows = store.listRows('cpoint')
      expect(rows.length).toBe(1)
      expect(rows[0]['点名']).toBe('迁移控制点')
      expect(mock.getItem('survey-station:entries')).toBeNull()
      expect(mock.getItem('survey-station:entries:cpoint')).toBeTruthy()
    } finally {
      delete (globalThis as Record<string, unknown>).window
      vi.resetModules()
    }
  })
})
