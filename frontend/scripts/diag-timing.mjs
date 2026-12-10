#!/usr/bin/env node
// 诊断：拆解「点击 → DOM 变更 → 首次绘制回调 → 次帧」三段耗时。
// 每轮用「撤回记录 → 提交确认」把 RD-S33-A 复位到待确认，不刷新页面。
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIST = join(FRONTEND_ROOT, 'dist')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }

function serveDist() {
  return new Promise((resolveServer) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      let path = resolve(join(DIST, `.${decodeURIComponent(url.pathname)}`))
      if (!path.startsWith(DIST)) { res.writeHead(403); res.end(); return }
      if (!extname(path) || !existsSync(path)) path = join(DIST, 'index.html')
      const body = await readFile(path)
      res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => resolveServer({ server, port: server.address().port }))
  })
}

async function main() {
  const { server, port } = await serveDist()
  const appUrl = `http://127.0.0.1:${port}`
  const userDataDir = await mkdtemp(join(tmpdir(), 'calaloan-diag-'))
  const proc = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, '--window-size=1280,800', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolveWs, rejectWs) => {
    let buffer = ''
    const timer = setTimeout(() => rejectWs(new Error('等待 DevTools 超时')), 20000)
    proc.stderr.on('data', (chunk) => {
      buffer += String(chunk)
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) { clearTimeout(timer); resolveWs(match[1]) }
    })
  })
  const ws = new WebSocket(wsUrl)
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let nextId = 1
  const pending = new Map()
  const eventWaiters = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
      return
    }
    if (message.method) {
      for (const waiter of [...eventWaiters]) {
        if (waiter.method === message.method && waiter.sessionId === message.sessionId) {
          eventWaiters.splice(eventWaiters.indexOf(waiter), 1)
          waiter.resolve(message.params)
        }
      }
    }
  })
  const send = (method, params = {}, sessionId) => new Promise((resolveSend, rejectSend) => {
    const id = nextId++
    pending.set(id, (message) => (message.error ? rejectSend(new Error(`${method}: ${message.error.message}`)) : resolveSend(message.result ?? {})))
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
  })
  const waitEvent = (method, sessionId, timeoutMs = 30000) => new Promise((resolveEvent, rejectEvent) => {
    const timer = setTimeout(() => rejectEvent(new Error(`等待 ${method} 超时`)), timeoutMs)
    eventWaiters.push({ method, sessionId, resolve: (params) => { clearTimeout(timer); resolveEvent(params) } })
  })
  const evaluate = async (sessionId, expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result?.value
  }
  const navigate = async (sessionId, url) => {
    const loaded = waitEvent('Page.loadEventFired', sessionId)
    await send('Page.navigate', { url }, sessionId)
    await loaded
  }

  for (const count of [24, 16000]) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    await send('Network.enable', {}, sessionId)
    await send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId)
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId)
    await send('Emulation.setCPUThrottlingRate', { rate: 6 }, sessionId)
    await navigate(sessionId, `${appUrl}/`)
    await evaluate(sessionId, `new Promise((r) => { const t = () => document.querySelector('.data-table') ? r(1) : setTimeout(t, 50); t() })`)
    await evaluate(sessionId, `(() => { localStorage.clear(); return 1 })()`)
    await navigate(sessionId, `${appUrl}/`)
    await evaluate(sessionId, `new Promise((r) => { const t = () => document.querySelector('.data-table') ? r(1) : setTimeout(t, 50); t() })`)
    await evaluate(sessionId, `(() => {
      const key = 'survey-station:entries:calibration'
      const rows = JSON.parse(localStorage.getItem(key))
      const original = rows.find((row) => row['登记编号'] === 'CAL-S33' && row['生效版本'] === 'V2')
      original.status = '已确认'; original.pending = false
      let nextId = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
      while (rows.length < ${count}) {
        rows.push({ id: nextId, status: '已确认', pending: false, abnormal: false, 仪器编号: 'TS-B-' + nextId, 校准项目: '周期检定', 校准日期: '2026-01-01', 登记编号: 'CAL-B-' + String(nextId).padStart(5, '0'), 负责人: '贺兰', 生效版本: 'V1', 附注: '无关历史' })
        nextId += 1
      }
      localStorage.setItem(key, JSON.stringify(rows))
      const loans = JSON.parse(localStorage.getItem('survey-station:entries:calaloan'))
      const loan = loans.find((row) => row['申请编号'] === 'BR-S33')
      loan.status = '已签发'; loan.pending = false; loan['实签名单'] = '方宁'; loan['签发人'] = '秦蔚'
      localStorage.setItem('survey-station:entries:calaloan', JSON.stringify(loans))
      localStorage.setItem('survey-station:actor', '方宁')
      return rows.length
    })()`)
    await navigate(sessionId, `${appUrl}/tsreading`)
    await evaluate(sessionId, `new Promise((r) => { const t = () => document.querySelector('tr[data-testid^="row-"]') ? r(1) : setTimeout(t, 50); t() })`)
    // 页面落定
    await evaluate(sessionId, `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))))`)
    for (let round = 1; round <= 10; round += 1) {
      if (round > 1) {
        // 用应用自身动作把 RD-S33-A 复位到待确认：撤回记录 → 提交确认
        await evaluate(sessionId, `(async () => {
          const click = async (action) => {
            const btn = [...document.querySelectorAll('[data-testid$="-' + action + '"]')]
              .find((el) => el.closest('tr').textContent.includes('RD-S33-A'))
            btn.click()
            await new Promise((r) => { const t = () => {
              const row = btn.closest('tr')
              const want = action === '撤回记录' ? '已撤回' : '待确认'
              if (row.getAttribute('data-status') === want) return r(1)
              setTimeout(t, 20)
            }; t() })
          }
          await click('撤回记录')
          await click('提交确认')
          return 1
        })()`)
        await evaluate(sessionId, `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))`)
      }
      const segments = await evaluate(sessionId, `(async () => {
        const btn = [...document.querySelectorAll('[data-testid$="-确认记录"]')]
          .find((el) => el.closest('tr').textContent.includes('RD-S33-A'))
        const row = btn.closest('tr')
        const t0 = performance.now()
        btn.click()
        await new Promise((resolve) => {
          const observer = new MutationObserver(() => {
            if (row.getAttribute('data-status') === '已确认') { observer.disconnect(); resolve() }
          })
          observer.observe(document.querySelector('tbody'), { attributes: true, subtree: true, attributeFilter: ['data-status'] })
          if (row.getAttribute('data-status') === '已确认') { observer.disconnect(); resolve() }
        })
        const tMutation = performance.now()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const tRaf1 = performance.now()
        const rect1 = row.getBoundingClientRect()
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const tRaf2 = performance.now()
        const rect2 = row.getBoundingClientRect()
        return {
          mutation: Math.round((tMutation - t0) * 10) / 10,
          raf1: Math.round((tRaf1 - tMutation) * 10) / 10,
          raf2: Math.round((tRaf2 - tRaf1) * 10) / 10,
          toRaf1: Math.round((tRaf1 - t0) * 10) / 10,
          total: Math.round((tRaf2 - t0) * 10) / 10,
          layoutOk: rect1.width > 0 && rect1.height > 0 && rect2.width > 0,
        }
      })()`)
      console.log(`台账 ${count} 第 ${String(round).padStart(2)} 次：点击→变更 ${segments.mutation}｜变更→首帧 ${segments.raf1}｜次帧 ${segments.raf2}｜到首帧 ${segments.toRaf1}｜到次帧 ${segments.total} ms｜布局 ${segments.layoutOk}`)
    }
    await send('Target.closeTarget', { targetId }).catch(() => {})
  }
  ws.close()
  proc.kill('SIGKILL')
  server.close()
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {})
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
