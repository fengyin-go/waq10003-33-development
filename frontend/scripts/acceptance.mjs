#!/usr/bin/env node
// 外协领用验收脚本：生产构建 dist + 本机 Chromium，
// 视口 1280×800，关闭 HTTP 缓存，CPU 降速 6 倍。
// 覆盖两条签发链路（仅申请人 / 全体具名）与两组台账规模（24 / 16000 条校准记录），
// 每组 5 次独立会话，计量「RD-S33-A 点确认记录 → 结果行首次绘制回调且布局可读」。
// 用法：node scripts/acceptance.mjs [--chromium=/usr/bin/chromium]

import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIST = join(FRONTEND_ROOT, 'dist')
const CHROMIUM = process.argv.find((arg) => arg.startsWith('--chromium='))?.split('=')[1] ?? 'chromium'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function serveDist() {
  return new Promise((resolveServer, rejectServer) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        let path = resolve(join(DIST, `.${decodeURIComponent(url.pathname)}`))
        if (!path.startsWith(DIST)) {
          res.writeHead(403)
          res.end()
          return
        }
        if (!extname(path) || !existsSync(path)) {
          path = join(DIST, 'index.html') // SPA 回退
        }
        const body = await readFile(path)
        res.writeHead(200, {
          'content-type': MIME[extname(path)] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        })
        res.end(body)
      } catch (error) {
        res.writeHead(500)
        res.end(String(error))
      }
    })
    server.on('error', rejectServer)
    server.listen(0, '127.0.0.1', () => resolveServer({ server, port: server.address().port }))
  })
}

class CDP {
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl)
    await new Promise((resolveOpen, rejectOpen) => {
      ws.addEventListener('open', resolveOpen, { once: true })
      ws.addEventListener('error', () => rejectOpen(new Error('CDP WebSocket 连接失败')), { once: true })
    })
    return new CDP(ws)
  }

  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined) {
        const entry = this.pending.get(message.id)
        if (entry) {
          this.pending.delete(message.id)
          if (message.error) {
            entry.reject(new Error(`${entry.method} → ${message.error.message}`))
          } else {
            entry.resolve(message.result ?? {})
          }
        }
        return
      }
      const key = `${message.sessionId ?? ''}:${message.method}`
      for (const listener of [...(this.listeners.get(key) ?? []), ...(this.listeners.get(`*:${message.method}`) ?? [])]) {
        listener(message.params, message.sessionId)
      }
    })
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    return new Promise((resolveSend, rejectSend) => {
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, method })
      this.ws.send(JSON.stringify(payload))
    })
  }

  waitEvent(method, sessionId, timeoutMs = 30000) {
    const key = `${sessionId ?? '*'}:${method}`
    return new Promise((resolveEvent, rejectEvent) => {
      const timer = setTimeout(() => {
        cleanup()
        rejectEvent(new Error(`等待 ${method} 超时`))
      }, timeoutMs)
      const cleanup = () => {
        clearTimeout(timer)
        const list = this.listeners.get(key) ?? []
        this.listeners.set(key, list.filter((fn) => fn !== handler))
      }
      const handler = (params) => {
        cleanup()
        resolveEvent(params)
      }
      const list = this.listeners.get(key) ?? []
      this.listeners.set(key, [...list, handler])
    })
  }

  close() {
    try {
      this.ws.close()
    } catch {
      // 忽略关闭异常
    }
  }
}

async function launchChromium() {
  const userDataDir = await mkdtemp(join(tmpdir(), 'calaloan-accept-'))
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,800',
    'about:blank',
  ]
  const proc = spawn(CHROMIUM, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolveWs, rejectWs) => {
    let buffer = ''
    const timer = setTimeout(() => rejectWs(new Error('等待 DevTools 地址超时')), 20000)
    proc.stderr.on('data', (chunk) => {
      buffer += String(chunk)
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) {
        clearTimeout(timer)
        resolveWs(match[1])
      }
    })
    proc.on('exit', () => {
      clearTimeout(timer)
      rejectWs(new Error('chromium 提前退出'))
    })
  })
  return { proc, wsUrl, userDataDir }
}

