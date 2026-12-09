/**
 * dsh-usage-board —— 宿主端
 *
 * 采集 DSH 里每一次模型调用的 token 用量与次数：
 *   1. 实时：挂 `llm/stream` 瀑布（global），包住每条流，读 usage chunk；
 *   2. 历史：首次启用时回放 `$DSH_HOME/sessions/**\/session.v*.jsonl.zstd`，
 *      用 `request/context` 定位 provider/model，用 `assistant/message`.usage 取用量。
 *
 * 数据落在 `$DSH_HOME/usage-board/records.jsonl`（一行一次调用，追加写），
 * 内存里维护按天 / 按模型 / 按供应商 / 按小时的聚合，通过
 * `/api/usage-board/*` 提供给浏览器端看板。
 */
import { appendFile, mkdir, readFile, writeFile, stat, readdir } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import os from 'node:os'
import { summarize as summarizeAliyun, loadCredentials as loadAliyunCredentials } from './aliyun.js'
import { summarize as summarizeLaozhang } from './laozhang.js'
import { summarize as summarizeDeepseek } from './deepseek.js'

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const DATA_DIR = path.join(DSH_HOME, 'usage-board')
const RECORDS_FILE = path.join(DATA_DIR, 'records.jsonl')
const STATE_FILE = path.join(DATA_DIR, 'state.json')

/** 看板时区；服务器与用户都在 Asia/Shanghai。 */
const TZ = process.env.USAGE_BOARD_TZ || 'Asia/Shanghai'
const MAX_RECENT = 120
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** 各提供商能接受的最大查询跨度（与各自模块内的限制保持一致）。 */
const MAX_SPAN = { laozhang: 90, aliyun: 62, deepseek: 90 }

/** 闭区间天数；非法或倒置返回 0。 */
function spanDays(from, to) {
  if (!isValidDay(from) || !isValidDay(to) || from > to) return 0
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)
  return Math.round(ms / 86400000) + 1
}

/** 合法且存在的 YYYY-MM-DD。 */
function isValidDay(value) {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** 解析 ?days= / ?from=&to= 两种范围表达。 */
function parseRange(searchParams) {
  const from = String(searchParams.get('from') || '')
  const to = String(searchParams.get('to') || '')
  const days = Number(searchParams.get('days') || '0')
  if (isValidDay(from) && isValidDay(to) && from <= to) return { days: 0, from, to, custom: true }
  return { days: Number.isFinite(days) && days > 0 ? Math.min(3650, Math.floor(days)) : 0, from: '', to: '', custom: false }
}

const formatterCache = new Map()
function fmtFor(pattern) {
  const key = JSON.stringify(pattern)
  let f = formatterCache.get(key)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, ...pattern })
    formatterCache.set(key, f)
  }
  return f
}
const DAY_FMT = fmtFor({ year: 'numeric', month: '2-digit', day: '2-digit' })
const HOUR_FMT = fmtFor({ hour: '2-digit', hour12: false })

function dayKey(ts) {
  try {
    return DAY_FMT.format(new Date(ts))
  } catch {
    return '1970-01-01'
  }
}

function hourOf(ts) {
  try {
    const h = Number(HOUR_FMT.format(new Date(ts)))
    return Number.isFinite(h) ? ((h % 24) + 24) % 24 : 0
  } catch {
    return 0
  }
}

/* ------------------------------------------------------------------ 聚合 */

function emptyBucket() {
  return { calls: 0, ok: 0, err: 0, missing: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, tokens: 0 }
}

function addRecord(bucket, rec) {
  bucket.calls += 1
  if (rec.ok) bucket.ok += 1
  else bucket.err += 1
  if (rec.u === 0) bucket.missing += 1
  bucket.input += rec.in
  bucket.output += rec.out
  bucket.cacheRead += rec.cr
  bucket.cacheWrite += rec.cw
  bucket.reasoning += rec.rt
  bucket.tokens += rec.tt
}

function mergeBucket(target, source) {
  target.calls += source.calls
  target.ok += source.ok
  target.err += source.err
  target.missing += source.missing
  target.input += source.input
  target.output += source.output
  target.cacheRead += source.cacheRead
  target.cacheWrite += source.cacheWrite
  target.reasoning += source.reasoning
  target.tokens += source.tokens
}

function normalizeSessionId(value) {
  const raw = String(value || '')
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return `session-${raw}`
  return raw
}

function modelKey(provider, model) {
  return `${provider || 'unknown'}\u0000${model || 'unknown'}`
}

function createAggregate() {
  return {
    total: emptyBucket(),
    days: new Map(), // day -> { bucket, hours: [{calls,tokens}], models: Map<mkey,{provider,model,bucket}> }
    models: new Map(), // mkey -> { provider, model, bucket, firstAt, lastAt }
    providers: new Map(), // provider -> bucket
    recent: [],
    count: 0,
  }
}

