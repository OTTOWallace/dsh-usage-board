/**
 * DeepSeek 官网（platform.deepseek.com）用量
 *
 * 事实边界（已实测）：
 *   - API Key 只能读余额：GET https://api.deepseek.com/user/balance
 *   - 按天/按模型的用量是平台网页私有接口，只认登录态 userToken
 *     （GET /api/v0/usage/by_api_key/amount?start=&end=&tz=），API Key 会被 WAF 拦下
 *   - DSH 若登录了 DeepSeek 账号，Host 侧可用 `ctx.deepseekAccount.getPlatformSession()`
 *     拿到 { origin, token, requestHeaders }，才有资格谈用量明细
 *
 * 因此这里分三档返回：auth = 'platform' | 'apiKey' | 'none'。
 * 只有 platform 档才尝试用量接口；其余两档明确告诉调用方「只有余额」。
 */
import { readFile } from 'node:fs/promises'

const BALANCE_URL = 'https://api.deepseek.com/user/balance'
const USAGE_PATHS = {
  amount: '/api/v0/usage/by_api_key/amount',
  cost: '/api/v0/usage/by_api_key/cost',
}
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/

/** API Key 来源：先看环境变量，再看 DSH 的凭据文件（只取这一个 ref）。 */
async function resolveApiKey() {
  const direct = process.env.DEEPSEEK_API_KEY
  if (typeof direct === 'string' && direct.trim() !== '') return direct.trim()
  const file = process.env.DEEPSEEK_API_KEY_FILE
  if (typeof file !== 'string' || file === '') return ''
  try {
    const text = await readFile(file, 'utf8')
    const match = text.match(/^\s*DEEPSEEK_API_KEY:\s*(\S+)\s*$/m)
    return match === null ? '' : match[1]
  } catch {
    return ''
  }
}

function walletRows(wallets) {
  const out = {}
  for (const wallet of Array.isArray(wallets) ? wallets : []) {
    if (!wallet || typeof wallet !== 'object') continue
    const currency = String(wallet.currency || 'CNY')
    const value = Number(wallet.balance)
    if (!Number.isFinite(value)) continue
    out[currency] = (out[currency] || 0) + value
  }
  return out
}

async function readApiKeyBalance(apiKey) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(BALANCE_URL, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`balance HTTP ${res.status}`)
    const body = await res.json()
    const info = Array.isArray(body?.balance_infos) ? body.balance_infos[0] : null
    if (!info) throw new Error('balance payload missing')
    return {
      currency: info.currency || 'CNY',
      total: Number(info.total_balance) || 0,
      granted: Number(info.granted_balance) || 0,
      toppedUp: Number(info.topped_up_balance) || 0,
      available: body?.is_available !== false,
      source: 'apiKey',
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 私有接口的宽进严出解析：剥掉常见外壳后，只接受「有合法日期 + 可转数字」的条目。
 * 任何一步不满足就返回 null —— 调用方据此关掉用量能力，而不是伪造 0。
 */
function normalizeDayValue(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw)
  return null
}

function pickArray(payload) {
  if (Array.isArray(payload)) return payload
  if (payload === null || typeof payload !== 'object') return null
  for (const key of ['items', 'list', 'days', 'records', 'usage', 'series', 'data', 'biz_data']) {
    const value = payload[key]
    if (Array.isArray(value)) return value
    if (value !== null && typeof value === 'object') {
      const nested = pickArray(value)
      if (nested !== null) return nested
    }
  }
  return null
}

const TZ = process.env.USAGE_BOARD_TZ || 'Asia/Shanghai'
const DAY_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })

/** 'YYYY-MM-DD' 在看板时区下当天 00:00 的毫秒时间戳。 */
function dayStartMs(day) {
  const [y, m, d] = day.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0)
  return guess - tzOffsetMinutes() * 60000
}

/** 看板时区相对 UTC 的偏移分钟数（东八区 = 480）。 */
function tzOffsetMinutes() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date())
  const get = (type) => Number((parts.find((p) => p.type === type) || {}).value)
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  return Math.round((asUTC - Date.now()) / 60000)
}

