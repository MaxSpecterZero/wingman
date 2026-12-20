import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { WingView, WingJob } from '../types'
import { DATA } from './data-dir' // written by `wingman install` (your data folder; not in the repo)

// Wingman pane: shows this chat's worker jobs (Codex or API models, live), Wing Inspector trust levels and spend.
// Data comes from the local Wingman broker (127.0.0.1, started by the wingman MCP server).
const PANE = 'wingman-crew'
const EMPTY: WingView = { up: false, at: 0, port: 4777, session: '', jobs: [], card: [], creditsToday: 0, cap: 0, usdToday: 0, usdCap: 0, alerts: [] }
const view = atom({ plugin: 'wingman', key: 'view' } as const, EMPTY, { shape: 'view-1' })

const short = (m: string) => String(m || '').replace(/^gpt-/, '')
const usd = (x: number | null) => (x == null ? '-' : '
const cr = (x: number | null) => (x == null ? '-' : x < 0.01 ? x.toFixed(4) : x.toFixed(3))
const ICON: Record<string, string> = { queued: '..', running: '>>', checking: '>>', done: '??', 'failed-check': 'XX', approved: 'ok', rejected: 'XX', cancelled: '--', failed: 'XX', lost: 'XX' }
const COLOR: Record<string, string> = { running: 'blue', checking: 'blue', done: 'yellow', 'failed-check': 'red', approved: 'green', rejected: 'red', failed: 'red', lost: 'red' }
const TRUST: Record<string, string> = { trusted: 'green', watch: 'yellow', probation: 'yellow', new: 'magenta', benched: 'red' }

let opened = false
let port = 4777
// Optional by design: the pane sleeps until this chat uses a Wingman tool or you run /wingman-crew.
let awake = false
let fails = 0
let tick = 0

function wake($: any) {
  if (awake) return
  awake = true
  $.clock.every(2500, () => {
    tick++
    if (fails > 20 && tick % 12) return // broker stopped (idle): check only every 30 s
    void poll($)
  })
}

async function poll($: any) {
  try {
    try { port = JSON.parse(await $.fs.read(`${DATA}/config.json`)).port || port } catch { /* default */ }
    const session: string = await $.session.id()
    const res = await $.http.fetch(`http://127.0.0.1:${port}/api/state?session=${encodeURIComponent(session)}`, { timeoutMs: 2000 })
    if (!res.ok) throw new Error(String(res.status))
    const s = JSON.parse(res.text)
    const mine = (s.jobs || []).filter((j: any) => j.session === session && !j.internal)
    const jobs: WingJob[] = mine.slice(0, 15).map((j: any) => ({
      id: j.id, title: String(j.title || '').slice(0, 60), role: j.role, model: j.model, tier: j.tier || '', kind: j.kind, status: j.status,
      checkOk: j.check ? !!j.check.ok : null, failed: j.check?.failed || [], verdict: j.review?.verdict || null,
      credits: j.credits ?? null, usd: j.usd ?? null, unit: j.costUnit || 'credits', last: String(j.lastEvent?.text || '').slice(0, 70), audit: !!j.audit,
    }))
    const models = new Set(mine.map((j: any) => j.model))
    const card = (s.card?.rows || []).filter((r: any) => models.has(r.model) || r.status === 'benched')
      .map((r: any) => ({ model: r.model, kind: r.kind, status: r.status, firstTry: r.firstTryRate == null ? '-' : Math.round(r.firstTryRate * 100) + '%' }))
    const alerts = (s.alerts || []).filter((a: any) => Date.now() - a.ts < 3 * 3600e3).slice(-3).map((a: any) => a.text)
    fails = 0
    if (jobs.length) wake($)
    await update($, view, () => ({ up: true, at: Date.now(), port, session, jobs, card, creditsToday: s.creditsToday || 0, cap: s.cfg?.dailyCreditCap || 0, usdToday: s.usdToday || 0, usdCap: s.cfg?.dailyUsdCap || 0, alerts }))
    const running = jobs.filter((j) => j.status === 'running' || j.status === 'checking' || j.status === 'queued').length
    const toReview = jobs.filter((j) => j.status === 'done' || j.status === 'failed-check').length
    $.ui.status(jobs.length ? `wingman: ${running} working, ${toReview} to review` : undefined)
    if (jobs.length && !opened) { opened = true; void $.ui.open({ id: PANE, title: 'Wingman crew' }) }
  } catch {
    fails++
    await update($, view, (v) => ({ ...v, up: false, at: Date.now() }))
  }
}

async function cancel($: any, port: number, id: string) {
  try {
    const token = String(await $.fs.read(`${DATA}/token`)).trim()
    await $.http.fetch(`http://127.0.0.1:${port}/api/jobs/${id}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': token }, body: '{}' })
    $.ui.toast(`Cancelled job ${id}`)
    void poll($)
  } catch { $.ui.toast('Cancel failed: broker not reachable') }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'wingman-crew', description: 'Show the Wingman crew pane (worker jobs for this chat)' })
    // Only look once, and only if Wingman is running (for example this chat used it before a reload).
    try { await $.fs.read(`${DATA}/broker.pid`); void poll($) } catch { /* Wingman is off: do nothing */ }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (String((e as any).tool || '').startsWith('mcp__wingman__')) wake($)
    return next(e)
  })

  on('command.run', { command: 'wingman-crew' }, async $ => {
    opened = true
    wake($)
    await $.ui.open({ id: PANE, title: 'Wingman crew' })
    void poll($)
    return { text: `Wingman pane opened. Full dashboard: http://127.0.0.1:${port}/` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const v = await read($, view)
    const dash = `http://127.0.0.1:${v.port}/?session=${v.session}`

    if (!v.up) {
      return (
        <Box flexDirection="column">
          <Text bold>Wingman</Text>
          <Text dimColor>Broker not running. It starts the first time Claude delegates a step (wingman_delegate).</Text>
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>Wingman crew <Text dimColor>· manager: Claude (this chat)</Text></Text>
          <Text dimColor>Codex {cr(v.creditsToday)} / {v.cap} cr · API {usd(v.usdToday)} / {usd(v.usdCap)} · updated {Math.max(0, Math.round((Date.now() - v.at) / 1000))}s ago</Text>
        </Box>

        {v.alerts.length > 0 && (
          <Box flexDirection="column">
            {v.alerts.map((a) => <Text color="red">! {a}</Text>)}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold>Jobs</Text>
          {v.jobs.length === 0 && <Text dimColor>No worker jobs in this chat yet.</Text>}
          {v.jobs.map((j) => (
            <Box flexDirection="column" key={j.id}>
              <Text>
                <Text color={COLOR[j.status]}>{ICON[j.status] || '  '} {j.status}</Text>
                <Text> {j.role} </Text><Text dimColor>({j.tier ? j.tier + ' · ' : ''}{short(j.model)}, {j.kind}) {j.id}</Text>
                {j.audit ? <Text color="yellow"> audit</Text> : null}
              </Text>
              <Text dimColor>   {j.title}</Text>
              {(j.status === 'running' || j.status === 'checking') && j.last ? <Text dimColor>   now: {j.last}</Text> : null}
              {j.checkOk === false ? <Text color="red">   checks failed: {j.failed.slice(0, 2).join('; ').slice(0, 110)}</Text> : null}
              {j.verdict ? <Text dimColor>   Claude review: {j.verdict} · {j.unit === 'usd' ? usd(j.usd) : cr(j.credits) + ' cr'}</Text> : (j.status === 'done' || j.status === 'failed-check') ? <Text color="yellow">   waiting for Claude's review</Text> : null}
              {(j.status === 'running' || j.status === 'queued') ? <Button onPress={() => cancel($, v.port, j.id)}>Cancel {j.id}</Button> : null}
            </Box>
          ))}
        </Box>

        {v.card.length > 0 && (
          <Box flexDirection="column">
            <Text bold>Wing Inspector</Text>
            {v.card.map((c) => (
              <Text><Text color={TRUST[c.status]}>{c.status.padEnd(9)}</Text> {short(c.model)} · {c.kind} · first try {c.firstTry}</Text>
            ))}
          </Box>
        )}

        <Link href={dash} label="Open full dashboard" />
      </Box>
    )
  })
}
 + (x < 0.01 ? x.toFixed(4) : x.toFixed(2)))
const cr = (x: number | null) => (x == null ? '-' : x < 0.01 ? x.toFixed(4) : x.toFixed(3))
const ICON: Record<string, string> = { queued: '..', running: '>>', checking: '>>', done: '??', 'failed-check': 'XX', approved: 'ok', rejected: 'XX', cancelled: '--', failed: 'XX', lost: 'XX' }
const COLOR: Record<string, string> = { running: 'blue', checking: 'blue', done: 'yellow', 'failed-check': 'red', approved: 'green', rejected: 'red', failed: 'red', lost: 'red' }
const TRUST: Record<string, string> = { trusted: 'green', watch: 'yellow', probation: 'yellow', new: 'magenta', benched: 'red' }

let opened = false
let port = 4777
// Optional by design: the pane sleeps until this chat uses a Wingman tool or you run /wingman-crew.
let awake = false
let fails = 0
let tick = 0

function wake($: any) {
  if (awake) return
  awake = true
  $.clock.every(2500, () => {
    tick++
    if (fails > 20 && tick % 12) return // broker stopped (idle): check only every 30 s
    void poll($)
  })
}

async function poll($: any) {
  try {
    try { port = JSON.parse(await $.fs.read(`${DATA}/config.json`)).port || port } catch { /* default */ }
    const session: string = await $.session.id()
    const res = await $.http.fetch(`http://127.0.0.1:${port}/api/state?session=${encodeURIComponent(session)}`, { timeoutMs: 2000 })
    if (!res.ok) throw new Error(String(res.status))
    const s = JSON.parse(res.text)
    const mine = (s.jobs || []).filter((j: any) => j.session === session)
    const jobs: WingJob[] = mine.slice(0, 15).map((j: any) => ({
      id: j.id, title: String(j.title || '').slice(0, 60), role: j.role, model: j.model, kind: j.kind, status: j.status,
      checkOk: j.check ? !!j.check.ok : null, failed: j.check?.failed || [], verdict: j.review?.verdict || null,
      credits: j.credits ?? null, last: String(j.lastEvent?.text || '').slice(0, 70), audit: !!j.audit,
    }))
    const models = new Set(mine.map((j: any) => j.model))
    const card = (s.card?.rows || []).filter((r: any) => models.has(r.model) || r.status === 'benched')
      .map((r: any) => ({ model: r.model, kind: r.kind, status: r.status, firstTry: r.firstTryRate == null ? '-' : Math.round(r.firstTryRate * 100) + '%' }))
    const alerts = (s.alerts || []).filter((a: any) => Date.now() - a.ts < 3 * 3600e3).slice(-3).map((a: any) => a.text)
    fails = 0
    if (jobs.length) wake($)
    await update($, view, () => ({ up: true, at: Date.now(), port, session, jobs, card, creditsToday: s.creditsToday || 0, cap: s.cfg?.dailyCreditCap || 0, alerts }))
    const running = jobs.filter((j) => j.status === 'running' || j.status === 'checking' || j.status === 'queued').length
    const toReview = jobs.filter((j) => j.status === 'done' || j.status === 'failed-check').length
    $.ui.status(jobs.length ? `wingman: ${running} working, ${toReview} to review` : undefined)
    if (jobs.length && !opened) { opened = true; void $.ui.open({ id: PANE, title: 'Wingman crew' }) }
  } catch {
    fails++
    await update($, view, (v) => ({ ...v, up: false, at: Date.now() }))
  }
}

async function cancel($: any, port: number, id: string) {
  try {
    const token = String(await $.fs.read(`${DATA}/token`)).trim()
    await $.http.fetch(`http://127.0.0.1:${port}/api/jobs/${id}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wingman-token': token }, body: '{}' })
    $.ui.toast(`Cancelled job ${id}`)
    void poll($)
  } catch { $.ui.toast('Cancel failed: broker not reachable') }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'wingman-crew', description: 'Show the Wingman crew pane (Codex worker jobs for this chat)' })
    // Only look once, and only if Wingman is running (for example this chat used it before a reload).
    try { await $.fs.read(`${DATA}/broker.pid`); void poll($) } catch { /* Wingman is off: do nothing */ }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (String((e as any).tool || '').startsWith('mcp__wingman__')) wake($)
    return next(e)
  })

  on('command.run', { command: 'wingman-crew' }, async $ => {
    opened = true
    wake($)
    await $.ui.open({ id: PANE, title: 'Wingman crew' })
    void poll($)
    return { text: `Wingman pane opened. Full dashboard: http://127.0.0.1:${port}/` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const v = await read($, view)
    const dash = `http://127.0.0.1:${v.port}/?session=${v.session}`

    if (!v.up) {
      return (
        <Box flexDirection="column">
          <Text bold>Wingman</Text>
          <Text dimColor>Broker not running. It starts the first time Claude delegates a step (wingman_delegate).</Text>
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>Wingman crew <Text dimColor>· manager: Claude (this chat)</Text></Text>
          <Text dimColor>Codex credits today {cr(v.creditsToday)} / {v.cap} · updated {Math.max(0, Math.round((Date.now() - v.at) / 1000))}s ago</Text>
        </Box>

        {v.alerts.length > 0 && (
          <Box flexDirection="column">
            {v.alerts.map((a) => <Text color="red">! {a}</Text>)}
          </Box>
        )}

        <Box flexDirection="column">
          <Text bold>Jobs</Text>
          {v.jobs.length === 0 && <Text dimColor>No worker jobs in this chat yet.</Text>}
          {v.jobs.map((j) => (
            <Box flexDirection="column" key={j.id}>
              <Text>
                <Text color={COLOR[j.status]}>{ICON[j.status] || '  '} {j.status}</Text>
                <Text> {j.role} </Text><Text dimColor>({short(j.model)}, {j.kind}) {j.id}</Text>
                {j.audit ? <Text color="yellow"> audit</Text> : null}
              </Text>
              <Text dimColor>   {j.title}</Text>
              {(j.status === 'running' || j.status === 'checking') && j.last ? <Text dimColor>   now: {j.last}</Text> : null}
              {j.checkOk === false ? <Text color="red">   checks failed: {j.failed.slice(0, 2).join('; ').slice(0, 110)}</Text> : null}
              {j.verdict ? <Text dimColor>   Claude review: {j.verdict} · {cr(j.credits)} cr</Text> : (j.status === 'done' || j.status === 'failed-check') ? <Text color="yellow">   waiting for Claude's review</Text> : null}
              {(j.status === 'running' || j.status === 'queued') ? <Button onPress={() => cancel($, v.port, j.id)}>Cancel {j.id}</Button> : null}
            </Box>
          ))}
        </Box>

        {v.card.length > 0 && (
          <Box flexDirection="column">
            <Text bold>Wing Inspector</Text>
            {v.card.map((c) => (
              <Text><Text color={TRUST[c.status]}>{c.status.padEnd(9)}</Text> {short(c.model)} · {c.kind} · first try {c.firstTry}</Text>
            ))}
          </Box>
        )}

        <Link href={dash} label="Open full dashboard" />
      </Box>
    )
  })
}
