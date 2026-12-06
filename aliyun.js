/**
 * 阿里云百炼（DashScope）平台侧用量
 *
 * 走 BSS OpenAPI 的 `DescribeInstanceBill`：账单条目里 `InstanceID` 形如
 *   `9301580;ws-xxxx;qwen4-max;output_token;1`
 * 第 3 段是模型、第 4 段是计量项（input_token / output_token / ...），
 * `Usage` 是该计量项的数量，`PretaxAmount` 是金额。
 *
 * 凭据来源（按顺序）：环境变量 ALIBABA_CLOUD_ACCESS_KEY_ID / _SECRET，
 * 否则读 `~/.aliyun/config.json` 里的 profile。
 */
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const ENDPOINT = 'https://business.aliyuncs.com/'
const API_VERSION = '2017-12-14'
const PRODUCT_CODE = 'sfm' // 阿里云百炼（大模型服务平台）
const CACHE_TTL = 10 * 60 * 1000
const MAX_DAYS = 62

function percentEncode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export async function loadCredentials() {
  const id = process.env.ALIBABA_CLOUD_ACCESS_KEY_ID || process.env.ALIYUN_ACCESS_KEY_ID
  const secret = process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET || process.env.ALIYUN_ACCESS_KEY_SECRET
  if (id && secret) return { id, secret, source: 'env' }
  const file = process.env.ALIYUN_CONFIG || path.join(os.homedir(), '.aliyun', 'config.json')
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    const profiles = Array.isArray(raw.profiles) ? raw.profiles : []
    const wanted = process.env.ALIYUN_PROFILE || 'default'
    const profile = profiles.find((p) => p.name === wanted)
    if (profile?.access_key_id && profile?.access_key_secret) {
      return { id: profile.access_key_id, secret: profile.access_key_secret, source: file }
    }
    return null
  } catch {
    return null
  }
}

async function signedCall(action, params, credentials) {
  const query = {
    Action: action,
    Format: 'JSON',
    Version: API_VERSION,
    AccessKeyId: credentials.id,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: crypto.randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ...params,
  }
  const canonical = Object.keys(query)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(query[key])}`)
    .join('&')
  const stringToSign = `GET&%2F&${percentEncode(canonical)}`
  const signature = crypto
    .createHmac('sha1', `${credentials.secret}&`)
    .update(stringToSign)
    .digest('base64')
  const url = `${ENDPOINT}?${canonical}&Signature=${percentEncode(signature)}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const res = await fetch(url, { signal: controller.signal })
    const body = await res.json()
    // BSS 的成功响应里 Code 可能是 '200' 也可能是 'Success'，以 Success 为准
    if (body?.Success !== true) {
      throw new Error(`${body?.Code || res.status}: ${body?.Message || 'aliyun error'}`)
    }
    return body
  } finally {
    clearTimeout(timer)
  }
}

const DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: process.env.USAGE_BOARD_TZ || 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function dayString(date) {
  return DAY_FMT.format(date)
}

function parseInstanceId(instanceId) {
  const parts = String(instanceId || '').split(';')
  const model = (parts[2] || '').trim()
  const meter = (parts[3] || '').trim()
  return { model: model || 'unknown', meter }
}

function meterKind(meter) {
  const m = meter.toLowerCase()
  if (!m) return 'other'
  if (m.includes('output')) return 'output'
  if (m.includes('input')) return 'input'
  if (m.includes('cache')) return 'cache'
  return 'other'
}

const cache = new Map() // day -> { at, items }

async function fetchDay(day, credentials) {
  const hit = cache.get(day)
  if (hit !== undefined && Date.now() - hit.at < CACHE_TTL) return hit.items
  const cycle = day.slice(0, 7)
  const items = []
  for (let page = 1; page <= 20; page++) {
    const body = await signedCall(
      'DescribeInstanceBill',
      {
        BillingCycle: cycle,
        BillingDate: day,
        Granularity: 'DAILY',
        ProductCode: PRODUCT_CODE,
        IsBillingItem: 'true',
        PageNum: page,
        PageSize: 300,
      },
      credentials,
    )
    const data = body?.Data || {}
    const batch = Array.isArray(data.Items) ? data.Items : []
    items.push(...batch)
    const total = Number(data.TotalCount) || 0
    if (batch.length === 0 || items.length >= total) break
  }
  cache.set(day, { at: Date.now(), items })
  return items
}

/**
 * 汇总最近 `days` 天（含今天）的百炼用量。
 * @param {{ days: number, credentials: object }} options
 */
