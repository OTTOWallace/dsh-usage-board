/**
 * 老张 API（api2.laozhang.ai）平台侧用量
 *
 * 用账号登录后读管理接口，拿到**所有客户端**（不只 DSH）的逐次调用记录：
 *   POST /api/user/login            → session cookie + 用户 id
 *   GET  /api/log/self?p=<页>       → 每次请求的 model_name / prompt_tokens / completion_tokens / quota
 *   GET  /api/data/self?...         → 按天×模型金额（备用）
 *
 * 日志接口每页只返回 10 条，这里并发翻页，遇到超出时间范围就停。
 * 凭据优先级：环境变量 LAOZHANG_ACCOUNT_USERNAME/PASSWORD，
 * 其次 `$DSH_HOME/usage-board/account.json`（权限 600）。
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const BASE = 'https://api2.laozhang.ai'
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const ACCOUNT_FILE = path.join(DSH_HOME, 'usage-board', 'account.json')
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const MAX_PAGES = 80
const CACHE_TTL = 5 * 60 * 1000
const SESSION_TTL = 25 * 60 * 1000
// 个人访问令牌（nap_ 开头，usage:read）：不需要登录，不受「登录设备数上限」影响。
// 有它时整条链路跳过 /api/user/login，直接 Authorization 调 /api/log/self 与 /api/user/self。
const ACCESS_TOKEN = String(process.env.LAOZHANG_ACCESS_TOKEN || '').trim()
let lastLoginError = ''

const TZ = process.env.USAGE_BOARD_TZ || 'Asia/Shanghai'
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const HOUR_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false })

let session = null // { cookie, userId, at }
let loginPromise = null
let loginCooldownUntil = 0
let cache = { at: 0, key: '', data: null }
let inFlight = null

export async function loadAccount() {
  const envUser = process.env.LAOZHANG_ACCOUNT_USERNAME
  const envPass = process.env.LAOZHANG_ACCOUNT_PASSWORD
  if (envUser && envPass) return { username: envUser, password: envPass, source: 'env' }
  try {
    const raw = JSON.parse(await readFile(ACCOUNT_FILE, 'utf8'))
    if (raw && raw.username && raw.password) return { ...raw, source: ACCOUNT_FILE }
  } catch {
    /* 没有账号文件就走匿名分支 */
  }
  return null
}