function applyRecord(agg, rec) {
  const ts = Number(rec.ts) || 0
  const day = dayKey(ts)
  const provider = rec.provider || 'unknown'
  const model = rec.model || 'unknown'
  const key = modelKey(provider, model)
  const hour = hourOf(ts)

  addRecord(agg.total, rec)

  let dayEntry = agg.days.get(day)
  if (dayEntry === undefined) {
    dayEntry = {
      bucket: emptyBucket(),
      hours: Array.from({ length: 24 }, () => ({ calls: 0, tokens: 0 })),
      models: new Map(),
    }
    agg.days.set(day, dayEntry)
  }
  addRecord(dayEntry.bucket, rec)
  dayEntry.hours[hour].calls += 1
  dayEntry.hours[hour].tokens += rec.tt

  let dayModel = dayEntry.models.get(key)
  if (dayModel === undefined) {
    dayModel = { provider, model, bucket: emptyBucket() }
    dayEntry.models.set(key, dayModel)
  }
  addRecord(dayModel.bucket, rec)

  let modelEntry = agg.models.get(key)
  if (modelEntry === undefined) {
    modelEntry = { provider, model, bucket: emptyBucket(), firstAt: ts || Date.now(), lastAt: ts || Date.now() }
    agg.models.set(key, modelEntry)
  }
  addRecord(modelEntry.bucket, rec)
  if (ts && ts < modelEntry.firstAt) modelEntry.firstAt = ts
  if (ts > modelEntry.lastAt) modelEntry.lastAt = ts

  let providerBucket = agg.providers.get(provider)
  if (providerBucket === undefined) {
    providerBucket = emptyBucket()
    agg.providers.set(provider, providerBucket)
  }
  addRecord(providerBucket, rec)

  agg.recent.push(rec)
  if (agg.recent.length > MAX_RECENT) {
    agg.recent.sort((a, b) => a.ts - b.ts)
    agg.recent.splice(0, agg.recent.length - MAX_RECENT)
  }
  agg.count += 1
}

/* ------------------------------------------------------------------ 记录 */

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

function normalizeRecord(raw) {
  const ts = Number(raw.ts) || Date.now()
  const input = num(raw.in)
  const output = num(raw.out)
  return {
    src: String(raw.src || ''),
    ts,
    ms: num(raw.ms),
    provider: String(raw.provider || 'unknown'),
    model: String(raw.model || 'unknown'),
    purpose: raw.purpose ? String(raw.purpose) : '',
    session: raw.session ? normalizeSessionId(raw.session) : '',
    in: input,
    out: output,
    cr: num(raw.cr),
    cw: num(raw.cw),
    rt: num(raw.rt),
    tt: num(raw.tt) || input + output + num(raw.cr) + num(raw.cw),
    ok: raw.ok === 0 || raw.ok === false ? 0 : 1,
    // u=1 表示提供方确实报告过用量；0 表示这次调用没有 usage（不能当成 0 token）
    u: raw.u === 0 ? 0 : raw.u === 1 ? 1 : input + output > 0 ? 1 : 0,
    err: raw.err ? String(raw.err).slice(0, 200) : '',
    day: dayKey(ts),
  }
}

/* ------------------------------------------------------------------ 插件 */

export const name = 'usage-board'
export const inject = ['webServer', 'llm']