function pickDayKey(entry) {
  for (const key of ['date', 'day', 'stat_date', 'statDate', 'timestamp', 'time']) {
    const value = entry[key]
    if (typeof value === 'string' && DAY_RE.test(value)) return value.slice(0, 10)
    if (typeof value === 'number' && value > 1e9) {
      const ms = value > 1e12 ? value : value * 1000
      const date = new Date(ms)
      if (!Number.isNaN(date.getTime())) return DAY_FMT.format(date)
    }
  }
  return ''
}

function pickValue(entry, keys) {
  for (const key of keys) {
    if (key in entry) {
      const value = normalizeDayValue(entry[key])
      if (value !== null) return value
    }
  }
  return null
}

/**
 * 把某一路私有接口的响应整理成 Map<'YYYY-MM-DD', number>。
 * @returns {{ ok: true, rows: Map<string, number>, models: Map<string, number> } | { ok: false, error: string, shape?: string[] }}
 */
function parseSeries(body, valueKeys) {
  const list = pickArray(body)
  if (list === null || list.length === 0) return { ok: false, error: 'no series', shape: body && typeof body === 'object' ? Object.keys(body) : [] }
  const rows = new Map()
  const models = new Map()
  let accepted = 0
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    const day = pickDayKey(entry)
    if (day === '') continue
    const value = pickValue(entry, valueKeys)
    if (value === null) continue
    accepted += 1
    rows.set(day, (rows.get(day) || 0) + value)
    const model = entry.model || entry.model_name || entry.modelName
    if (typeof model === 'string' && model !== '') {
      models.set(model, (models.get(model) || 0) + value)
    }
  }
  if (accepted === 0) return { ok: false, error: 'no usable rows', shape: Object.keys(body || {}) }
  return { ok: true, rows, models }
}