async function newSession(cdp) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  await cdp.send('Page.enable', {}, sessionId)
  await cdp.send('Runtime.enable', {}, sessionId)
  await cdp.send('Network.enable', {}, sessionId)
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId)
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
    sessionId,
  )
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 }, sessionId)
  return { sessionId, targetId }
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  )
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
    throw new Error(`页面脚本失败：${detail}`)
  }
  return result.result?.value
}

async function navigate(cdp, sessionId, url) {
  const loaded = cdp.waitEvent('Page.loadEventFired', sessionId, 30000)
  await cdp.send('Page.navigate', { url }, sessionId)
  await loaded
}

async function waitForRows(cdp, sessionId) {
  await evaluate(
    cdp,
    sessionId,
    `new Promise((resolve, reject) => {
      const deadline = performance.now() + 30000
      const tick = () => {
        if (document.querySelector('tr[data-testid^="row-"]')) return resolve(true)
        if (document.querySelector('.data-table tbody tr') || document.querySelector('.stat-card')) return resolve(true)
        if (performance.now() > deadline) return reject(new Error('等待列表渲染超时'))
        setTimeout(tick, 50)
      }
      tick()
    })`,
  )
}

// 页面侧小工具：按单元格精确文本找行、读单元格、读状态与提示。
const INSTALL_HELPERS = `(() => {
  window.__accept = {
    rowIdByCell(text) {
      const rows = [...document.querySelectorAll('tr[data-testid^="row-"]')]
      const found = rows.find((row) => [...row.cells].some((cell) => cell.textContent.trim() === text))
      return found ? found.getAttribute('data-testid').replace('row-', '') : null
    },
    cellText(rowId, header) {
      const table = document.querySelector('table.data-table')
      if (!table) return null
      const headers = [...table.querySelectorAll('th')].map((th) => th.textContent.trim())
      const index = headers.indexOf(header)
      const row = document.querySelector('[data-testid="row-' + rowId + '"]')
      if (index < 0 || !row) return null
      return row.cells[index].textContent.trim()
    },
    rowStatus(rowId) {
      const row = document.querySelector('[data-testid="row-' + rowId + '"]')
      return row ? row.getAttribute('data-status') : null
    },
    errorText() {
      const el = document.querySelector('.error-text')
      return el ? el.textContent.trim() : ''
    },
    noticeText() {
      const el = document.querySelector('.notice-text')
      return el ? el.textContent.trim() : ''
    },
  }
  return true
})()`

async function clickAction(cdp, sessionId, rowId, action) {
  await evaluate(
    cdp,
    sessionId,
    `(() => {
      const btn = document.querySelector('[data-testid="action-${rowId}-${action}"]')
      if (!btn) throw new Error('找不到动作按钮 ${rowId} ${action}')
      btn.click()
      return true
    })()`,
  )
}

async function waitRowStatus(cdp, sessionId, rowId, status, timeoutMs = 10000) {
  await evaluate(
    cdp,
    sessionId,
    `new Promise((resolve, reject) => {
      const deadline = performance.now() + ${timeoutMs}
      const tick = () => {
        const row = document.querySelector('[data-testid="row-${rowId}"]')
        if (row && row.getAttribute('data-status') === '${status}') return resolve(true)
        if (performance.now() > deadline) return reject(new Error('等待行 ${rowId} 变为「${status}」超时'))
        setTimeout(tick, 25)
      }
      tick()
    })`,
  )
}