export function apply(ctx) {
  const agg = createAggregate() // 全量（含安装前回填），只给旧端点/审计用
  const localAgg = createAggregate() // 只装 ts >= firstSeenAt 的调用，本地面板唯一数据源
  let sinceAt = 0 // firstSeenAt 的运行时副本
  const knownSrc = new Set()
  const liveMin = new Map() // sessionId -> 最早的 live 记录时间
  const bootAt = Date.now()
  let firstSeenAt = null // 首次启用时间，作为自动回填的截止线
  let loadState = 'idle'
  let importState = 'idle'
  let importSummary = null
  let stateError = ''
  let flushQueue = []
  let flushTimer = null
  let backoffUntil = 0
  let flushing = false
  const collector = { attached: false, calls: 0, lastAt: 0, lastError: '' }

  /* ------------------------------------------------ 落盘 */

  async function ensureDir() {
    await mkdir(DATA_DIR, { recursive: true })
  }

  async function flushRecords() {
    if (flushing || flushQueue.length === 0) return
    flushing = true
    const batch = flushQueue
    flushQueue = []
    try {
      await ensureDir()
      await appendFile(RECORDS_FILE, batch.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    } catch (err) {
      collector.lastError = `write failed: ${err?.message || err}`
      // 失败批次放回队首，按退避重试；加载时按 src 去重，重复行不会双计
      flushQueue = batch.concat(flushQueue)
      backoffUntil = Date.now() + 5000
    } finally {
      flushing = false
      if (flushQueue.length > 0) scheduleFlush()
    }
  }

  function scheduleFlush() {
    if (flushTimer !== null) return
    const wait = Math.max(200, backoffUntil - Date.now())
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flushRecords()
    }, wait)
    if (typeof flushTimer.unref === 'function') flushTimer.unref()
  }

  function applyBoth(rec) {
    applyRecord(agg, rec)
    // 只把安装之后的实时记录算进本地面板
    if (sinceAt > 0 && rec.ts >= sinceAt && String(rec.src || '').startsWith('live:')) {
      applyRecord(localAgg, rec)
    }
  }

  function persist(rec) {
    if (rec.src) knownSrc.add(rec.src)
    applyBoth(rec)
    flushQueue.push(rec)
    scheduleFlush()
  }

  async function readState() {
    try {
      const raw = JSON.parse(await readFile(STATE_FILE, 'utf8'))
      return raw !== null && typeof raw === 'object' ? raw : {}
    } catch (err) {
      if (err && err.code === 'ENOENT') return {}
      // 读失败或 JSON 损坏：保留原文件视为异常，交给调用方决定，不能重置安装起点
      stateError = err?.message || String(err)
      return null
    }
  }

  async function writeState(patch) {
    const current = { ...(await readState()), ...patch, updatedAt: Date.now() }
    await ensureDir().catch(() => {})
    await writeFile(STATE_FILE, JSON.stringify(current, null, 2), 'utf8').catch(() => {})
  }

  /* ------------------------------------------------ 载入已有记录 */

  /** 记录文件里最早的实时调用时间（用于状态文件损坏时兜底）。 */
  async function earliestLiveTs() {
    try {
      const text = await readFile(RECORDS_FILE, 'utf8')
      let earliest = 0
      for (const line of text.split('\n')) {
        if (!line.includes('"live:')) continue
        try {
          const rec = JSON.parse(line)
          if (String(rec.src || '').startsWith('live:') && Number(rec.ts) > 0) {
            if (earliest === 0 || rec.ts < earliest) earliest = rec.ts
          }
        } catch {
          /* skip bad line */
        }
      }
      return earliest
    } catch {
      return 0
    }
  }

  async function loadRecords() {
    loadState = 'loading'
    try {
      const text = await readFile(RECORDS_FILE, 'utf8')
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        let raw
        try {
          raw = JSON.parse(trimmed)
        } catch {
          continue
        }
        const rec = normalizeRecord(raw)
        if (rec.src && knownSrc.has(rec.src)) continue
        if (rec.src) knownSrc.add(rec.src)
        if (rec.session && rec.src.startsWith('live:')) {
          const prev = liveMin.get(rec.session)
          if (prev === undefined || rec.ts < prev) liveMin.set(rec.session, rec.ts)
        }
        applyRecord(agg, rec)
        // 本地面板只统计安装之后的实时采集，历史回填永不进入
        if (sinceAt > 0 && rec.ts >= sinceAt && String(rec.src || '').startsWith('live:')) {
          applyRecord(localAgg, rec)
        }
      }
      loadState = 'ready'
    } catch (err) {
      if (err && err.code === 'ENOENT') loadState = 'ready'
      else loadState = `failed: ${err?.message || err}`
    }
  }

  /* ------------------------------------------------ 实时采集 */

  ctx.on(
    'llm/stream',
    (options, next) => tapStream(options, next()),
    { global: true },
  )
  collector.attached = true

  async function* tapStream(options, inner) {
    const began = Date.now()
    let usage
    let failure = ''
    let finished = false
    try {
      for await (const chunk of inner) {
        if (chunk && chunk.type === 'usage' && chunk.usage) {
          usage = chunk.usage
        } else if (chunk && chunk.type === 'finish' && chunk.reason) {
          finished = true
          const kind = chunk.reason.kind
          if (kind === 'error') failure = String(chunk.reason.failure?.code || 'error')
          else if (kind === 'aborted') failure = 'aborted'
        }
        yield chunk
      }
      finished = true
    } catch (err) {
      failure = err?.code || err?.message || String(err)
      throw err
    } finally {
      if (!finished && failure === '') failure = 'aborted'
      collector.calls += 1
      collector.lastAt = began
      try {
        const session = options?.sessionId ? String(options.sessionId) : ''
        const rec = normalizeRecord({
          src: `live:${began}:${Math.random().toString(36).slice(2, 10)}`,
          ts: began,
          ms: Date.now() - began,
          provider: options?.provider,
          model: options?.model,
          purpose: options?.purpose,
          session,
          in: usage?.inputTokens,
          out: usage?.outputTokens,
          cr: usage?.cacheReadTokens,
          cw: usage?.cacheWriteTokens,
          rt: usage?.reasoningTokens,
          tt: usage?.totalTokens,
          ok: failure === '' ? 1 : 0,
          u: usage === undefined ? 0 : 1,
          err: failure,
        })
        if (session) {
          const prev = liveMin.get(session)
          if (prev === undefined || began < prev) liveMin.set(session, began)
        }
        persist(rec)
      } catch (err) {
        collector.lastError = err?.message || String(err)
      }
    }
  }

  /* ------------------------------------------------ 会话日志回放 */

  async function listSessionFiles(root, since) {
    const out = []
    let projects
    try {
      projects = await readdir(root, { withFileTypes: true })
    } catch {
      return out
    }
    for (const project of projects) {
      if (!project.isDirectory()) continue
      const projectDir = path.join(root, project.name)
      let sessions
      try {
        sessions = await readdir(projectDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const session of sessions) {
        if (!session.isDirectory()) continue
        const sessionDir = path.join(projectDir, session.name)
        let files
        try {
          files = await readdir(sessionDir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const file of files) {
          if (!file.isFile()) continue
          if (!/^session\.v\d+\.jsonl\.zstd$/.test(file.name)) continue
          const full = path.join(sessionDir, file.name)
          if (since > 0) {
            const info = await stat(full).catch(() => null)
            if (info !== null && info.mtimeMs < since) continue
          }
          // 与 llm/stream 里的 options.sessionId（session-<uuid>）保持同一格式
          out.push({ file: full, sessionId: session.name })
        }
      }
    }
    return out
  }

  function openSessionLines(file) {
    const child = spawn('zstd', ['-dc', file], { stdio: ['ignore', 'pipe', 'ignore'] })
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    let outcome = { ok: true }
    const done = new Promise((resolve) => {
      child.on('error', (err) => {
        outcome = { ok: false, reason: `spawn: ${err?.message || err}` }
        resolve(outcome)
      })
      child.on('close', (code, signal) => {
        if (code !== 0) outcome = { ok: false, reason: `zstd exit ${code ?? signal}` }
        resolve(outcome)
      })
    })
    return { lines: rl, done, kill: () => child.kill() }
  }

  async function importSessions({ cutoff = Infinity, since = 0 } = {}) {
    if (importState === 'running') return importSummary
    importState = 'running'
    const importStarted = Date.now()
    const summary = { sessions: 0, imported: 0, skipped: 0, failed: 0, ms: 0 }
    try {
      const files = await listSessionFiles(path.join(DSH_HOME, 'sessions'), since)
      summary.sessions = files.length
      for (const entry of files) {
        const reader = openSessionLines(entry.file)
        let current = { provider: '', model: '' }
        let lineNo = 0
        try {
          for await (const line of reader.lines) {
            lineNo += 1
            if (line === '') continue
            if (
              !line.includes('"request/context"') &&
              !line.includes('"assistant/message"') &&
              !line.includes('"model/selection"')
            ) {
              continue
            }
            let event
            try {
              event = JSON.parse(line)
            } catch {
              continue
            }
            const type = event?.type
            if (type === 'request/context') {
              current = { provider: String(event.data?.provider || ''), model: String(event.data?.model || '') }
              continue
            }
            if (type === 'model/selection') {
              current = { provider: String(event.data?.provider || ''), model: String(event.data?.model || '') }
              continue
            }
            if (type !== 'assistant/message') continue
            const usage = event.data?.usage
            if (!usage) continue
            const ts = Number(event.time) || 0
            if (!ts || ts > cutoff) {
              summary.skipped += 1
              continue
            }
            // 同一会话里已经实时记录过的部分不重复导入
            const firstLive = liveMin.get(entry.sessionId)
            if (firstLive !== undefined && ts >= firstLive) {
              summary.skipped += 1
              continue
            }
            const key = `session:${entry.sessionId}:${event.seq ?? `${ts}:${lineNo}`}`
            if (knownSrc.has(key)) {
              summary.skipped += 1
              continue
            }
            knownSrc.add(key)
            const rec = normalizeRecord({
              src: key,
              ts,
              provider: current.provider,
              model: current.model,
              session: entry.sessionId,
              in: usage.inputTokens,
              out: usage.outputTokens,
              cr: usage.cacheReadTokens,
              cw: usage.cacheWriteTokens,
              rt: usage.reasoningTokens,
              tt: usage.totalTokens,
              ok: 1,
            })
            applyRecord(agg, rec)
            // 回填永远不进 localAgg：本地面板只认安装后的实时采集
            flushQueue.push(rec)
            summary.imported += 1
          }
        } catch {
          summary.failed += 1
          // 只有异常提前退出才终止子进程；正常读完时它自己会退出
          try {
            reader.kill()
          } catch {
            /* ignore */
          }
        }
        {
          const outcome = await reader.done
          if (outcome.ok !== true) {
            summary.failed += 1
            summary.lastError = outcome.reason || 'zstd failed'
          }
        }
      }
      if (flushQueue.length > 0) {
        if (flushTimer !== null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        await flushRecords()
      }
      summary.ms = Date.now() - importStarted
      importSummary = summary
      importState = 'done'
      await writeState({
        // 有失败文件时不推进水位：下次仍会重扫，靠 src 去重
        ...(summary.failed > 0 ? {} : { lastImportAt: Date.now() }),
        lastImport: summary,
      })
    } catch (err) {
      importState = `failed: ${err?.message || err}`
    }
    return importSummary
  }

  /* ------------------------------------------------ 汇总视图 */

  function bucketJson(b) {
    return {
      calls: b.calls,
      ok: b.ok,
      err: b.err,
      missing: b.missing || 0,
      input: b.input,
      output: b.output,
      cacheRead: b.cacheRead,
      cacheWrite: b.cacheWrite,
      reasoning: b.reasoning,
      tokens: b.tokens,
    }
  }

  function rangeStartDay(days) {
    if (!Number.isFinite(days) || days <= 0) return null
    const start = new Date(Date.now() - (days - 1) * 86400000)
    return dayKey(start.getTime())
  }

  function buildSummary(options = {}, target = agg) {
    const days = Number(options.days) || 0
    const fromDay = options.from && DAY_RE.test(options.from) ? options.from : rangeStartDay(days)
    const toDay =
      options.to && DAY_RE.test(options.to)
        ? options.to
        : days > 0
          ? dayKey(Date.now())
          : null
    const allDays = [...target.days.keys()].sort()
    const daysOut = []
    const rangeTotal = emptyBucket()
    const rangeModels = new Map()
    const rangeProviders = new Map()
    const rangeHours = Array.from({ length: 24 }, () => ({ calls: 0, tokens: 0 }))

    for (const day of allDays) {
      if (fromDay !== null && day < fromDay) continue
      if (toDay !== null && day > toDay) continue
      const entry = target.days.get(day)
      if (entry === undefined) continue
      mergeBucket(rangeTotal, entry.bucket)
      for (let h = 0; h < 24; h++) {
        rangeHours[h].calls += entry.hours[h].calls
        rangeHours[h].tokens += entry.hours[h].tokens
      }
      const modelsOut = {}
      for (const [key, value] of entry.models) {
        modelsOut[value.model] = (modelsOut[value.model] || 0) + value.bucket.tokens
        let target = rangeModels.get(key)
        if (target === undefined) {
          target = { provider: value.provider, model: value.model, bucket: emptyBucket() }
          rangeModels.set(key, target)
        }
        mergeBucket(target.bucket, value.bucket)
      }
      daysOut.push({ day, ...bucketJson(entry.bucket), models: modelsOut })
    }

    const models = [...rangeModels.values()]
      .map((m) => {
        const meta = target.models.get(modelKey(m.provider, m.model))
        return {
          provider: m.provider,
          model: m.model,
          ...bucketJson(m.bucket),
          avgTokens: m.bucket.calls > 0 ? Math.round(m.bucket.tokens / m.bucket.calls) : 0,
          firstAt: meta?.firstAt ?? 0,
          lastAt: meta?.lastAt ?? 0,
        }
      })
      .sort((a, b) => b.tokens - a.tokens)

    for (const m of rangeModels.values()) {
      let p = rangeProviders.get(m.provider)
      if (p === undefined) {
        p = emptyBucket()
        rangeProviders.set(m.provider, p)
      }
      mergeBucket(p, m.bucket)
    }

    const providers = [...rangeProviders.entries()]
      .map(([provider, bucket]) => ({ provider, ...bucketJson(bucket) }))
      .sort((a, b) => b.tokens - a.tokens)

    const today = dayKey(Date.now())
    const todayEntry = target.days.get(today)
    const recent = [...target.recent]
      .filter((r) => {
        const day = r.day || dayKey(r.ts)
        if (fromDay !== null && day < fromDay) return false
        if (toDay !== null && day > toDay) return false
        return true
      })
      .sort((a, b) => b.ts - a.ts)
      .slice(0, MAX_RECENT)

    return {
      ok: true,
      now: Date.now(),
      tz: TZ,
      range: {
        days: days > 0 ? days : 0,
        custom: options.custom === true,
        from: fromDay ?? daysOut[0]?.day ?? null,
        to: toDay ?? daysOut[daysOut.length - 1]?.day ?? null,
      },
      total: bucketJson(target.total),
      rangeTotal: bucketJson(rangeTotal),
      today: todayEntry ? { day: today, ...bucketJson(todayEntry.bucket) } : { day: today, ...bucketJson(emptyBucket()) },
      days: daysOut,
      models,
      providers,
      hours: rangeHours.map((h, hour) => ({ hour, calls: h.calls, tokens: h.tokens })),
      allModelCount: target.models.size,
      recent: recent.map((r) => ({
        ts: r.ts,
        provider: r.provider,
        model: r.model,
        input: r.in,
        output: r.out,
        cacheRead: r.cr,
        cacheWrite: r.cw,
        reasoning: r.rt,
        tokens: r.tt,
        ms: r.ms,
        ok: r.ok,
        err: r.err,
        purpose: r.purpose,
        session: r.session,
      })),
      collect: collectState(),
    }
  }

  function collectState() {
    return {
      loadState,
      stateError,
      importState,
      importSummary,
      records: agg.count,
      firstSeenAt,
      liveCalls: collector.calls,
      lastAt: collector.lastAt,
      lastError: collector.lastError,
      dataDir: DATA_DIR,
      tz: TZ,
      hook: collector.attached,
    }
  }

  /* ------------------------------------------------ 平台侧对账（阿里云百炼） */

  let aliyunCache = { at: 0, days: -1, data: null }

  async function aliyunUsage(options) {
    const opts = typeof options === 'number' ? { days: options } : options || {}
    const span = Math.max(1, Math.min(62, Math.floor(Number(opts.days) || 30)))
    const key = opts.from && opts.to ? `${opts.from}~${opts.to}` : String(span)
    if (aliyunCache.data !== null && aliyunCache.key === key && Date.now() - aliyunCache.at < 5 * 60 * 1000) {
      return aliyunCache.data
    }
    const credentials = await loadAliyunCredentials()
    const data = await summarizeAliyun({ ...opts, days: span, credentials })
    if (data.ok === true) aliyunCache = { at: Date.now(), key, data }
    return data
  }

  /* ------------------------------------------------ DSH 已注册模型清单 */

  let modelCatalog = { at: 0, data: null }

  async function listRegisteredModels() {
    if (modelCatalog.data !== null && Date.now() - modelCatalog.at < 60 * 1000) return modelCatalog.data
    const providers = typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders() : []
    const withTimeout = (promise, ms) =>
      Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error(`listModels 超时（${ms}ms）`)), ms)
          if (typeof timer.unref === 'function') timer.unref()
        }),
      ])
    const settled = await Promise.allSettled(
      providers.map((provider) =>
        withTimeout(typeof ctx.llm.listModels === 'function' ? ctx.llm.listModels(provider.id) : [], 3000),
      ),
    )
    const out = providers.map((provider, index) => {
      const result = settled[index]
      const models = result.status === 'fulfilled' && Array.isArray(result.value) ? result.value : []
      return {
        provider: provider.id,
        providerName: provider.name,
        error: result.status === 'rejected' ? result.reason?.message || String(result.reason) : '',
        models: models.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description || '',
          inputModalities: Array.isArray(m.inputModalities) ? [...m.inputModalities] : [],
        })),
      }
    })
    const data = { at: Date.now(), providers: out }
    modelCatalog = { at: Date.now(), data }
    return data
  }

  /* ------------------------------------------------ 本地面板：注册表 × 安装后用量 */

  async function buildLocalView(range) {
    const summary = buildSummary(range, localAgg)
    const catalog = await listRegisteredModels()
    const registry = { status: 'ready', providers: [], registeredCount: 0, errors: [] }
    const rows = new Map()

    for (const provider of catalog.providers) {
      registry.providers.push({
        id: provider.provider,
        name: provider.providerName,
        models: provider.models.length,
        error: provider.error,
      })
      if (provider.error) {
        registry.status = 'partial'
        registry.errors.push({ provider: provider.provider, error: provider.error })
      }
      for (const model of provider.models) {
        const key = modelKey(provider.provider, model.id)
        rows.set(key, {
          key,
          provider: provider.provider,
          providerName: provider.providerName,
          model: model.id,
          name: model.name,
          description: model.description,
          registered: true,
          calls: 0,
          tokens: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          avgTokens: 0,
          firstAt: 0,
          lastAt: 0,
        })
        registry.registeredCount += 1
      }
    }
    if (catalog.providers.length === 0) registry.status = 'empty'

    // 记录侧：安装后有调用的模型；不在注册表里的标记为 removed，绝不丢历史
    for (const model of summary.models) {
      const key = modelKey(model.provider, model.model)
      const row = rows.get(key)
      const stats = {
        calls: model.calls,
        tokens: model.tokens,
        input: model.input,
        output: model.output,
        cacheRead: model.cacheRead,
        cacheWrite: model.cacheWrite,
        reasoning: model.reasoning,
        avgTokens: model.avgTokens,
        firstAt: model.firstAt,
        lastAt: model.lastAt,
        err: model.err,
        missing: model.missing,
      }
      if (row !== undefined) {
        Object.assign(row, stats)
      } else {
        rows.set(key, {
          key,
          provider: model.provider,
          providerName: model.provider,
          model: model.model,
          name: model.model,
          description: '',
          registered: false,
          ...stats,
        })
      }
    }

    const models = [...rows.values()].sort((a, b) => b.tokens - a.tokens || String(a.name).localeCompare(String(b.name)))
    return {
      ...summary,
      ok: true,
      source: 'local',
      sinceAt: firstSeenAt,
      models,
      registry,
      usedModels: models.filter((m) => m.calls > 0).length,
      totalModels: models.length,
    }
  }

  /* ------------------------------------------------ 平台面板：官网 API */

  async function buildBillingView(provider, range) {
    if (provider !== 'deepseek' && provider !== 'aliyun' && provider !== 'laozhang') {
      return { ok: false, source: provider, code: 'UNKNOWN_PROVIDER', error: `不支持的提供商：${provider}` }
    }
    const limit = MAX_SPAN[provider] || 120
    if (range.custom === true) {
      const span = spanDays(range.from, range.to)
      if (span === 0) {
        return { ok: false, source: provider, code: 'RANGE_INVALID', error: '日期区间不合法（需 from <= to，且为存在的日期）' }
      }
      if (span > limit) {
        return {
          ok: false,
          source: provider,
          code: 'RANGE_TOO_LONG',
          maxDays: limit,
          requestedDays: span,
          error: `${provider} 最多查询 ${limit} 天，当前跨度 ${span} 天`,
        }
      }
    }
    if (provider === 'deepseek') {
      const account = ctx.get('deepseekAccount') || null
      const data = await summarizeDeepseek({
        days: range.days || 30,
        from: range.custom === true ? range.from : '',
        to: range.custom === true ? range.to : '',
        account,
      })
      return { ...data, source: 'deepseek' }
    }
    if (provider === 'aliyun') {
      const data = await aliyunUsage(range)
      return {
        ...data,
        source: 'aliyun',
        basis: 'billing',
        capabilities: { calls: false, hours: false, cache: false, amount: true },
      }
    }
    const data = await laozhangUsage(range)
    return {
      ...data,
      source: 'laozhang',
      basis: 'accountLogs',
      capabilities: { calls: true, hours: true, cache: false, amount: true },
    }
  }

  /* ------------------------------------------------ 平台侧用量（老张账号全量日志） */

  async function laozhangUsage(options) {
    const opts = typeof options === 'number' ? { days: options } : options || {}
    const span = Math.max(1, Math.min(120, Math.floor(Number(opts.days) || 30)))
    return summarizeLaozhang({ ...opts, days: span })
  }

  /* ------------------------------------------------ 平台侧对账（老张 API） */

  async function platformBilling() {
    const key = process.env.LAOZHANG_API_KEY
    if (!key) return { ok: false, error: 'LAOZHANG_API_KEY 未注入到宿主进程' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 6000)
    try {
      const res = await fetch('https://api2.laozhang.ai/v1/dashboard/billing/usage', {
        headers: { authorization: `Bearer ${key}` },
        signal: controller.signal,
      })
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
      const body = await res.json()
      const raw = Number(body?.total_usage)
      return {
        ok: true,
        provider: 'laozhang',
        totalUsage: Number.isFinite(raw) ? raw : null,
        approxUsd: Number.isFinite(raw) ? Math.round((raw / 100) * 100) / 100 : null,
        fetchedAt: Date.now(),
        note: '账户累计计费额度；按模型明细由 /api/usage-board/laozhang 从平台日志同步。',
      }
    } catch (err) {
      return { ok: false, error: err?.name === 'AbortError' ? '请求超时' : err?.message || String(err) }
    } finally {
      clearTimeout(timer)
    }
  }

  /* ------------------------------------------------ 导出与对账 */

  function csvCell(value) {
    const text = value === undefined || value === null ? '' : String(value)
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }

  /** 按当前区间导出逐条记录（默认不含会话标识）。 */
  async function exportCsv(range, options = {}) {
    const provider = String(options.provider || '')
    const includeSession = options.includeSession === true
    const header = ['time', 'day', 'provider', 'model', 'purpose', 'input', 'output', 'cache_read', 'cache_write', 'reasoning', 'tokens', 'ok', 'error', 'ms']
    if (includeSession) header.push('session')
    const rows = [header.join(',')]
    let text = ''
    try {
      text = await readFile(RECORDS_FILE, 'utf8')
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err
    }
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      let raw
      try {
        raw = JSON.parse(line)
      } catch {
        continue
      }
      const rec = normalizeRecord(raw)
      // days 模式没有显式 from/to，按「今天往前 N 天」算
      const fromDay = range.from || (range.days > 0 ? dayKey(Date.now() - (range.days - 1) * 86400000) : '')
      const toDay = range.to || ''
      if (fromDay && rec.day < fromDay) continue
      if (toDay && rec.day > toDay) continue
      if (provider !== '' && !String(rec.provider || '').startsWith(provider)) continue
      const cells = [
        new Date(rec.ts).toISOString(),
        rec.day,
        rec.provider,
        rec.model,
        rec.purpose,
        rec.in,
        rec.out,
        rec.cr,
        rec.cw,
        rec.rt,
        rec.tt,
        rec.ok,
        rec.err,
        rec.ms,
      ]
      if (includeSession) cells.push(rec.session)
      rows.push(cells.map(csvCell).join(','))
    }
    return rows.join('\n')
  }

  /** 同一区间的本机采集 vs 平台账单，附口径说明。 */
  async function buildReconcileView(provider, range) {
    const prefix = provider === 'aliyun' ? 'qwen' : provider === 'deepseek' ? 'deepseek' : 'laozhang'
    const local = buildSummary(range, localAgg)
    const localModels = local.models.filter((m) => String(m.provider || '').startsWith(prefix))
    const localTotals = localModels.reduce(
      (acc, m) => ({ calls: acc.calls + m.calls, tokens: acc.tokens + m.tokens }),
      { calls: 0, tokens: 0 },
    )
    const platform = await buildBillingView(provider, range)
    const platformHead = platform.ok === true ? platform : null
    const notes = []
    if (platformHead === null) notes.push('平台数据不可用，无法对账')
    else {
      if (platformHead.basis === 'billing') notes.push('平台侧是计费口径，免费额度内的调用不计入')
      if (platformHead.basis === 'accountLogs') notes.push('平台侧含其他客户端的调用')
      if (provider === 'deepseek') notes.push('DeepSeek 需平台登录态才有按天用量')
    }
    return {
      ok: true,
      provider,
      range: local.range,
      local: { calls: localTotals.calls, tokens: localTotals.tokens, models: localModels.length },
      platform: platformHead === null
        ? { ok: false, error: platform.error || 'unavailable', code: platform.code }
        : {
            ok: true,
            calls: platformHead.capabilities && platformHead.capabilities.calls === false ? null : (platformHead.total || {}).calls ?? null,
            tokens: (platformHead.total || {}).tokens ?? null,
            amount: platformHead.total && platformHead.total.amount !== undefined ? platformHead.total.amount : null,
            basis: platformHead.basis,
            coverage: platformHead.coverage || null,
          },
      notes,
      fetchedAt: Date.now(),
    }
  }

  /* ------------------------------------------------ HTTP */

  function json(res, code, body) {
    const data = JSON.stringify(body)
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(data)
  }

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: '/api/usage-board',
        handler: async (req, res) => {
          const url = new URL(req.url || '/', 'http://127.0.0.1')
          const route = url.pathname.slice('/api/usage-board'.length) || '/'
          try {
            if (route === '/summary' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              if (range.custom === false && range.days === 0) range.days = 30
              return json(res, 200, buildSummary(range))
            }
            if (route === '/local' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              return json(res, 200, await buildLocalView(range))
            }
            if (route === '/billing' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              const provider = String(url.searchParams.get('provider') || 'laozhang')
              return json(res, 200, await buildBillingView(provider, range))
            }
            if (route === '/models' && req.method === 'GET') {
              const catalog = await listRegisteredModels()
              return json(res, 200, { ok: true, since: firstSeenAt, providers: catalog.providers })
            }
            if (route === '/export' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              const csv = await exportCsv(range, {
                provider: url.searchParams.get('provider') || '',
                includeSession: url.searchParams.get('includeSession') === '1',
              })
              res.writeHead(200, {
                'content-type': 'text/csv; charset=utf-8',
                'content-disposition': 'attachment; filename="dsh-usage-board.csv"',
                'cache-control': 'no-store',
              })
              return res.end(csv)
            }
            if (route === '/reconcile' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              const provider = String(url.searchParams.get('provider') || 'laozhang')
              return json(res, 200, await buildReconcileView(provider, range))
            }
            if (route === '/state' && req.method === 'GET') {
              return json(res, 200, { ok: true, collect: collectState() })
            }
            if (route === '/import' && req.method === 'POST') {
              // 截止线固定为首次启用时间：首启之后的调用已由实时采集记录，
              // 放开到 now 会让同一次调用被计两次
              const summary = await importSessions({ cutoff: firstSeenAt ?? bootAt, since: 0 })
              return json(res, 200, { ok: true, summary, records: agg.count })
            }
            if (route === '/platform' && req.method === 'GET') {
              return json(res, 200, await platformBilling())
            }
            if (route === '/aliyun' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              return json(res, 200, await aliyunUsage(range.custom ? range : { days: range.days || 30 }))
            }
            if (route === '/laozhang' && req.method === 'GET') {
              const range = parseRange(url.searchParams)
              return json(res, 200, await laozhangUsage(range.custom ? range : { days: range.days || 30 }))
            }
            return json(res, 404, { ok: false, error: 'unknown route' })
          } catch (err) {
            return json(res, 400, { ok: false, error: err?.message || String(err) })
          }
        },
      }),
    'usage-board: http routes',
  )

  /* ------------------------------------------------ 启动 */

  ctx.effect(
    () => {
      void (async () => {
        sinceAt = bootAt // 读取 state 之前的实时调用至少算「安装后」，不会被漏掉
        const state = await readState()
        if (state === null) {
          // 状态文件损坏：保留原文件，用记录里最早的实时调用兜底，绝不重置成 bootAt
          const earliest = await earliestLiveTs()
          firstSeenAt = earliest || bootAt
          sinceAt = firstSeenAt
          loadState = 'state-unreadable'
        } else {
          firstSeenAt = Number(state.firstSeenAt) || bootAt
          sinceAt = firstSeenAt
          if (!Number(state.firstSeenAt)) await writeState({ firstSeenAt })
        }
        await ensureDir().catch(() => {})
        await loadRecords()
        // 「从装上插件开始统计」：不再自动回放历史会话。
        // 历史只能通过显式 /import 补，且只进全量聚合，不进本地面板。
      })()
      return () => {
        if (flushTimer !== null) {
          clearTimeout(flushTimer)
          flushTimer = null
        }
        // 卸载时同步落盘，避免进程退出丢掉最后一批
        if (flushQueue.length > 0) {
          const batch = flushQueue
          flushQueue = []
          try {
            appendFileSync(RECORDS_FILE, batch.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
          } catch (err) {
            collector.lastError = `sync write failed: ${err?.message || err}`
          }
        }
      }
    },
    'usage-board: bootstrap',
  )

  ctx.effect(
    () => {
      const timer = setInterval(() => {
        void flushRecords()
      }, 15000)
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    },
    'usage-board: flush timer',
  )
}