async function fetchUsagePath(session, path, days, bounds = null) {
  const end = bounds && bounds.end ? bounds.end : Math.floor(Date.now() / 1000)
  const start = bounds && bounds.start ? bounds.start : end - Math.max(1, days) * 86400
  const tzMinutes = tzOffsetMinutes() // 按看板时区，而不是宿主 OS 时区
  const url = `${session.origin}${path}?start=${start}&end=${end}&tz=${tzMinutes}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const res = await fetch(url, {
      headers: {
        ...(session.requestHeaders || {}),
        authorization: `Bearer ${session.token}`,
        accept: 'application/json',
      },
      signal: controller.signal,
    })
    const text = await res.text()
    let body = null
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
    if (body === null) return { ok: false, error: 'non-json body' }
    return { ok: true, body }
  } catch (err) {
    return { ok: false, error: err?.name === 'AbortError' ? 'timeout' : err?.message || String(err) }
  } finally {
    clearTimeout(timer)
  }
}

/** 同时取 token 与金额两路；任一路可独立成功。 */
async function readPlatformUsage(session, days) {
  const [amountRes, costRes] = await Promise.all([
    fetchUsagePath(session, USAGE_PATHS.amount, days, bounds),
    fetchUsagePath(session, USAGE_PATHS.cost, days, bounds),
  ])
  const amount = amountRes.ok ? parseSeries(amountRes.body, ['total_tokens', 'tokens', 'amount', 'usage', 'value']) : { ok: false, error: amountRes.error }
  const cost = costRes.ok ? parseSeries(costRes.body, ['cost', 'total_cost', 'amount', 'spend', 'cny_amount', 'value']) : { ok: false, error: costRes.error }
  if (amount.ok !== true && cost.ok !== true) {
    return { ok: false, error: amount.error || cost.error || 'usage unavailable' }
  }
  const daysOut = []
  const keys = new Set()
  if (amount.ok === true) for (const key of amount.rows.keys()) keys.add(key)
  if (cost.ok === true) for (const key of cost.rows.keys()) keys.add(key)
  for (const day of [...keys].sort()) {
    daysOut.push({
      day,
      tokens: amount.ok === true ? amount.rows.get(day) || 0 : null,
      amount: cost.ok === true ? cost.rows.get(day) || 0 : null,
    })
  }
  const models = []
  if (amount.ok === true) {
    for (const [model, value] of amount.models) models.push({ model, tokens: value, input: 0, output: 0, calls: 0 })
  }
  return {
    ok: true,
    days: daysOut,
    models,
    tokensAvailable: amount.ok === true,
    amountAvailable: cost.ok === true,
  }
}

export async function summarize({ days = 30, from = '', to = '', account = null } = {}) {
  // 自定义区间按看板时区换算成秒级起止，避免「选了日期却查最近 30 天」
  const bounds =
    from !== '' && to !== '' && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
      ? { start: Math.floor(dayStartMs(from) / 1000), end: Math.floor((dayStartMs(to) + 86399999) / 1000) }
      : null
  const apiKey = await resolveApiKey()
  const notes = []
  const errors = []
  let auth = 'none'
  let session = null
  let balance = null
  let usageProbe = null

  if (account !== null && typeof account.getPlatformSession === 'function') {
    try {
      session = await account.getPlatformSession()
    } catch (err) {
      notes.push(`平台登录态读取失败：${err?.message || err}`)
    }
  }
  if (session !== null && typeof session.token === 'string' && session.token !== '') auth = 'platform'

  if (auth === 'platform') {
    try {
      const result = await account.getBalance({
        version: '0.0.0-usage-board',
        locale: 'zh-CN',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      })
      if (result !== null && result.status === 'ready') {
        const normal = walletRows(result.value)
        const bonus = walletRows(result.bonusWallets)
        const currencies = new Set([...Object.keys(normal), ...Object.keys(bonus)])
        const currency = currencies.has('CNY') ? 'CNY' : currencies.has('USD') ? 'USD' : 'CNY'
        balance = {
          currency,
          total: (normal[currency] || 0) + (bonus[currency] || 0),
          granted: bonus[currency] || 0,
          toppedUp: normal[currency] || 0,
          available: true,
          source: 'platform',
        }
      } else {
        notes.push('平台余额读取失败，尝试 API Key 兜底')
      }
    } catch (err) {
      notes.push(`平台余额读取失败：${err?.message || err}`)
    }
  }

  if (balance === null && apiKey) {
    try {
      balance = await readApiKeyBalance(apiKey)
      if (balance !== null && auth === 'none') auth = 'apiKey'
    } catch (err) {
      errors.push({ scope: 'balance', error: err?.name === 'AbortError' ? 'timeout' : err?.message || String(err) })
    }
  }

  if (auth === 'platform') {
    usageProbe = await readPlatformUsage(session, Math.max(1, Math.min(90, Math.floor(days) || 30)))
    if (usageProbe !== null && usageProbe.ok !== true) {
      errors.push({ scope: 'usage', error: usageProbe.error || 'usage failed' })
    }
  }

  const hasUsage = usageProbe !== null && usageProbe.ok === true
  const usageDays = hasUsage ? usageProbe.days : []
  const usageModels = hasUsage ? usageProbe.models : []
  const tokensAvailable = hasUsage && usageProbe.tokensAvailable === true
  const amountAvailable = hasUsage && usageProbe.amountAvailable === true
  const totalTokens = tokensAvailable ? usageDays.reduce((sum, d) => sum + (Number(d.tokens) || 0), 0) : null
  const totalAmount = amountAvailable ? usageDays.reduce((sum, d) => sum + (Number(d.amount) || 0), 0) : null
  if (auth === 'apiKey' || auth === 'none') {
    errors.push({ scope: 'usage', code: 'NO_PLATFORM_SESSION', error: '未登录 DeepSeek 平台，按天用量不可读' })
  } else if (!hasUsage) {
    errors.push({ scope: 'usage', code: 'UPSTREAM_UNRECOGNIZED', error: '平台用量接口不可用或结构未识别' })
  }

  return {
    ok: true,
    source: 'deepseek',
    // basis 描述"这份数据实际是什么"：只有余额，还是余额 + 平台网页用量
    basis: hasUsage ? 'platform' : 'balance',
    auth,
    capabilities: {
      calls: false,
      hours: false,
      cache: false,
      amount: amountAvailable,
      balance: balance !== null,
      usage: hasUsage,
    },
    balance,
    wallet: balance,
    // 只有拿到平台登录态才谈用量；解析不出来的指标一律 null，不伪造 0
    total: { calls: null, tokens: totalTokens, input: null, output: null, usage: totalTokens, amount: totalAmount },
    models: usageModels,
    days: usageDays,
    coverage: { auth, platformUsage: hasUsage, tokensAvailable, amountAvailable },
    notes,
    errors,
    fetchedAt: Date.now(),
  }
}