async function waitError(cdp, sessionId, timeoutMs = 10000) {
  return evaluate(
    cdp,
    sessionId,
    `new Promise((resolve, reject) => {
      const deadline = performance.now() + ${timeoutMs}
      const tick = () => {
        const el = document.querySelector('.error-text')
        if (el && el.textContent.trim()) return resolve(el.textContent.trim())
        if (performance.now() > deadline) return reject(new Error('等待错误提示超时'))
        setTimeout(tick, 25)
      }
      tick()
    })`,
  )
}

async function waitNotice(cdp, sessionId, timeoutMs = 10000) {
  return evaluate(
    cdp,
    sessionId,
    `new Promise((resolve, reject) => {
      const deadline = performance.now() + ${timeoutMs}
      const tick = () => {
        const el = document.querySelector('.notice-text')
        if (el && el.textContent.trim()) return resolve(el.textContent.trim())
        if (performance.now() > deadline) return reject(new Error('等待办理提示超时'))
        setTimeout(tick, 25)
      }
      tick()
    })`,
  )
}

// 计量：从点击 RD-S33-A 的「确认记录」起，到结果行首次绘制回调且布局可读。
async function measureConfirm(cdp, sessionId, rowId) {
  // 先让页面落定（初始渲染、布局与帧调度就绪），再从点击起计
  await evaluate(
    cdp,
    sessionId,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 400))))`,
  )
  return evaluate(
    cdp,
    sessionId,
    `(async () => {
      const btn = document.querySelector('[data-testid="action-${rowId}-确认记录"]')
      if (!btn) throw new Error('找不到 RD-S33-A 的确认按钮')
      const t0 = performance.now()
      btn.click()
      await new Promise((resolve, reject) => {
        const deadline = t0 + 8000
        const observer = new MutationObserver(() => {
          const row = document.querySelector('[data-testid="row-${rowId}"]')
          if (row && row.getAttribute('data-status') === '已确认') {
            observer.disconnect()
            resolve()
          }
        })
        observer.observe(document.querySelector('tbody'), { attributes: true, subtree: true, attributeFilter: ['data-status'] })
        const row = document.querySelector('[data-testid="row-${rowId}"]')
        if (row && row.getAttribute('data-status') === '已确认') {
          observer.disconnect()
          resolve()
        }
        setTimeout(() => {
          observer.disconnect()
          reject(new Error('等待结果行状态翻转超时'))
        }, Math.max(0, deadline - performance.now()))
      })
      // 结果行首次绘制回调：变更后的下一帧回调，此时布局已可读
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const row = document.querySelector('[data-testid="row-${rowId}"]')
      const rect = row.getBoundingClientRect()
      if (!(rect.width > 0 && rect.height > 0)) throw new Error('结果行布局不可读')
      return Math.round((performance.now() - t0) * 100) / 100
    })()`,
  )
}

// 仪器室签认 CAL-S33 V2 原件，并按需把校准台账补到 targetCount 条（只加无关历史）。
const PREPARE_CALIBRATION = (targetCount) => `(() => {
  const key = 'survey-station:entries:calibration'
  const rows = JSON.parse(localStorage.getItem(key))
  const original = rows.find((row) => row['登记编号'] === 'CAL-S33' && row['生效版本'] === 'V2')
  if (!original) throw new Error('找不到 CAL-S33 V2 原件')
  original.status = '已确认'
  original.pending = false
  let nextId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  while (rows.length < ${targetCount}) {
    rows.push({
      id: nextId,
      status: '已确认',
      pending: false,
      abnormal: false,
      仪器编号: 'TS-B-' + nextId,
      校准项目: '周期检定',
      校准日期: '2026-01-01',
      登记编号: 'CAL-B-' + String(nextId).padStart(5, '0'),
      负责人: '贺兰',
      生效版本: 'V1',
      附注: '无关历史',
    })
    nextId += 1
  }
  localStorage.setItem(key, JSON.stringify(rows))
  return rows.length
})()`

const results = []
let failures = 0

function check(label, condition, detail = '') {
  const ok = Boolean(condition)
  results.push({ label, ok, detail })
  if (!ok) failures += 1
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`)
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function gotoModule(cdp, sessionId, appUrl, path) {
  await navigate(cdp, sessionId, `${appUrl}${path}`)
  await waitForRows(cdp, sessionId)
  await evaluate(cdp, sessionId, INSTALL_HELPERS)
}