async function login(account) {
  const res = await fetch(`${BASE}/api/user/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': UA },
    body: JSON.stringify({ username: account.username, password: account.password }),
  })
  const body = await res.json().catch(() => ({}))
  if (body?.success !== true || !body?.data?.id) {
    throw new Error(body?.message || `login failed (HTTP ${res.status})`)
  }
  const jar = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  const raw = jar.length > 0 ? jar : [res.headers.get('set-cookie') || '']
  const cookie = raw
    .map((line) => String(line).split(';')[0])
    .filter(Boolean)
    .join('; ')
  session = { cookie, userId: body.data.id, at: Date.now() }
  return session
}

function authHeaders(current, accept = 'application/json') {
  if (current.token === true) {
    return { authorization: ACCESS_TOKEN, 'user-agent': UA, accept }
  }
  return { cookie: current.cookie, 'new-api-user': String(current.userId), 'user-agent': UA, accept }
}

async function ensureSession(account) {
  if (ACCESS_TOKEN !== '') {
    // PAT 模式：不发登录请求，也不占用登录设备名额
    if (session === null || session.token !== true) session = { cookie: '', userId: '', at: Date.now(), token: true }
    return session
  }
  if (session !== null && Date.now() - session.at < SESSION_TTL) return session
  if (Date.now() < loginCooldownUntil) {
    const why = lastLoginError ? `（上次登录失败：${lastLoginError}）` : ''
    throw new Error(`登录冷却中，约 ${Math.ceil((loginCooldownUntil - Date.now()) / 1000)} 秒后再试${why}`)
  }
  // 单飞：并发翻页共享同一次登录，避免触发平台的登录频率限制
  if (loginPromise === null) {
    loginPromise = login(account)
      .then((value) => {
        loginCooldownUntil = 0
        return value
      })
      .catch((err) => {
        lastLoginError = err?.message || String(err)
        loginCooldownUntil = Date.now() + 26000
        session = null
        throw err
      })
      .finally(() => {
        loginPromise = null
      })
  }
  return loginPromise
}

/** 读账户剩余额度（quota）。需要登录态；失败返回 null，不影响用量。 */
async function fetchBalance(account) {
  try {
    const current = await ensureSession(account)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    let body
    try {
      const res = await fetch(`${BASE}/api/user/self`, {
        headers: authHeaders(current),
        signal: controller.signal,
      })
      if (!res.ok) return null
      body = await res.json()
    } finally {
      clearTimeout(timer)
    }
    const data = body && body.data
    if (!data) return null
    const quota = Number(data.quota) || 0
    const used = Number(data.used_quota) || 0
    return {
      quota,
      usedQuota: used,
      usd: Math.round((quota / 500000) * 100) / 100,
      usedUsd: Math.round((used / 500000) * 100) / 100,
      displayName: data.display_name || data.username || '',
    }
  } catch {
    return null
  }
}

async function fetchPage(account, page) {
  const current = await ensureSession(account)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  let res
  try {
    res = await fetch(`${BASE}/api/log/self?p=${page}`, {
      headers: authHeaders(current),
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 401 || res.status === 403) {
    session = null
    throw new Error(`unauthorized (HTTP ${res.status})`)
  }
  if (!res.ok) throw new Error(`log page ${page}: HTTP ${res.status}`)
  let body
  try {
    body = await res.json()
  } catch {
    throw new Error(`log page ${page}: non-JSON response`)
  }
  if (body?.success === false) throw new Error(body?.message || 'log request failed')
  const data = body?.data
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.items)) return data.items
  // 结构不认识必须报错，不能当成「翻到底了」
  throw new Error(`log page ${page}: unknown payload shape`)
}

function dayOf(ms) {
  return DAY_FMT.format(new Date(ms))
}

/** 指定时刻在 TZ 下的 UTC 偏移（毫秒）。 */
function tzOffsetMs(ts) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts))
  const get = (type) => Number((parts.find((p) => p.type === type) || {}).value)
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return asUTC - ts
}

/** 'YYYY-MM-DD' 在 TZ 下当天 00:00:00 的毫秒时间戳。 */
function startOfDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0)
  return guess - tzOffsetMs(guess)
}

/** 'YYYY-MM-DD' 在 TZ 下当天最后一毫秒。 */
function endOfDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  const next = Date.UTC(y, m - 1, d + 1, 0, 0, 0)
  return next - tzOffsetMs(next) - 1
}

const emptyTotals = () => ({ calls: 0, input: 0, output: 0, tokens: 0, quota: 0 })

/**
 * 汇总最近 `days` 天的平台日志（含所有客户端）。
 * @param {{ days: number }} options
 */
export async function summarize(options) {
  const days = Math.max(1, Math.min(120, Math.floor(Number(options?.days) || 30)))
  const customFrom = typeof options?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.from) ? options.from : ''
  const customTo = typeof options?.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.to) ? options.to : ''
  const cacheKey = customFrom && customTo ? `${customFrom}~${customTo}` : `d${days}`
  if (cache.data !== null && cache.key === cacheKey && Date.now() - cache.at < CACHE_TTL) {
    return cache.data
  }
  // 同一区间只跑一次：并发点刷新不会叠加出多组翻页
  if (inFlight !== null && inFlight.key === cacheKey) return inFlight.promise
  const run = () => summarizeOnce({ days, customFrom, customTo, cacheKey })
  const promise = run().finally(() => {
    if (inFlight !== null && inFlight.promise === promise) inFlight = null
  })
  inFlight = { key: cacheKey, promise }
  return promise
}

async function summarizeOnce({ days, customFrom, customTo, cacheKey }) {

  const account = await loadAccount()
  if (account === null && ACCESS_TOKEN === '') {
    return {
      ok: false,
      source: 'laozhang',
      error: '未配置老张账号：把 {username,password} 写到 $DSH_HOME/usage-board/account.json，或设置 LAOZHANG_ACCOUNT_USERNAME/PASSWORD（也可用 LAOZHANG_ACCESS_TOKEN 个人访问令牌）',
    }
  }

  const from = customFrom ? startOfDay(customFrom) : Date.now() - (days - 1) * 86400000
  const toTs = customTo ? Math.floor(endOfDay(customTo) / 1000) : null
  const fromTs = Math.floor(startOfDay(dayOf(from)) / 1000)

  const byModel = new Map()
  const byDay = new Map()
  const hours = Array.from({ length: 24 }, () => ({ calls: 0, tokens: 0 }))
  const recent = []
  const totals = emptyTotals()
  const errors = []
  let pages = 0
  let seen = 0
  let oldest = Infinity
  let truncated = false

  const balancePromise = fetchBalance(account)
  const collected = []
  const seenItems = new Set()
  let stop = false
  let fatal = ''
  for (let batch = 0; batch < MAX_PAGES && !stop; batch += 3) {
    const pageNumbers = []
    // 平台日志分页从 p=0 开始；从 1 起会漏掉最新的一页（10 条）
    for (let i = 0; i < 3 && batch + i < MAX_PAGES; i++) pageNumbers.push(batch + i)
    const results = await Promise.all(
      pageNumbers.map((page) =>
        fetchPage(account, page)
          .then((items) => ({ page, items }))
          .catch((err) => ({ page, items: [], error: err?.message || String(err) })),
      ),
    )
    pages += results.length
    for (const result of results) {
      if (result.error) {
        if (!errors.some((e) => e.error === result.error)) errors.push({ page: result.page, error: result.error })
        if (/登录|login|unauthor|冷却/i.test(result.error)) {
          fatal = result.error
          stop = true
        }
        continue
      }
      if (result.items.length === 0) {
        // 只有确认是空页才收尾；本批有失败页时不把空当成「到底」
        if (!results.some((r) => r.error)) stop = true
        continue
      }
      for (const item of result.items) {
        const ts = Number(item.created_at) || 0
        if (ts === 0) continue
        seen += 1
        if (ts < oldest) oldest = ts
        if (ts < fromTs) {
          stop = true
          continue
        }
        if (toTs !== null && ts > toTs) continue
        const id = item.id || item.request_id || `${ts}:${String(item.model_name || '')}:${item.prompt_tokens}:${item.completion_tokens}`
        if (seenItems.has(id)) continue
        seenItems.add(id)
        collected.push(item)
      }
    }
    if (pages >= MAX_PAGES && !stop) truncated = true
  }

  for (const item of collected) {
    const model = String(item.model_name || 'unknown')
    const input = Number(item.prompt_tokens) || 0
    const output = Number(item.completion_tokens) || 0
    const quota = Number(item.quota) || 0
    const ts = (Number(item.created_at) || 0) * 1000
    const day = dayOf(ts)

    let modelEntry = byModel.get(model)
    if (modelEntry === undefined) {
      modelEntry = { model, ...emptyTotals() }
      byModel.set(model, modelEntry)
    }
    modelEntry.calls += 1
    modelEntry.input += input
    modelEntry.output += output
    modelEntry.tokens += input + output
    modelEntry.quota += quota

    let dayEntry = byDay.get(day)
    if (dayEntry === undefined) {
      dayEntry = { day, calls: 0, input: 0, output: 0, tokens: 0, quota: 0, models: {} }
      byDay.set(day, dayEntry)
    }
    dayEntry.calls += 1
    dayEntry.input += input
    dayEntry.output += output
    dayEntry.tokens += input + output
    dayEntry.quota += quota
    dayEntry.models[model] = (dayEntry.models[model] || 0) + input + output

    const hour = Number(HOUR_FMT.format(new Date(ts))) % 24
    hours[hour].calls += 1
    hours[hour].tokens += input + output
    recent.push({ ts, model, input, output, tokens: input + output, quota })

    totals.calls += 1
    totals.input += input
    totals.output += output
    totals.tokens += input + output
    totals.quota += quota
  }

  const partial = fatal === '' && errors.length > 0
  const data = {
    ok: fatal === '' ,
    partial,
    source: 'laozhang',
    ...(fatal === '' ? {} : { error: fatal }),
    base: BASE,
    range: { days: customFrom ? 0 : days, custom: customFrom !== '', from: customFrom || dayOf(from), to: customTo || dayOf(Date.now()) },
    models: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
    days: [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
    hours: hours.map((h, hour) => ({ hour, ...h })),
    recent: recent.sort((a, b) => b.ts - a.ts).slice(0, 120),
    total: totals,
    balance: await balancePromise,
    coverage: {
      pages,
      records: collected.length,
      scanned: seen,
      oldest: Number.isFinite(oldest) ? dayOf(oldest * 1000) : null,
      truncated,
    },
    errors,
    fetchedAt: Date.now(),
  }
  // 部分页失败的结果不缓存，避免把缺数据当完整结果复用 5 分钟
  if (data.ok && !partial) cache = { at: Date.now(), key: cacheKey, data }
  return data
}