export async function summarize(options) {
  let days = Math.max(1, Math.min(MAX_DAYS, Math.floor(Number(options.days) || 30)))
  const customFrom = typeof options.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.from) ? options.from : ''
  const customTo = typeof options.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(options.to) ? options.to : ''
  const credentials = options.credentials
  if (credentials === null || credentials === undefined) {
    return { ok: false, error: '未找到阿里云 AccessKey（~/.aliyun/config.json 或 ALIBABA_CLOUD_ACCESS_KEY_ID）' }
  }

  const dayList = []
  if (customFrom && customTo) {
    let cursor = Date.parse(`${customFrom}T00:00:00Z`)
    const end = Date.parse(`${customTo}T00:00:00Z`)
    let guard = 0
    while (cursor <= end && guard < MAX_DAYS) {
      dayList.push(dayString(new Date(cursor)))
      cursor += 86400000
      guard += 1
    }
    days = dayList.length
  } else {
    for (let i = days - 1; i >= 0; i--) {
      dayList.push(dayString(new Date(Date.now() - i * 86400000)))
    }
  }

  const byDay = new Map()
  const byModel = new Map()
  const unknownUnits = new Set()
  const errors = []
  let totalInput = 0
  let totalOutput = 0
  let totalAmount = 0

  // 限并发 4，避免账单接口限流
  const queue = dayList.slice()
  async function worker() {
    while (queue.length > 0) {
      const day = queue.shift()
      try {
        const items = await fetchDay(day, credentials)
        let dayInput = 0
        let dayOutput = 0
        let dayAmount = 0
        for (const item of items) {
          const { model, meter } = parseInstanceId(item.InstanceID)
          const kind = meterKind(meter)
          const rawUsage = Number(item.Usage) || 0
          const unit = String(item.UsageUnit || '')
          // 百炼账单按「千/万/百万 tokens」计量；显式映射，匹配不到就不计 token（且不谎报 0）
          const tokenScale = /百万\s*tokens?/i.test(unit)
            ? 1e6
            : /万\s*tokens?/i.test(unit)
              ? 1e4
              : /千\s*tokens?/i.test(unit)
                ? 1e3
                : /tokens?/i.test(unit)
                  ? 1
                  : 0
          const usage = rawUsage * tokenScale
          if (tokenScale === 0) unknownUnits.add(unit || '未标注单位')
          const amount = Number(item.PretaxAmount) || 0
          if (kind === 'input' || kind === 'cache') dayInput += usage
          else if (kind === 'output') dayOutput += usage
          if (kind === 'input' || kind === 'output' || kind === 'cache') {
            let entry = byModel.get(model)
            if (entry === undefined) {
              entry = { model, input: 0, output: 0, amount: 0, meters: new Set(), other: {} }
              byModel.set(model, entry)
            }
            if (tokenScale === 0 && rawUsage > 0) {
              const unitLabel = unit || '次'
              entry.other[unitLabel] = (entry.other[unitLabel] || 0) + rawUsage
            }
            if (kind === 'input' || kind === 'cache') entry.input += usage
            else entry.output += usage
            entry.amount += amount
            entry.meters.add(meter)
          }
          dayAmount += amount
        }
        byDay.set(day, { day, input: dayInput, output: dayOutput, usage: dayInput + dayOutput, amount: dayAmount })
        totalInput += dayInput
        totalOutput += dayOutput
        totalAmount += dayAmount
      } catch (err) {
        errors.push({ day, error: err?.message || String(err) })
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])

  let balance = null
  try {
    const body = await signedCall('QueryAccountBalance', {}, credentials)
    const data = body?.Data || {}
    balance = {
      available: Number(data.AvailableAmount) || 0,
      cash: Number(data.AvailableCashAmount) || 0,
      currency: data.Currency || 'CNY',
    }
  } catch (err) {
    errors.push({ day: 'balance', error: err?.message || String(err) })
  }

  const modelAmount = [...byModel.values()].reduce((sum, m) => sum + m.amount, 0)
  const coveredDays = byDay.size
  const failedDays = errors.filter((e) => e.day !== 'balance').length
  return {
    ok: true,
    product: '阿里云百炼（DashScope）',
    range: { days, from: dayList[0] ?? null, to: dayList[dayList.length - 1] ?? null },
    coverage: { requested: dayList.length, covered: coveredDays, failed: failedDays },
    partial: failedDays > 0 || coveredDays < dayList.length,
    days: [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
    models: [...byModel.values()]
      .map((m) => ({
        model: m.model,
        input: m.input,
        output: m.output,
        usage: m.input + m.output,
        amount: Math.round(m.amount * 1e6) / 1e6,
        other: m.other,
      }))
      .sort((a, b) => b.usage - a.usage),
    total: { input: totalInput, output: totalOutput, usage: totalInput + totalOutput, amount: Math.round(totalAmount * 1e6) / 1e6 },
    otherAmount: Math.round(Math.max(0, totalAmount - modelAmount) * 1e6) / 1e6,
    unknownUnits: [...unknownUnits],
    balance,
    errors,
    fetchedAt: Date.now(),
  }
}