async function setActorName(cdp, sessionId, name) {
  await evaluate(
    cdp,
    sessionId,
    `(() => { localStorage.setItem('survey-station:actor', ${JSON.stringify(name)}); return true })()`,
  )
}

// 功能会话：完整走一条签发链路，全部通过 UI 办理。
async function functionalSession(cdp, appUrl, mode) {
  const issueAction = mode === 'dual' ? '签发全体具名' : '签发申请人'
  const expectNames = mode === 'dual' ? '方宁、程禾' : '方宁'
  console.log(`\n【功能会话】${mode === 'dual' ? '双人具名持用' : '仅申请人持用'}（校准台账 24 条）`)
  const { sessionId, targetId } = await newSession(cdp)
  try {
    await gotoModule(cdp, sessionId, appUrl, '/')
    await evaluate(cdp, sessionId, `(() => { localStorage.clear(); return true })()`)

    // 1. 原件未确认时签发被拒（CAL-S33-X V3 已确认也不能代替 CAL-S33 V2）
    await gotoModule(cdp, sessionId, appUrl, '/calaloan')
    let brId = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('BR-S33')`)
    check('找到申请 BR-S33', brId !== null)
    await clickAction(cdp, sessionId, brId, issueAction)
    let error = await waitError(cdp, sessionId)
    check('原件待确认时签发被拒（另一合同的 V3 不能代替）', error.includes('已确认原件'), error)

    // 2. 仪器室签认原件 CAL-S33 V2
    await gotoModule(cdp, sessionId, appUrl, '/calibration')
    const calId = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('CAL-S33')`)
    check('校准台账共 24 条基线，找到 CAL-S33 V2', calId !== null)
    await clickAction(cdp, sessionId, calId, '确认记录')
    await waitRowStatus(cdp, sessionId, calId, '已确认')
    check('仪器室签认原件 CAL-S33 V2', true)

    // 3. 从申请 BR-S33 确认签发（没有另选领用人）
    await gotoModule(cdp, sessionId, appUrl, '/calaloan')
    brId = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('BR-S33')`)
    await clickAction(cdp, sessionId, brId, issueAction)
    await waitRowStatus(cdp, sessionId, brId, '已签发')
    const names = await evaluate(cdp, sessionId, `window.__accept.cellText('${brId}', '实签名单')`)
    check(`签发成功，实签名单为「${expectNames}」`, names === expectNames, `实际：${names}`)

    // 4. 重复提交同一次签发只记一次
    await clickAction(cdp, sessionId, brId, mode === 'dual' ? '签发申请人' : '签发全体具名')
    const notice = await waitNotice(cdp, sessionId)
    const namesAfter = await evaluate(cdp, sessionId, `window.__accept.cellText('${brId}', '实签名单')`)
    check('重复提交只记一次，实签名单不被改写', notice.includes('只记一次') && namesAfter === expectNames, notice)

    // 5. 跨单位、名册之外的申请须拒绝
    const brcId = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('BR-S33-C')`)
    await clickAction(cdp, sessionId, brcId, '签发申请人')
    error = await waitError(cdp, sessionId)
    check('跨单位申请 BR-S33-C 签发被拒', error.includes('名册'), error)

    // 6. 方宁确认 RD-S33-A：两种签发下都应办成
    await setActorName(cdp, sessionId, '方宁')
    await gotoModule(cdp, sessionId, appUrl, '/tsreading')
    const rdA = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-A')`)
    const elapsed = await measureConfirm(cdp, sessionId, rdA)
    check('方宁确认 RD-S33-A 办成', true, `耗时 ${elapsed} ms`)
    const audit = {
      凭据: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '复核凭据')`),
      复核人: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '实际复核人')`),
      名单: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '凭据名单')`),
      版次: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '证明版次')`),
      项目: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '项目')`),
    }
    check(
      '办理结果落台账（凭据/复核人/名单/版次/项目）',
      audit.凭据 === 'BR-S33' && audit.复核人 === '方宁' && audit.名单 === expectNames && audit.版次 === 'V2' && audit.项目 === '东堤 P-33',
      JSON.stringify(audit),
    )

    // 7. 程禾确认 RD-S33-B
    await setActorName(cdp, sessionId, '程禾')
    const rdB = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-B')`)
    await clickAction(cdp, sessionId, rdB, '确认记录')
    if (mode === 'dual') {
      await waitRowStatus(cdp, sessionId, rdB, '已确认')
      const who = await evaluate(cdp, sessionId, `window.__accept.cellText('${rdB}', '实际复核人')`)
      check('双人持用下程禾办成自己的 RD-S33-B', who === '程禾', `实际复核人：${who}`)
      // 程禾不能替方宁确认另一笔
      await clickAction(cdp, sessionId, rdA, '确认记录')
      error = await waitError(cdp, sessionId)
      const stillOwn = await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '实际复核人')`)
      check('程禾不能替方宁确认 RD-S33-A', error.includes('代为确认') && stillOwn === '方宁', error)
    } else {
      error = await waitError(cdp, sessionId)
      const status = await evaluate(cdp, sessionId, `window.__accept.rowStatus('${rdB}')`)
      check('仅方宁持用时程禾确认失败，原单保留待核', error.includes('凭据') && status === '待确认', error)
    }

    // 8. 异单位读数与斜距作业不得确认
    await setActorName(cdp, sessionId, '岑砺')
    const rdX = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-X')`)
    await clickAction(cdp, sessionId, rdX, '确认记录')
    error = await waitError(cdp, sessionId)
    check('异单位 RD-S33-X 不得确认', error.includes('凭据'), error)
    await setActorName(cdp, sessionId, '方宁')
    const rdD = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-D')`)
    await clickAction(cdp, sessionId, rdD, '确认记录')
    error = await waitError(cdp, sessionId)
    check('非本作业斜距 RD-S33-D 不得确认', error.includes('凭据'), error)

    // 9. 重开原单：读到实办结果与当时领用的证明；历史办妥记录可按原据查回
    await gotoModule(cdp, sessionId, appUrl, '/tsreading')
    const rdA2 = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-A')`)
    const reopened = {
      状态: await evaluate(cdp, sessionId, `window.__accept.rowStatus('${rdA2}')`),
      凭据: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA2}', '复核凭据')`),
      复核人: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA2}', '实际复核人')`),
      名单: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA2}', '凭据名单')`),
      版次: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA2}', '证明版次')`),
    }
    check(
      '重开 RD-S33-A 读到实办结果与当时领用的证明',
      reopened.状态 === '已确认' && reopened.凭据 === 'BR-S33' && reopened.复核人 === '方宁' && reopened.名单 === expectNames && reopened.版次 === 'V2',
      JSON.stringify(reopened),
    )
    const rdH = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S28-H')`)
    const history = {
      状态: await evaluate(cdp, sessionId, `window.__accept.rowStatus('${rdH}')`),
      凭据: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdH}', '复核凭据')`),
      版次: await evaluate(cdp, sessionId, `window.__accept.cellText('${rdH}', '证明版次')`),
    }
    check(
      '此前办妥的 RD-S28-H 仍可按原据查回',
      history.状态 === '已确认' && history.凭据 === 'BR-S28' && history.版次 === 'V1',
      JSON.stringify(history),
    )
    return elapsed
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
  }
}

// 性能会话：独立会话，准备环境与数据后计量 RD-S33-A 的确认耗时。
async function perfSession(cdp, appUrl, calibrationCount, index) {
  const { sessionId, targetId } = await newSession(cdp)
  try {
    await gotoModule(cdp, sessionId, appUrl, '/')
    await evaluate(cdp, sessionId, `(() => { localStorage.clear(); return true })()`)
    await gotoModule(cdp, sessionId, appUrl, '/')
    const stored = await evaluate(cdp, sessionId, PREPARE_CALIBRATION(calibrationCount))
    if (stored !== calibrationCount) throw new Error(`校准台账准备失败：${stored}`)

    // 仪器室从申请 BR-S33 签发（仅签给申请人）
    await gotoModule(cdp, sessionId, appUrl, '/calaloan')
    const brId = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('BR-S33')`)
    await clickAction(cdp, sessionId, brId, '签发申请人')
    await waitRowStatus(cdp, sessionId, brId, '已签发')

    // 方宁持凭据确认 RD-S33-A，计到结果行首次绘制回调且布局可读
    await setActorName(cdp, sessionId, '方宁')
    await gotoModule(cdp, sessionId, appUrl, '/tsreading')
    const rdA = await evaluate(cdp, sessionId, `window.__accept.rowIdByCell('RD-S33-A')`)
    const elapsed = await measureConfirm(cdp, sessionId, rdA)
    const status = await evaluate(cdp, sessionId, `window.__accept.rowStatus('${rdA}')`)
    const credential = await evaluate(cdp, sessionId, `window.__accept.cellText('${rdA}', '复核凭据')`)
    if (status !== '已确认' || credential !== 'BR-S33') {
      throw new Error(`确认结果异常：status=${status} 凭据=${credential}`)
    }
    console.log(`  会话 ${index}: ${elapsed} ms（校准台账 ${stored} 条）`)
    return elapsed
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
  }
}

async function main() {
  if (!existsSync(join(DIST, 'index.html'))) {
    throw new Error('dist 不存在，请先运行 npm run build')
  }
  const { server, port } = await serveDist()
  const appUrl = `http://127.0.0.1:${port}`
  const { proc, wsUrl, userDataDir } = await launchChromium()
  const cdp = await CDP.connect(wsUrl)
  console.log(`验收环境：${CHROMIUM}，视口 1280×800，HTTP 缓存关闭，CPU 降速 6 倍`)
  console.log(`应用地址：${appUrl}（生产构建 dist）`)
  try {
    await functionalSession(cdp, appUrl, 'single')
    await functionalSession(cdp, appUrl, 'dual')

    console.log('\n【性能验收】基线组：校准台账 24 条，5 次独立会话')
    const baseTimings = []
    for (let i = 1; i <= 5; i += 1) {
      baseTimings.push(await perfSession(cdp, appUrl, 24, i))
    }
    console.log('\n【性能验收】大台账组：校准台账 16000 条，5 次独立会话')
    const largeTimings = []
    for (let i = 1; i <= 5; i += 1) {
      largeTimings.push(await perfSession(cdp, appUrl, 16000, i))
    }
    const baseMedian = median(baseTimings)
    const largeMedian = median(largeTimings)
    console.log(`\n基线组五次：${baseTimings.join(' / ')} ms，中位值 ${baseMedian} ms`)
    console.log(`大台账组五次：${largeTimings.join(' / ')} ms，中位值 ${largeMedian} ms`)
    check('大台账组中位值不高于 100 ms', largeMedian <= 100, `实际 ${largeMedian} ms`)
  } finally {
    cdp.close()
    proc.kill('SIGKILL')
    server.close()
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
  }

  const passed = results.filter((item) => item.ok).length
  console.log(`\n验收结果：${passed} 项通过，${failures} 项失败`)
  if (failures > 0) {
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(`验收执行失败：${error.message}`)
  process.exitCode = 1
})
