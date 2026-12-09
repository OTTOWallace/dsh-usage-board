/**
 * dsh-usage-board —— 浏览器端
 *
 *  - 「用量看板」面板：注册到 `sidebar.panellist`（自动出现在左侧栏「更多」菜单，
 *    与其它插件入口并列），点开后占用 `main` 区域；
 *  - 数据来自宿主 `/api/usage-board/summary`，图表全部用 SVG 手绘。
 */
window.__ModuleLoader__.load({
  id: 'dsh-usage-board',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'usageBoard'
    const PANEL_ID = 'usage-board'
    const LOCAL_PANEL = 'usage-board:local'
    const PLATFORM_PANEL = 'usage-board:platform'

    // 浅色主题用饱和适中的一组；深色主题整体提亮、降饱和，保证在深底上对比度足够
    const PALETTE_LIGHT = [
      '#5b8def', '#3fb6a3', '#e8934a', '#a06cd5', '#e0668a',
      '#3fa9d9', '#8fbf4d', '#d9a03f', '#7a8ce0', '#c96fd0', '#6b7f99',
    ]
    const PALETTE_DARK = [
      '#7da2f5', '#4fd1bd', '#f0a866', '#b98ee6', '#f07f9c',
      '#5fc0e8', '#a8d468', '#e8b85c', '#9aa7ef', '#d986e0', '#93a7c4',
    ]
    const PALETTE = PALETTE_LIGHT

    const INPUT_COLOR = '#5b8def'
    const OUTPUT_COLOR = '#3fb6a3'
    const CACHE_READ_COLOR = '#a06cd5'
    const CACHE_WRITE_COLOR = '#e8934a'

    /* ---------------------------------------------------------------- utils */

    function fmtNumber(n) {
      const v = Number(n) || 0
      if (!Number.isFinite(v)) return '-'
      if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(2)}B`
      if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`
      if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(1)}K`
      return Math.round(v).toLocaleString('zh-CN')
    }

    function fmtFull(n) {
      return (Number(n) || 0).toLocaleString('zh-CN')
    }

    function fmtClock(ts, timeZone) {
      const d = new Date(Number(ts) || 0)
      return d.toLocaleString('zh-CN', {
        timeZone: timeZone || 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    }

    function dayOf(d) {
      const y = d.getFullYear()
      const m = String(d.getMonth() + 1).padStart(2, '0')
      const dd = String(d.getDate()).padStart(2, '0')
      return `${y}-${m}-${dd}`
    }

    function shortDay(day) {
      const parts = String(day).split('-')
      return parts.length === 3 ? `${parts[1]}-${parts[2]}` : String(day)
    }

    function aggregateProviders(rows) {
      const map = new Map()
      for (const row of rows) {
        const key = row.provider || 'unknown'
        let entry = map.get(key)
        if (entry === undefined) {
          entry = {
            provider: key,
            model: key,
            calls: 0,
            ok: 0,
            err: 0,
            missing: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            tokens: 0,
          }
          map.set(key, entry)
        }
        entry.calls += row.calls || 0
        entry.ok += row.ok || 0
        entry.err += row.err || 0
        entry.missing += row.missing || 0
        entry.input += row.input || 0
        entry.output += row.output || 0
        entry.cacheRead += row.cacheRead || 0
        entry.cacheWrite += row.cacheWrite || 0
        entry.reasoning += row.reasoning || 0
        entry.tokens += row.tokens || 0
      }
      return [...map.values()].sort((a, b) => b.tokens - a.tokens)
    }

    async function getJson(url, timeoutMs = 12000) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await fetch(url, { cache: 'no-store', signal: controller.signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.json()
      } catch (err) {
        if (err && err.name === 'AbortError') throw new Error('timeout')
        throw err
      } finally {
        clearTimeout(timer)
      }
    }

    /* -------------------------------------------------------------- styles */

    const CSS = `
.ub-btn{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:4px 11px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .12s linear,color .12s linear}
.ub-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ub-btn:disabled{opacity:.5;cursor:default}
.ub-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.ub-seg{display:inline-flex;align-items:center;gap:2px;padding:2px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.ub-seg button{border:none;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;cursor:pointer}
.ub-seg button:hover:not([aria-pressed=true]){background:var(--dsw-alias-interactive-bg-hover)}
.ub-seg button[aria-pressed=true]{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:0 1px 2px rgba(0,0,0,.06);border:1px solid var(--dsw-alias-border-l3)}
.ub-seg button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.ub-menuItem{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.ub-menuItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ub-menuItem:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.ub-input{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:3px 8px;height:28px;box-sizing:border-box}
.ub-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.ub-pulse{animation:ub-pulse var(--pulse-dur,4s) linear infinite}
@keyframes ub-pulse{from{stroke-dashoffset:296}to{stroke-dashoffset:0}}
.ub-sf-enter{animation:ub-sf-enter 420ms cubic-bezier(.2,.75,.25,1) backwards}
@keyframes ub-sf-enter{from{opacity:0}to{opacity:1}}
.ub-sf-run{animation:ub-sf-run 1800ms linear infinite}
@keyframes ub-sf-run{from{stroke-dashoffset:8}to{stroke-dashoffset:-100}}
.ub-sf-roll{animation:ub-sf-roll 360ms cubic-bezier(.2,.8,.2,1) backwards}
@keyframes ub-sf-roll{from{transform:translateY(22px);opacity:.2}to{transform:translateY(0);opacity:1}}
.ub-sf-band{transition:opacity .16s ease-out}
.ub-sf-target:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
@media (prefers-reduced-motion:reduce){
.ub-sf-enter,.ub-sf-roll,.ub-sf-run,.ub-pulse{animation:none}
.ub-sf-run{display:none}
.ub-sf-band{transition:none}
}
.ub-note{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ub-note[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.ub-src{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ub-src b{font-weight:500;color:var(--dsw-alias-label-secondary)}
`

    if (typeof document !== 'undefined' && document.getElementById('dsh-usage-board-css') === null) {
      const tag = document.createElement('style')
      tag.id = 'dsh-usage-board-css'
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    const S = {
      page: {
        boxSizing: 'border-box',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: 13,
        lineHeight: 1.5,
      },
      bar: {
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '14px clamp(16px, 4vw, 40px) 12px',
        borderBottom: '1px solid var(--dsw-alias-border-l3)',
        background: 'var(--dsw-alias-bg-base)',
      },
      barTitle: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 },
      title: { fontSize: 20, fontWeight: 500, letterSpacing: '.01em' },
      subtitle: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)' },
      body: {
        flex: 1,
        minHeight: 0,
        overflow: 'auto',
        padding: '20px clamp(16px, 4vw, 40px) 56px',
      },
      inner: { maxWidth: 1200, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 24 },
      toolbar: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        padding: '10px 14px',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 14,
        background: 'var(--dsw-alias-bg-base)',
      },
      seg: {
        display: 'inline-flex',
        alignItems: 'center',
        padding: 2,
        gap: 2,
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      segBtn: {
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: 12,
        padding: '4px 10px',
        borderRadius: 6,
        cursor: 'pointer',
      },
      segBtnOn: {
        background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
        boxShadow: '0 1px 2px rgba(0,0,0,.08)',
      },
      ghostBtn: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 11px',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 8,
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)',
        font: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      },
      cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 },
      card: {
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 16,
        background: 'var(--dsw-alias-bg-base)',
        padding: '18px 20px',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        minWidth: 0,
      },
      cardLabel: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
      cardValue: { fontSize: 24, fontWeight: 600, letterSpacing: '-.01em', fontVariantNumeric: 'tabular-nums' },
      cardSub: { fontSize: 11, color: 'var(--dsw-alias-label-caption)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      section: {
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 16,
        background: 'var(--dsw-alias-bg-base)',
        padding: '20px 24px 22px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        minWidth: 0,
      },
      sectionHead: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
      sectionTitle: { fontSize: 14, fontWeight: 500 },
      sectionHint: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
      subHead: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 8 },
      subTitle: { fontSize: 13, fontWeight: 600 },
      subStats: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },
      legend: { display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      legendItem: { display: 'inline-flex', alignItems: 'center', gap: 5 },
      dot: { width: 8, height: 8, borderRadius: 2, flex: 'none' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: {
        textAlign: 'right',
        fontWeight: 500,
        color: 'var(--dsw-alias-label-tertiary)',
        padding: '6px 8px',
        borderBottom: '1px solid var(--dsw-alias-border-l3)',
        whiteSpace: 'nowrap',
      },
      thFirst: { textAlign: 'left' },
      td: {
        textAlign: 'right',
        padding: '7px 8px',
        borderBottom: '1px solid var(--dsw-alias-border-l4)',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      },
      tdFirst: { textAlign: 'left' },
      modelCell: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
      modelName: { overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 260, whiteSpace: 'nowrap' },
      providerTag: {
        fontSize: 10,
        padding: '0 6px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l3)',
        color: 'var(--dsw-alias-label-tertiary)',
        flex: 'none',
      },
      barTrack: { height: 4, width: 56, borderRadius: 2, background: 'var(--dsw-alias-bg-layer-3)', overflow: 'hidden', flex: 'none' },
      tooltip: {
        position: 'absolute',
        pointerEvents: 'none',
        zIndex: 5,
        padding: '6px 9px',
        borderRadius: 8,
        border: '1px solid var(--dsw-alias-border-l3)',
        background: 'var(--dsw-alias-bg-base)',
        boxShadow: '0 6px 20px rgba(0,0,0,.18)',
        fontSize: 11,
        lineHeight: 1.45,
        color: 'var(--dsw-alias-label-primary)',
        whiteSpace: 'nowrap',
      },
      empty: { padding: '28px 0', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 },
      foot: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: 10,
        alignItems: 'center',
        fontSize: 11,
        color: 'var(--dsw-alias-label-caption)',
      },
      chip: {
        padding: '1px 7px',
        borderRadius: 999,
        border: '1px solid var(--dsw-alias-border-l3)',
        color: 'var(--dsw-alias-label-secondary)',
      },
    }

    /* ----------------------------------------------------------- components */

    function Segmented({ value, options, onChange }) {
      return h(
        'div',
        { className: 'ub-seg' },
        options.map((opt) =>
          h(
            'button',
            {
              key: String(opt.value),
              type: 'button',
              'aria-pressed': value === opt.value,
              onClick: () => onChange(opt.value),
            },
            opt.label,
          ),
        ),
      )
    }

    function Card({ label, value, sub }) {
      return h(
        'div',
        { style: S.card },
        h('div', { style: S.cardLabel }, label),
        h('div', { style: S.cardValue }, value),
        sub ? h('div', { style: S.cardSub, title: sub }, sub) : null,
      )
    }

    function Section({ title, hint, right, children }) {
      return h(
        'section',
        { style: S.section },
        h(
          'div',
          { style: S.sectionHead },
          h('div', { style: S.sectionTitle }, title),
          hint ? h('div', { style: S.sectionHint }, hint) : null,
          h('div', { style: { flex: 1 } }),
          right || null,
        ),
        children,
      )
    }

    function Legend({ items }) {
      return h(
        'div',
        { style: S.legend },
        items.map((item) =>
          h(
            'span',
            { key: item.label, style: S.legendItem },
            h('span', { style: Object.assign({}, S.dot, { background: item.color }) }),
            item.label,
          ),
        ),
      )
    }

    /* ------------------------------------------------------------- Sankey */

    function flowPath(x0, y0, h0, x1, y1, h1) {
      const c1 = x0 + (x1 - x0) * 0.42
      const c2 = x0 + (x1 - x0) * 0.58
      return [
        `M ${x0} ${y0}`,
        `C ${c1} ${y0}, ${c2} ${y1}, ${x1} ${y1}`,
        `L ${x1} ${y1 + h1}`,
        `C ${c2} ${y1 + h1}, ${c1} ${y0 + h0}, ${x0} ${y0 + h0}`,
        'Z',
      ].join(' ')
    }

    function Sankey({ models, metric, t, palette = PALETTE_LIGHT, valueKey = 'tokens', currency = '¥' }) {
      const [over, setOver] = React.useState(null)
      const [pin, setPin] = React.useState(null)
      const [tip, setTip] = React.useState(null)
      const wrapRef = React.useRef(null)
      const uid = String(React.useId ? React.useId() : 'ub').replace(/[^a-zA-Z0-9_-]/g, '')
      const gradId = (index) => `ub-flow-${uid}-${index}`

      const valueOf = (m) =>
        valueKey === 'amount'
          ? Number(m.amount) || 0
          : metric === 'calls'
            ? Number(m.calls) || 0
            : Number(m.tokens) || 0

      const rows = models
        .map((m) => ({
          provider: m.provider,
          key: `${m.provider || ''}\u0000${m.model || m.name || ''}`,
          model: m.name || m.model,
          value: valueOf(m),
          calls: m.calls,
          tokens: m.tokens,
          amount: m.amount,
        }))
        .filter((m) => m.value > 0)
        .sort((a, b) => b.value - a.value)

      const top = rows.slice(0, 10)
      const rest = rows.slice(10)
      if (rest.length > 0) {
        top.push({
          provider: '',
          key: '__merged__',
          model: t('otherModels', { count: rest.length }),
          value: rest.reduce((sum, m) => sum + m.value, 0),
          calls: rest.reduce((sum, m) => sum + (Number(m.calls) || 0), 0),
          tokens: rest.reduce((sum, m) => sum + (Number(m.tokens) || 0), 0),
          amount: rest.reduce((sum, m) => sum + (Number(m.amount) || 0), 0),
          merged: true,
        })
      }

      const total = top.reduce((sum, m) => sum + m.value, 0) || 1
      const n = top.length
      const W = 1100
      const leftX = 24
      const leftW = 156
      const rightX = 690
      const rightW = 14
      const padTop = 22
      const gap = 8
      const x0 = leftX + leftW
      const x1 = rightX
      const mid = (x0 + x1) / 2

      // 左端总量卡的高度：固定，让「请求」看起来是一束出口
      const B = n === 1 ? 84 : 120
      // 每条流带的真实厚度只由 value 决定
      const thickness = top.map((m) => (B * m.value) / total)
      // 右侧行高至少 40，保证文字与点击区可用
      const slots = thickness.map((v) => Math.max(40, v))
      const stackH = slots.reduce((a, b) => a + b, 0) + gap * (n - 1)
      const H = Math.max(240, stackH + padTop * 2)
      const srcY = (H - B) / 2

      let rowY = (H - stackH) / 2
      const nodes = top.map((m, index) => {
        const cy = rowY + slots[index] / 2
        const node = {
          ...m,
          index,
          rowY,
          slot: slots[index],
          cy,
          h: Math.max(4, thickness[index]),
          y: cy - Math.max(4, thickness[index]) / 2,
          ratio: m.value / total,
          color: m.merged ? '#93a7c4' : palette[index % palette.length],
        }
        rowY += slots[index] + gap
        return node
      })

      let sy = srcY
      const flows = nodes.map((node) => {
        const y0 = sy
        sy += node.h
        const a = y0 + node.h / 2
        const b = node.cy
        return {
          node,
          y0,
          d: flowPath(x0, y0, node.h, x1, node.y, node.h),
          line: `M ${x0} ${a} C ${mid} ${a}, ${mid} ${b}, ${x1} ${b}`,
        }
      })

      const active = pin === null ? null : nodes.find((v) => v.key === pin) || null
      const share = (r) => (r >= 1 ? '100%' : r < 0.001 ? '<0.1%' : `${(100 * r).toFixed(1)}%`)

      if (rows.length === 0) {
        return h('div', { style: S.empty }, t('empty'))
      }

      function pointerIn(event) {
        const rect = wrapRef.current?.getBoundingClientRect()
        if (rect === undefined || rect === null || event === undefined) return { x: 0, y: 0 }
        const width = rect.width || 360
        let x = event.clientX - rect.left + 14
        let y = event.clientY - rect.top + 14
        if (x + 220 > width) x = Math.max(6, width - 220)
        if (y + 130 > rect.height) y = Math.max(6, y - 138)
        return { x, y }
      }

      const isAmount = valueKey === 'amount'
      const fmtMoney = (v) => {
        const n = Number(v) || 0
        if (n === 0) return `${currency} 0.00`
        if (n < 0.01) return `${currency} ${n.toFixed(4)}`
        return `${currency} ${n.toFixed(2)}`
      }
      const fmtVal = (v) => (isAmount ? fmtMoney(v) : metric === 'calls' ? fmtFull(v) : fmtNumber(v))
      const shownTotal = fmtVal(total)

      return h(
        'div',
        {
          ref: wrapRef,
          style: { position: 'relative', width: '100%' },
          onMouseLeave: () => {
            setOver(null)
            setTip(null)
          },
        },
        h(
          'svg',
          {
            viewBox: `0 0 ${W} ${H}`,
            width: '100%',
            preserveAspectRatio: 'xMidYMid meet',
            role: 'img',
            'aria-label': t('flowTitle'),
            style: { display: 'block', width: '100%', height: 'auto', overflow: 'visible' },
          },
          h(
            'defs',
            null,
            ...flows.map((flow) =>
              h(
                'linearGradient',
                {
                  key: `g-${flow.node.index}`,
                  id: gradId(flow.node.index),
                  gradientUnits: 'userSpaceOnUse',
                  x1: x0,
                  y1: 0,
                  x2: x1,
                  y2: 0,
                },
                h('stop', { offset: '0%', stopColor: '#EC4899', stopOpacity: 0.48 }),
                h('stop', { offset: '45%', stopColor: flow.node.color, stopOpacity: 0.14 }),
                h('stop', { offset: '100%', stopColor: flow.node.color, stopOpacity: 0.65 }),
              ),
            ),
            h(
              'linearGradient',
              { id: `ub-src-${uid}`, x1: '0', y1: '0', x2: '0', y2: '1' },
              h('stop', { offset: '0%', stopColor: '#F9A8D4' }),
              h('stop', { offset: '100%', stopColor: '#EC4899' }),
            ),
            h(
              'linearGradient',
              { id: `ub-spine-${uid}`, x1: '0', y1: '0', x2: '0', y2: '1' },
              h('stop', { offset: '0%', stopColor: '#F472B6' }),
              h('stop', { offset: '50%', stopColor: '#EC4899' }),
              h('stop', { offset: '100%', stopColor: '#DB2777' }),
            ),
          ),
          // —— 流带（先画，节点压住接缝）——
          flows.map((flow) => {
            const node = flow.node
            const hot = over === node.key || (active !== null && active.key === node.key)
            const dim = active !== null && active.key !== node.key
            return h(
              'g',
              {
                key: `f-${node.index}`,
                className: 'ub-sf-enter',
                style: { animationDelay: `${node.index * 40}ms` },
              },
              h('path', {
                d: flow.d,
                fill: node.color,
                opacity: dim ? 0.04 : 0.08,
                stroke: 'none',
                pointerEvents: 'none',
              }),
              h('path', {
                className: 'ub-sf-band',
                d: flow.d,
                fill: `url(#${gradId(node.index)})`,
                opacity: dim ? 0.1 : hot ? 0.72 : 0.42,
                stroke: 'none',
                onMouseEnter: (event) => {
                  setOver(node.key)
                  setTip({ node, ...pointerIn(event) })
                },
                onMouseMove: (event) => setTip((prev) => (prev === null ? prev : { ...prev, ...pointerIn(event) })),
                style: { cursor: 'pointer' },
              }),
              (hot || node.ratio < 0.01) &&
                h('path', {
                  d: flow.line,
                  fill: 'none',
                  stroke: node.color,
                  strokeWidth: hot ? 1.8 : 0.9,
                  opacity: hot ? 0.95 : dim ? 0.1 : 0.42,
                  pointerEvents: 'none',
                }),
              node.index < 3 &&
                h('path', {
                  className: 'ub-pulse',
                  d: flow.line,
                  fill: 'none',
                  stroke: node.color,
                  strokeWidth: 1.2,
                  strokeLinecap: 'round',
                  strokeDasharray: '36 260',
                  opacity: dim ? 0.12 : 0.55,
                  pointerEvents: 'none',
                  style: { '--pulse-dur': `${(5.5 - node.ratio * 3.3).toFixed(2)}s` },
                }),
              hot &&
                h('path', {
                  className: 'ub-sf-run',
                  d: flow.line,
                  pathLength: 100,
                  fill: 'none',
                  stroke: '#ffffff',
                  strokeWidth: 2.4,
                  strokeLinecap: 'round',
                  strokeDasharray: '6 102',
                  opacity: 0.9,
                  pointerEvents: 'none',
                }),
            )
          }),
          // —— 左侧总量卡 ——
          h(
            'g',
            null,
            // 外圈光晕（不用 blur，靠放大 + 低透明度，性能更稳）
            h('rect', {
              x: leftX - 6,
              y: srcY - 6,
              width: leftW + 12,
              height: B + 12,
              rx: 20,
              fill: '#EC4899',
              fillOpacity: 0.1,
            }),
            h('rect', {
              x: leftX,
              y: srcY,
              width: leftW,
              height: B,
              rx: 14,
              fill: 'var(--dsw-alias-bg-base)',
            }),
            h('rect', {
              x: leftX,
              y: srcY,
              width: leftW,
              height: B,
              rx: 14,
              fill: `url(#ub-src-${uid})`,
              fillOpacity: 0.14,
              stroke: '#EC4899',
              strokeOpacity: 0.42,
              strokeWidth: 1,
            }),
            // 顶部玻璃反光
            h('rect', {
              x: leftX + 1,
              y: srcY + 1,
              width: leftW - 2,
              height: 12,
              rx: 8,
              fill: '#ffffff',
              fillOpacity: 0.16,
            }),
            h('rect', {
              x: leftX + leftW - 5,
              y: srcY + 8,
              width: 6,
              height: B - 16,
              rx: 3,
              fill: `url(#ub-spine-${uid})`,
            }),
            h(
              'text',
              {
                x: leftX + leftW / 2,
                y: srcY + B / 2 - 10,
                textAnchor: 'middle',
                fill: 'var(--dsw-alias-label-primary)',
                fontSize: 13,
                fontWeight: 550,
              },
              t('myRequests'),
            ),
            h(
              'svg',
              { x: leftX, y: srcY + B / 2 - 2, width: leftW, height: 26, overflow: 'hidden' },
              h(
                'g',
                { key: `${metric}:${shownTotal}`, className: 'ub-sf-roll' },
                h(
                  'text',
                  {
                    x: leftW / 2,
                    y: 19,
                    textAnchor: 'middle',
                    fill: 'var(--dsw-alias-label-primary)',
                    fontSize: 21,
                    fontWeight: 700,
                    style: { fontVariantNumeric: 'tabular-nums' },
                  },
                  shownTotal,
                ),
              ),
            ),
            h(
              'text',
              {
                x: leftX + leftW / 2,
                y: srcY + B / 2 + 30,
                textAnchor: 'middle',
                fill: 'var(--dsw-alias-label-tertiary)',
                fontSize: 11,
              },
              isAmount ? t('amount') : metric === 'calls' ? t('calls') : t('metricTokens'),
            ),
          ),
          // —— 右侧模型行 ——
          nodes.map((node) => {
            const hot = over === node.key || (active !== null && active.key === node.key)
            const dim = active !== null && active.key !== node.key
            const barH = Math.max(6, node.h)
            const lx = rightX + rightW + 14
            const chars = Array.from(node.model)
            let name = ''
            let units = 0
            for (const ch of chars) {
              units += ch.codePointAt(0) > 255 ? 2 : 1
              if (units > 26) {
                name += '…'
                break
              }
              name += ch
            }
            return h(
              'g',
              {
                key: `n-${node.index}`,
                className: 'ub-sf-target ub-sf-enter',
                style: { animationDelay: `${node.index * 40}ms`, cursor: 'pointer' },
                role: 'button',
                tabIndex: 0,
                'aria-pressed': active !== null && active.key === node.key,
                'aria-label': `${node.model}, ${fmtFull(node.value)}, ${share(node.ratio)}`,
                onMouseEnter: (event) => {
                  setOver(node.key)
                  setTip({ node, ...pointerIn(event) })
                },
                onMouseMove: (event) => setTip((prev) => (prev === null ? prev : { ...prev, ...pointerIn(event) })),
                onClick: () => setPin((prev) => (prev === node.key ? null : node.key)),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setPin((prev) => (prev === node.key ? null : node.key))
                  }
                  if (event.key === 'Escape') setPin(null)
                },
              },
              h('title', null, node.model),
              h('rect', {
                x: rightX - 8,
                y: node.rowY,
                width: W - rightX - 4,
                height: node.slot,
                rx: 8,
                fill: hot ? node.color : 'transparent',
                fillOpacity: hot ? 0.08 : 0,
              }),
              hot &&
                h('rect', {
                  x: rightX - 4,
                  y: node.cy - barH / 2 - 4,
                  width: rightW + 8,
                  height: barH + 8,
                  rx: 7,
                  fill: node.color,
                  fillOpacity: 0.22,
                }),
              h('rect', {
                x: rightX,
                y: node.cy - barH / 2,
                width: rightW,
                height: barH,
                rx: Math.min(4, barH / 2),
                fill: node.color,
                stroke: node.color,
                strokeWidth: hot ? 1.8 : 0.8,
                opacity: dim ? 0.55 : 1,
              }),
              h('rect', {
                x: rightX + 1,
                y: node.cy - barH / 2 + 1,
                width: Math.max(2, rightW - 2),
                height: 2,
                rx: 1,
                fill: '#ffffff',
                fillOpacity: barH > 4 ? 0.35 : 0,
                pointerEvents: 'none',
              }),
              h(
                'svg',
                { x: lx, y: node.cy - 13, width: 250, height: 26, overflow: 'hidden' },
                h(
                  'text',
                  {
                    x: 0,
                    y: 18,
                    fill: 'var(--dsw-alias-label-primary)',
                    fontSize: 14,
                    fontWeight: hot ? 650 : 550,
                  },
                  name,
                ),
              ),
              h(
                'text',
                {
                  x: 972,
                  y: node.cy + 5,
                  textAnchor: 'end',
                  fill: 'var(--dsw-alias-label-primary)',
                  fontSize: 14,
                  fontWeight: 600,
                  style: { fontVariantNumeric: 'tabular-nums' },
                },
                fmtVal(node.value),
              ),
              h('rect', {
                x: 986,
                y: node.cy - 10,
                width: 76,
                height: 20,
                rx: 10,
                fill: node.color,
                fillOpacity: hot ? 0.24 : 0.13,
              }),
              h(
                'text',
                {
                  x: 1024,
                  y: node.cy + 4,
                  textAnchor: 'middle',
                  fill: hot ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                  fontSize: 11.5,
                  fontWeight: 600,
                  style: { fontVariantNumeric: 'tabular-nums' },
                },
                share(node.ratio),
              ),
            )
          }),
        ),
        tip !== null
          ? h(
              'div',
              {
                style: {
                  position: 'absolute',
                  left: tip.x,
                  top: tip.y,
                  pointerEvents: 'none',
                  zIndex: 5,
                  minWidth: 186,
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--dsw-alias-border-l3)',
                  background: 'var(--dsw-alias-bg-base)',
                  boxShadow: '0 8px 24px rgba(0,0,0,.16)',
                  fontSize: 12,
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 13, marginBottom: 6 } },
                h('span', { style: Object.assign({}, S.dot, { background: tip.node.color }) }),
                tip.node.model,
              ),
              h(
                'div',
                { style: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 16px' } },
                valueKey === 'amount'
                  ? h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, t('amount'))
                  : h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, t('tokens')),
                valueKey === 'amount'
                  ? h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtMoney(tip.node.amount))
                  : h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtFull(tip.node.tokens)),
                valueKey === 'amount' ? null : h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, t('calls')),
                valueKey === 'amount' ? null : h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtFull(tip.node.calls)),
                h('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, t('share')),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, share(tip.node.ratio)),
              ),
            )
          : null,
      )
    }

    /* --------------------------------------------------------------- Bars */

    function DayBars({ days, metric, t, valueKey }) {
      const [hover, setHover] = React.useState(null)
      const wrapRef = React.useRef(null)
      if (days.length === 0) return h('div', { style: S.empty }, t('empty'))

      const W = 1000
      const H = 216
      const padL = 52
      const padR = 10
      const padT = 12
      const padB = 26
      const innerW = W - padL - padR
      const innerH = H - padT - padB
      const n = days.length
      const slot = innerW / n
      const barW = Math.max(2, Math.min(28, slot * 0.62))

      // 与卡片、流向图共用同一个口径：Token 视角就是 tokens（已含缓存读），次数视角就是 calls。
      // 老张 dashboard 也是单序列柱，这样柱高、悬停数与卡片数字三处永远一致。
      const valueOf = (d) =>
        valueKey === 'amount' ? Number(d.amount) || 0 : metric === 'calls' ? Number(d.calls) || 0 : Number(d.tokens) || 0
      const barColor = valueKey === 'amount' ? '#e8934a' : metric === 'calls' ? '#6366f1' : '#3b82f6'

      let max = 0
      for (const d of days) {
        const v = valueOf(d)
        if (v > max) max = v
      }
      if (max <= 0) max = 1

      const ticks = [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f)))].filter(
        (v) => v >= 0,
      )
      const labelEvery = Math.max(1, Math.ceil(n / 10))

      function pointerIn(event) {
        const rect = wrapRef.current?.getBoundingClientRect()
        if (rect === undefined || rect === null || event === undefined) return { x: 0, y: 0 }
        const width = rect.width || 320
        let x = event.clientX - rect.left + 12
        let y = event.clientY - rect.top + 12
        if (x + 180 > width) x = Math.max(4, width - 180)
        if (y + 110 > rect.height) y = Math.max(4, y - 118)
        return { x, y }
      }

      function onMove(event) {
        setHover((prev) => (prev === null ? prev : { ...prev, ...pointerIn(event) }))
      }

      return h(
        'div',
        { ref: wrapRef, style: { position: 'relative', width: '100%' }, onMouseMove: onMove, onMouseLeave: () => setHover(null) },
        h(
          'svg',
          {
            viewBox: `0 0 ${W} ${H}`,
            width: '100%',
            role: 'img',
            'aria-label': t('trendTitle'),
            style: { display: 'block', height: 'auto' },
          },
          ticks.map((tick, index) =>
            h(
              'g',
              { key: `g-${index}` },
              h('line', {
                x1: padL,
                x2: W - padR,
                y1: padT + innerH - (tick / max) * innerH,
                y2: padT + innerH - (tick / max) * innerH,
                stroke: 'var(--dsw-alias-border-l4)',
                strokeWidth: 1,
                strokeDasharray: '3 3',
              }),
              h(
                'text',
                {
                  x: padL - 8,
                  y: padT + innerH - (tick / max) * innerH + 3.5,
                  textAnchor: 'end',
                  fontSize: 10,
                  fill: 'var(--dsw-alias-label-caption)',
                },
                tick >= 1e9
                  ? `${(tick / 1e9).toFixed(1)}B`
                  : tick >= 1e6
                    ? `${(tick / 1e6).toFixed(1)}M`
                    : tick >= 1e3
                      ? `${Math.round(tick / 1e3)}K`
                      : String(Math.round(tick)),
              ),
            ),
          ),
          days.map((d, index) => {
            const x = padL + slot * index + (slot - barW) / 2
            const value = valueOf(d)
            const hgt = (value / max) * innerH
            return h(
              'g',
              {
                key: d.day,
                onMouseEnter: (event) => setHover({ day: d, ...pointerIn(event) }),
              },
              hover !== null && hover.day && hover.day.day === d.day
                ? h('rect', {
                    x: padL + slot * index,
                    y: padT,
                    width: slot,
                    height: innerH,
                    fill: 'var(--dsw-alias-interactive-bg-hover)',
                    opacity: 0.6,
                    rx: 3,
                  })
                : null,
              value > 0
                ? h('rect', {
                    x,
                    y: padT + innerH - hgt,
                    width: barW,
                    height: Math.max(1.5, hgt),
                    fill: barColor,
                    rx: Math.min(3, barW / 2),
                  })
                : null,
              h('rect', {
                x: padL + slot * index,
                y: padT,
                width: slot,
                height: innerH,
                fill: 'transparent',
              }),
              index % labelEvery === 0
                ? h(
                    'text',
                    {
                      x: x + barW / 2,
                      y: H - 6,
                      textAnchor: 'middle',
                      fontSize: 10,
                      fill: 'var(--dsw-alias-label-caption)',
                    },
                    shortDay(d.day),
                  )
                : null,
            )
          }),
        ),
        hover !== null && hover.day
          ? h(
              'div',
              { style: Object.assign({}, S.tooltip, { left: hover.x, top: hover.y }) },
              h('div', { style: { fontWeight: 600 } }, hover.day.day),
              valueKey === 'amount'
                ? h('div', null, `${t('amount')} ¥ ${Number(hover.day.amount || 0).toFixed(4)}`)
                : h('div', null, `${t('calls')} ${fmtFull(hover.day.calls)}`),
              h('div', null, `${t('input')} ${fmtFull(hover.day.input)}`),
              h('div', null, `${t('output')} ${fmtFull(hover.day.output)}`),
              h('div', null, `${t('cacheRead')} ${fmtFull(hover.day.cacheRead)}`),
              h('div', { style: { fontWeight: 600 } }, `${t('tokens')} ${fmtFull(hover.day.tokens)}`),
            )
          : null,
      )
    }

    function HourBars({ hours, metric, t }) {
      const [hover, setHover] = React.useState(null)
      const wrapRef = React.useRef(null)
      const W = 1000
      const H = 96
      const padT = 6
      const padB = 18
      const innerH = H - padT - padB
      const valueOf = (x) => (metric === 'calls' ? x.calls : x.tokens)
      const max = Math.max(1, ...hours.map(valueOf))
      const slot = W / 24

      function pointerIn(event) {
        const rect = wrapRef.current?.getBoundingClientRect()
        if (rect === undefined || rect === null || event === undefined) return { x: 0, y: 0 }
        const width = rect.width || 320
        let x = event.clientX - rect.left + 12
        let y = event.clientY - rect.top + 12
        if (x + 160 > width) x = Math.max(4, width - 160)
        return { x, y }
      }

      return h(
        'div',
        { ref: wrapRef, style: { position: 'relative' }, onMouseLeave: () => setHover(null) },
        h(
        'svg',
        {
          viewBox: `0 0 ${W} ${H}`,
          width: '100%',
          role: 'img',
          'aria-label': t('hourTitle'),
          style: { display: 'block', height: 'auto' },
          onMouseMove: (event) => setHover((prev) => (prev === null ? prev : { ...prev, ...pointerIn(event) })),
        },
        hours.map((entry, index) => {
          const hgt = (valueOf(entry) / max) * innerH
          return h(
            'g',
            { key: entry.hour, onMouseEnter: (event) => setHover({ hour: entry, ...pointerIn(event) }) },
            h('rect', {
              x: index * slot + slot * 0.18,
              y: padT + innerH - hgt,
              width: slot * 0.64,
              height: Math.max(entry.tokens > 0 ? 1.5 : 0, hgt),
              rx: 1.5,
              fill: INPUT_COLOR,
              opacity: entry.tokens > 0 ? 0.85 : 0.25,
            }),
            index % 3 === 0
              ? h(
                  'text',
                  {
                    x: index * slot + slot / 2,
                    y: H - 5,
                    textAnchor: 'middle',
                    fontSize: 10,
                    fill: 'var(--dsw-alias-label-tertiary)',
                  },
                  String(entry.hour).padStart(2, '0'),
                )
              : null,
          )
        }),
        ),
        hover !== null
          ? h(
              'div',
              { style: Object.assign({}, S.tooltip, { left: hover.x, top: hover.y }) },
              h('div', { style: { fontWeight: 600 } }, `${String(hover.hour.hour).padStart(2, '0')}:00`),
              h('div', null, `${t('calls')} ${fmtFull(hover.hour.calls)}`),
              h('div', null, `${t('tokens')} ${fmtFull(hover.hour.tokens)}`),
            )
          : null,
      )
    }

    /* -------------------------------------------------------------- Table */

    function ModelTable({ models, metric, dimension, t, palette = PALETTE_LIGHT }) {
      if (models.length === 0) return h('div', { style: S.empty }, t('empty'))
      const rows = [...models].sort((a, b) => (metric === 'calls' ? b.calls - a.calls : b.tokens - a.tokens))
      const total = rows.reduce((sum, m) => sum + (metric === 'calls' ? m.calls : m.tokens), 0) || 1
      return h(
        'div',
        { style: { overflowX: 'auto' } },
        h(
          'table',
          { style: S.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { style: Object.assign({}, S.th, S.thFirst) }, t('model')),
              h('th', { style: S.th }, t('calls')),
              h('th', { style: S.th }, t('failed')),
              h('th', { style: S.th }, t('input')),
              h('th', { style: S.th }, t('output')),
              h('th', { style: S.th }, t('cacheRead')),
              h('th', { style: S.th }, t('tokens')),
              h('th', { style: S.th }, t('share')),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((m, index) => {
              const value = metric === 'calls' ? m.calls : m.tokens
              const share = value / total
              const color = palette[index % palette.length]
              return h(
                'tr',
                { key: `${m.provider}/${m.model}` },
                h(
                  'td',
                  { style: Object.assign({}, S.td, S.tdFirst) },
                  h(
                    'div',
                    { style: S.modelCell },
                    h('span', { style: Object.assign({}, S.dot, { background: color }) }),
                    h('span', { style: S.modelName, title: m.model }, m.model),
                    dimension === 'provider' ? null : h('span', { style: S.providerTag }, m.provider),
                  ),
                ),
                h('td', { style: S.td }, fmtFull(m.calls)),
                h('td', { style: S.td }, fmtFull(m.input)),
                h('td', { style: S.td }, fmtFull(m.output)),
                h('td', { style: S.td }, fmtFull(m.cacheRead)),
                h('td', { style: Object.assign({}, S.td, { fontWeight: 600 }) }, fmtFull(m.tokens)),
                h(
                  'td',
                  { style: S.td },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' } },
                    h('div', { style: S.barTrack }, h('div', { style: { width: `${Math.max(2, share * 100)}%`, height: '100%', background: color } })),
                    h('span', { style: { width: 40, textAlign: 'right', color: 'var(--dsw-alias-label-tertiary)' } }, `${(share * 100).toFixed(1)}%`),
                  ),
                ),
              )
            }),
          ),
        ),
      )
    }

    function PlatformTable({ data, kind, t, palette = PALETTE_LIGHT }) {
      if (data === null) return h('div', { style: S.empty }, t('platformLoading'))
      if (data.ok !== true) {
        return h('div', { style: S.empty }, `${t('platformError')}: ${data.error || '-'}`)
      }
      const rows = Array.isArray(data.models) ? data.models : []
      if (rows.length === 0) return h('div', { style: S.empty }, t('platformEmpty'))
      const valueOfRow = (m) => Number(m.tokens ?? m.usage) || 0
      const total = rows.reduce((sum, m) => sum + valueOfRow(m), 0) || 1
      return h(
        'div',
        { style: { overflowX: 'auto' } },
        h(
          'table',
          { style: S.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { style: Object.assign({}, S.th, S.thFirst) }, t('model')),
              h('th', { style: S.th }, t('calls')),
              h('th', { style: S.th }, t('input')),
              h('th', { style: S.th }, t('output')),
              h('th', { style: S.th }, t('tokens')),
              h('th', { style: S.th }, t('share')),
              h('th', { style: S.th }, kind === 'laozhang' ? t('cost') : t('amount')),
              kind === 'laozhang' ? null : h('th', { style: S.th }, t('metered')),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((m, index) => {
              const color = palette[index % palette.length]
              const tokens = valueOfRow(m)
              return h(
                'tr',
                { key: m.model },
                h(
                  'td',
                  { style: Object.assign({}, S.td, S.tdFirst) },
                  h(
                    'div',
                    { style: S.modelCell },
                    h('span', { style: Object.assign({}, S.dot, { background: color }) }),
                    h('span', { style: S.modelName, title: m.model }, m.model),
                  ),
                ),
                h('td', { style: S.td }, fmtFull(m.calls)),
                h('td', { style: S.td }, fmtFull(m.input)),
                h('td', { style: S.td }, fmtFull(m.output)),
                h('td', { style: Object.assign({}, S.td, { fontWeight: 600 }) }, fmtFull(tokens)),
                h(
                  'td',
                  { style: S.td },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' } },
                    h('div', { style: S.barTrack }, h('div', { style: { width: `${Math.max(2, (tokens / total) * 100)}%`, height: '100%', background: color } })),
                    h('span', { style: { width: 40, textAlign: 'right', color: 'var(--dsw-alias-label-tertiary)' } }, `${((tokens / total) * 100).toFixed(1)}%`),
                  ),
                ),
                h(
                  'td',
                  { style: S.td },
                  kind === 'laozhang'
                    ? `$${((Number(m.quota) || 0) / 500000).toFixed(4)}`
                    : `¥ ${(Number(m.amount) || 0).toFixed(4)}`,
                ),
                kind === 'laozhang'
                  ? null
                  : h(
                      'td',
                      { style: Object.assign({}, S.td, { color: 'var(--dsw-alias-label-tertiary)' }) },
                      Object.entries(m.other || {})
                        .slice(0, 2)
                        .map(([unit, value]) => `${fmtNumber(value)} ${unit}`)
                        .join(' · ') || '—',
                    ),
              )
            }),
          ),
        ),
        data.coverage && data.coverage.truncated
          ? h('div', { className: 'ub-note', style: { marginTop: 6 } }, t('platformTruncated'))
          : null,
      )
    }

    function AliyunTable({ data, t, palette = PALETTE_LIGHT }) {
      if (data === null) {
        return h('div', { style: S.empty }, t('aliyunLoading'))
      }
      if (data.ok !== true) {
        return h('div', { style: S.empty }, `${t('aliyunError')}: ${data.error || '-'}`)
      }
      const totalUsage = data.total && Number.isFinite(Number(data.total.usage)) ? Number(data.total.usage) : 0
      const totalAmount = data.total && Number.isFinite(Number(data.total.amount)) ? Number(data.total.amount) : 0
      const rows = Array.isArray(data.models) ? data.models : []
      if (rows.length === 0) {
        if (Array.isArray(data.errors) && data.errors.length > 0) {
          return h('div', { style: S.empty }, `${t('aliyunError')}: ${data.errors[0].error || '-'}`)
        }
        return h('div', { style: S.empty }, t('aliyunEmpty'))
      }
      const total = rows.reduce((sum, m) => sum + m.usage, 0) || 1
      return h(
        'div',
        { style: { overflowX: 'auto' } },
        h(
          'table',
          { style: S.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { style: Object.assign({}, S.th, S.thFirst) }, t('model')),
              h('th', { style: S.th }, t('input')),
              h('th', { style: S.th }, t('output')),
              h('th', { style: S.th }, t('tokens')),
              h('th', { style: S.th }, t('share')),
              h('th', { style: S.th }, t('amount')),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((m, index) => {
              const color = palette[index % palette.length]
              return h(
                'tr',
                { key: m.model },
                h(
                  'td',
                  { style: Object.assign({}, S.td, S.tdFirst) },
                  h(
                    'div',
                    { style: S.modelCell },
                    h('span', { style: Object.assign({}, S.dot, { background: color }) }),
                    h('span', { style: S.modelName, title: m.model }, m.model),
                  ),
                ),
                h('td', { style: S.td }, fmtFull(m.input)),
                h('td', { style: S.td }, fmtFull(m.output)),
                h('td', { style: Object.assign({}, S.td, { fontWeight: 600 }) }, fmtFull(m.usage)),
                h(
                  'td',
                  { style: S.td },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' } },
                    h('div', { style: S.barTrack }, h('div', { style: { width: `${Math.max(2, (m.usage / total) * 100)}%`, height: '100%', background: color } })),
                    h('span', { style: { width: 40, textAlign: 'right', color: 'var(--dsw-alias-label-tertiary)' } }, `${((m.usage / total) * 100).toFixed(1)}%`),
                  ),
                ),
                h('td', { style: S.td }, `¥ ${(Number(m.amount) || 0).toFixed(4)}`),
              )
            }),
          ),
        ),
      )
    }

    function RecentList({ recent, t, tz }) {
      if (recent.length === 0) return h('div', { style: S.empty }, t('empty'))
      const head = h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: '84px minmax(0,1fr) 72px 72px 72px 56px',
            gap: 8,
            padding: '0 2px 6px',
            fontSize: 11,
            color: 'var(--dsw-alias-label-tertiary)',
            borderBottom: '1px solid var(--dsw-alias-border-l3)',
          },
        },
        h('span', null, t('colTime')),
        h('span', null, t('model')),
        h('span', { style: { textAlign: 'right' } }, t('input')),
        h('span', { style: { textAlign: 'right' } }, t('output')),
        h('span', { style: { textAlign: 'right' } }, t('tokens')),
        h('span', { style: { textAlign: 'right' } }, t('colDuration')),
      )
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column' } },
        head,
        recent.slice(0, 12).map((r, index) =>
          h(
            'div',
            {
              key: `${r.ts}-${index}`,
              style: {
                display: 'grid',
                gridTemplateColumns: '84px minmax(0,1fr) 72px 72px 72px 56px',
                gap: 8,
                alignItems: 'center',
                padding: '6px 2px',
                borderBottom: index === Math.min(12, recent.length) - 1 ? 'none' : '1px solid var(--dsw-alias-border-l4)',
                fontSize: 12,
              },
            },
            h('span', { style: { color: 'var(--dsw-alias-label-caption)', fontVariantNumeric: 'tabular-nums' } }, fmtClock(r.ts, tz)),
            h(
              'span',
              { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              h('span', {
                style: Object.assign({}, S.dot, {
                  background: r.ok ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)',
                }),
              }),
              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: `${r.provider} / ${r.model}` }, r.model),
              r.err ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 10 } }, r.err) : null,
            ),
            h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtNumber(r.input)),
            h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtNumber(r.output)),
            h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-secondary)' } }, `${fmtNumber(r.tokens)}`),
            h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-tertiary)' } }, r.ms ? `${(r.ms / 1000).toFixed(1)}s` : '—'),
          ),
        ),
      )
    }

    /* --------------------------------------------------------------- page */

    function daysWithGaps(data) {
      const list = Array.isArray(data.days) ? data.days : []
      const map = new Map(list.map((d) => [d.day, d]))
      const empty = (day) => ({
        day,
        calls: 0,
        ok: 0,
        err: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        tokens: 0,
        models: {},
      })
      const from = data.range && data.range.from
      const to = data.range && data.range.to
      if (!from || !to) return list
      const pad = (n) => String(n).padStart(2, '0')
      const parse = (day) => {
        const [y, m, d] = String(day).split('-').map(Number)
        return Date.UTC(y, m - 1, d)
      }
      const out = []
      let cursor = parse(from)
      const end = parse(to)
      let guard = 0
      while (cursor <= end && guard < 1200) {
        guard += 1
        const d = new Date(cursor)
        const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
        out.push(map.get(key) || empty(key))
        cursor += 86400000
      }
      return out.length > 0 ? out : list
    }

    class BoardBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { err: null }
      }

      static getDerivedStateFromError(err) {
        return { err }
      }

      render() {
        if (this.state.err !== null) {
          return h(
            'div',
            { style: { padding: 24, color: 'var(--dsw-alias-state-error-primary)', fontSize: 13 } },
            `${(typeof this.props.t === 'function' ? this.props.t('renderFailed') : '渲染出错')}: ${this.state.err && this.state.err.message ? this.state.err.message : ''}`,
          )
        }
        return this.props.children
      }
    }

    function UsageBoardPage(props) {
      const [days, setDays] = React.useState(30)
      const [metric, setMetric] = React.useState('tokens')
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [importing, setImporting] = React.useState(false)
      const [platform, setPlatform] = React.useState(null)
      const [aliyun, setAliyun] = React.useState(null)
      const [laozhang, setLaozhang] = React.useState(null)
      const [source, setSource] = React.useState('local')
      const [fromDay, setFromDay] = React.useState('')
      const [toDay, setToDay] = React.useState('')
      const [dimension, setDimension] = React.useState('model')
      const [tab, setTab] = React.useState('models')
      const themeSource = props.themeSource
      const dark = React.useSyncExternalStore(
        themeSource && typeof themeSource.subscribe === 'function' ? themeSource.subscribe : () => () => {},
        themeSource && typeof themeSource.getSnapshot === 'function' ? themeSource.getSnapshot : () => 'light',
        () => 'light',
      )
      const palette = dark === 'dark' ? PALETTE_DARK : PALETTE_LIGHT
      const [tick, setTick] = React.useState(0)
      const [note, setNote] = React.useState('')
      const [noteTone, setNoteTone] = React.useState('info')
      const lastDays = React.useRef(days)

      const dict = zh
      const t =
        typeof props.t === 'function'
          ? props.t
          : (key, params) => {
              const text = dict[key] || key
              if (params === undefined) return text
              return String(text).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
            }

      const customRange = /^\d{4}-\d{2}-\d{2}$/.test(fromDay) && /^\d{4}-\d{2}-\d{2}$/.test(toDay)
      const rangeQuery = customRange ? `from=${fromDay}&to=${toDay}` : `days=${days}`

      React.useEffect(() => {
        let alive = true
        setBusy(true)
        getJson(`/api/usage-board/summary?${rangeQuery}`)
          .then((payload) => {
            if (!alive) return
            setData(payload)
            setError('')
          })
          .catch((err) => {
            if (!alive) return
            setError(err?.message === 'timeout' ? t('errTimeout') : err?.message || String(err))
          })
          .finally(() => {
            if (alive) setBusy(false)
          })
        return () => {
          alive = false
        }
      }, [rangeQuery, tick])

      React.useEffect(() => {
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          setTick((v) => v + 1)
        }, 45000)
        return () => clearInterval(timer)
      }, [])

      React.useEffect(() => {
        let alive = true
        getJson('/api/usage-board/platform')
          .then((payload) => {
            if (alive) setPlatform(payload)
          })
          .catch(() => {})
        return () => {
          alive = false
        }
      }, [tick])

      React.useEffect(() => {
        let alive = true
        getJson(`/api/usage-board/laozhang?${customRange ? rangeQuery : `days=${days > 0 ? days : 30}`}`, 60000)
          .then((payload) => {
            if (alive) setLaozhang(payload)
          })
          .catch((err) => {
            if (alive) setLaozhang({ ok: false, error: err?.message === 'timeout' ? t('errTimeout') : err?.message || String(err) })
          })
        return () => {
          alive = false
        }
      }, [days, tick])

      React.useEffect(() => {
        let alive = true
        if (lastDays.current !== days) {
          lastDays.current = days
          setAliyun(null)
        }
        getJson(`/api/usage-board/aliyun?${customRange ? rangeQuery : `days=${days > 0 ? days : 30}`}`, 60000)
          .then((payload) => {
            if (alive) setAliyun(payload)
          })
          .catch((err) => {
            if (alive) setAliyun({ ok: false, error: err?.message === 'timeout' ? t('errTimeout') : err?.message || String(err) })
          })
        return () => {
          alive = false
        }
      }, [rangeQuery, days, tick])

      async function runImport() {
        setImporting(true)
        setNote('')
        try {
          const res = await fetch('/api/usage-board/import', { method: 'POST' })
          const body = await res.json()
          if (!res.ok || body.ok !== true) throw new Error(body.error || `HTTP ${res.status}`)
          const summary = body.summary || {}
          setNote(
            t('importDone', {
              imported: summary.imported ?? 0,
              skipped: summary.skipped ?? 0,
              failed: summary.failed ?? 0,
            }),
          )
          setNoteTone('info')
          setTick((v) => v + 1)
        } catch (err) {
          setNote(`${t('importFailed')}: ${err?.message || err}`)
          setNoteTone('error')
        } finally {
          setImporting(false)
        }
      }

      const rangeOptions = [
        { value: 7, label: t('range7') },
        { value: 30, label: t('range30') },
        { value: 90, label: t('range90') },
        { value: 0, label: t('rangeAll') },
      ]
      const metricOptions = [
        { value: 'tokens', label: t('metricTokens') },
        { value: 'calls', label: t('metricCalls') },
      ]

      const emptyText = error ? t('loadFailed') : data === null ? t('loading') : t('empty')
      const tKids = (key, params) => (key === 'empty' ? emptyText : t(key, params))
      const collect = data?.collect || {}
      const platformReady = laozhang !== null && laozhang.ok === true
      const aliyunReady = aliyun !== null && aliyun.ok === true
      const usePlatform = source === 'platform' && platformReady
      const useAliyun = source === 'aliyun' && aliyunReady
      const localModels = data?.models || []
      const localHours = data?.hours || Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, tokens: 0 }))
      const localRange = data?.rangeTotal || { calls: 0, tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      const localToday = data?.today || { calls: 0, tokens: 0, input: 0, output: 0, cacheRead: 0 }

      // 平台视角：老张平台日志（含本机以外的所有客户端）
      const platformModels = platformReady
        ? (laozhang.models || []).map((m) => ({
            provider: 'laozhang',
            model: m.model,
            calls: m.calls,
            input: m.input,
            output: m.output,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            tokens: m.tokens,
          }))
        : []
      // 阿里云视角：账单口径，没有调用次数，只有计费 token 与金额
      const aliyunModels = aliyunReady
        ? (aliyun.models || []).map((m) => ({
            provider: 'aliyun',
            model: m.model,
            calls: 0,
            input: m.input,
            output: m.output,
            cacheRead: 0,
            cacheWrite: 0,
            reasoning: 0,
            tokens: m.usage,
            amount: m.amount,
          }))
        : []
      const aliyunDays = aliyunReady
        ? (aliyun.days || []).map((d) => ({
            day: d.day,
            calls: 0,
            input: d.input,
            output: d.output,
            cacheRead: 0,
            cacheWrite: 0,
            tokens: d.usage,
            amount: d.amount,
          }))
        : []

      const viewModels = useAliyun ? aliyunModels : usePlatform ? platformModels : localModels
      const viewHours = useAliyun
        ? Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, tokens: 0 }))
        : usePlatform
          ? laozhang.hours || localHours
          : localHours
      const viewTotal = useAliyun
        ? {
            calls: 0,
            tokens: aliyun.total ? aliyun.total.usage : 0,
            input: aliyun.total ? aliyun.total.input : 0,
            output: aliyun.total ? aliyun.total.output : 0,
            cacheRead: 0,
            cacheWrite: 0,
          }
        : usePlatform
          ? {
              calls: laozhang.total.calls,
              tokens: laozhang.total.tokens,
              input: laozhang.total.input,
              output: laozhang.total.output,
              cacheRead: 0,
              cacheWrite: 0,
            }
          : localRange
      const todayKey = (data && data.today && data.today.day) || dayOf(new Date())
      const platformToday = usePlatform ? (laozhang.days || []).find((d) => d.day === todayKey) : null
      const aliyunToday = useAliyun ? (aliyun.days || []).find((d) => d.day === todayKey) : null
      const today = useAliyun
        ? aliyunToday
          ? { day: todayKey, calls: 0, tokens: aliyunToday.usage, input: aliyunToday.input, output: aliyunToday.output, cacheRead: 0 }
          : { calls: 0, tokens: 0, input: 0, output: 0, cacheRead: 0 }
        : usePlatform
          ? platformToday || { calls: 0, tokens: 0, input: 0, output: 0, cacheRead: 0 }
          : localToday
      const viewRecent = useAliyun
        ? []
        : usePlatform
          ? (laozhang.recent || []).map((r) => ({
              ts: r.ts,
              provider: 'laozhang',
              model: r.model,
              input: r.input,
              output: r.output,
              tokens: r.tokens,
              ms: 0,
              ok: 1,
              err: '',
            }))
          : data && Array.isArray(data.recent)
            ? data.recent
            : []
      const viewData = useAliyun
        ? { days: aliyunDays, range: aliyun.range || { from: null, to: null } }
        : usePlatform
          ? { days: laozhang.days || [], range: laozhang.range || { from: null, to: null } }
          : data
      const dayList = viewData === null ? [] : daysWithGaps(viewData)
      const rangeTotal = viewTotal
      const models = dimension === 'provider' && !usePlatform && !useAliyun ? aggregateProviders(viewModels) : viewModels
      const hours = viewHours
      const cacheRate =
        usePlatform || useAliyun || rangeTotal.input + rangeTotal.cacheRead <= 0
          ? null
          : (rangeTotal.cacheRead / (rangeTotal.input + rangeTotal.cacheRead)) * 100
      const emptyTextFor = (key, params) => tKids(key, params)

      const page = h(
        'div',
        { style: S.page },
        h(
          'div',
          { style: S.bar },
          h(
            'div',
            { style: S.barTitle },
            h('div', { style: S.title }, t('panelTitle')),
            h(
              'div',
              { style: S.subtitle },
              `${t('subtitle')}${collect.records ? ` · ${t('records')} ${fmtFull(collect.records)}` : ''}${busy ? ` · ${t('loading')}` : ''}`,
            ),
          ),
          h(
            'button',
            { className: 'ub-btn', type: 'button', onClick: () => setTick((v) => v + 1), disabled: busy },
            busy ? t('loading') : t('refresh'),
          ),
        ),
        h(
          'div',
          { style: S.body },
          h(
            'div',
            { style: S.inner },
            source === 'platform' && !platformReady && laozhang !== null
              ? h('div', { className: 'ub-note', 'data-tone': 'error' }, `${t('platformError')}: ${laozhang.error || '-'}`)
              : source === 'aliyun' && !aliyunReady && aliyun !== null
                ? h('div', { className: 'ub-note', 'data-tone': 'error' }, `${t('platformError')}: ${aliyun.error || '-'}`)
                : null,
            error
              ? h(
                  'div',
                  {
                    style: {
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: '1px solid var(--dsw-alias-state-error-primary)',
                      color: 'var(--dsw-alias-state-error-primary)',
                      fontSize: 12,
                    },
                  },
                  `${t('loadFailed')}: ${error}`,
                )
              : null,
            h(
              'div',
              { style: S.toolbar },
              h(Segmented, {
                value: source,
                options: [
                  { value: 'local', label: t('sourceLocal') },
                  { value: 'platform', label: t('sourcePlatform') },
                  { value: 'aliyun', label: t('sourceAliyun') },
                ],
                onChange: (v) => setSource(v),
              }),
              h(Segmented, { value: days, options: rangeOptions, onChange: (v) => setDays(v) }),
              h(Segmented, { value: metric, options: metricOptions, onChange: (v) => setMetric(v) }),
              usePlatform || useAliyun
                ? null
                : h(Segmented, {
                    value: dimension,
                    options: [
                      { value: 'model', label: t('dimModel') },
                      { value: 'provider', label: t('dimProvider') },
                    ],
                    onChange: (v) => setDimension(v),
                  }),
              h('div', { style: { flex: 1 } }),
              h(
                'button',
                { className: 'ub-btn', type: 'button', onClick: runImport, disabled: importing },
                importing ? t('importing') : t('importHistory'),
              ),
              note
                ? h('span', { className: 'ub-note', 'data-tone': noteTone === 'error' ? 'error' : undefined }, note)
                : null,
            ),
            h(
              'div',
              { style: S.cards },
              ...(useAliyun
                ? [
                    h(Card, {
                      key: 'a1',
                      label: t('todayTokens'),
                      value: fmtNumber(today.tokens),
                      sub: t('aliyunBillingOnly'),
                    }),
                    h(Card, {
                      key: 'a2',
                      label: t('aliyunAmount'),
                      value: `¥ ${Number((aliyun.total && aliyun.total.amount) || 0).toFixed(2)}`,
                      sub: aliyun.range ? `${aliyun.range.from} ~ ${aliyun.range.to}` : '',
                    }),
                    h(Card, {
                      key: 'a3',
                      label: t('rangeTokens'),
                      value: fmtNumber(rangeTotal.tokens),
                      sub: `${t('input')} ${fmtNumber(rangeTotal.input)} · ${t('output')} ${fmtNumber(rangeTotal.output)}`,
                    }),
                    h(Card, {
                      key: 'a4',
                      label: t('models'),
                      value: String(models.length),
                      sub: `${t('coverage')} ${aliyun.coverage ? `${aliyun.coverage.covered}/${aliyun.coverage.requested}` : '—'}`,
                    }),
                    h(Card, {
                      key: 'a5',
                      label: t('aliyunBalance'),
                      value: aliyun.balance ? `¥ ${Number(aliyun.balance.available).toFixed(2)}` : '—',
                      sub: aliyun.balance ? aliyun.balance.currency : '',
                    }),
                  ]
                : [
                    h(Card, {
                      key: 'c1',
                      label: t('todayCalls'),
                      value: data === null ? '—' : fmtNumber(today.calls),
                      sub: `${t('todayTokens')} ${data === null ? '—' : fmtNumber(today.tokens)}`,
                    }),
                    h(Card, {
                      key: 'c2',
                      label: t('rangeCalls'),
                      value: data === null ? '—' : fmtNumber(rangeTotal.calls),
                      sub: `${t('range')} ${days > 0 ? `${days}${t('daysUnit')}` : t('allTime')}`,
                    }),
                    h(Card, {
                      key: 'c3',
                      label: t('rangeTokens'),
                      value: data === null ? '—' : fmtNumber(rangeTotal.tokens),
                      sub: `${t('input')} ${data === null ? '—' : fmtNumber(rangeTotal.input)} · ${t('output')} ${data === null ? '—' : fmtNumber(rangeTotal.output)} · ${t('cacheRead')} ${data === null ? '—' : fmtNumber(rangeTotal.cacheRead)}`,
                    }),
                    h(Card, {
                      key: 'c4',
                      label: t('cacheHit'),
                      value: data === null || cacheRate === null ? '—' : `${cacheRate.toFixed(1)}%`,
                      sub: `${t('cacheRead')} ${data === null ? '—' : fmtNumber(rangeTotal.cacheRead)}`,
                    }),
                    h(Card, {
                      key: 'c5',
                      label: t('models'),
                      value: data === null ? '—' : String(models.length),
                      sub: `${t('records')} ${data === null ? '—' : fmtFull(collect.records || 0)}`,
                    }),
                  ]),
            ),
            h(
              Section,
              {
                title: t('flowTitle'),
                hint: `${metric === 'calls' ? t('flowHintCalls') : t('flowHintTokens')} · ${usePlatform ? t('sourcePlatformShort') : t('sourceLocalShort')}`,
              },
              h(Sankey, { models, metric, t: tKids, palette }),
            ),
            h(
              Section,
              {
                title: metric === 'calls' ? t('trendTitleCalls') : t('trendTitle'),
                hint: metric === 'calls' ? t('trendHintCalls') : t('trendHint'),
                right: h(Legend, {
                  items: [
                    metric === 'calls'
                      ? { label: t('calls'), color: '#6366f1' }
                      : { label: t('metricTokens'), color: '#3b82f6' },
                  ],
                }),
              },
            ),
            h(
              Section,
              {
                title: t('detailTitle'),
                hint: t('detailHint'),
                right: h(Segmented, {
                  value: tab,
                  options: [
                    { value: 'models', label: t('tabModels') },
                    { value: 'hours', label: t('tabHours') },
                    { value: 'platform', label: t('tabPlatform') },
                    { value: 'recent', label: t('tabRecent') },
                  ],
                  onChange: (v) => setTab(v),
                }),
              },
              tab === 'models'
                ? h(ModelTable, { models, metric, dimension, t: tKids, palette })
                : tab === 'hours'
                  ? h(HourBars, { hours, metric, t: tKids })
                  : tab === 'platform'
                    ? h(
                        'div',
                        { style: { display: 'flex', flexDirection: 'column', gap: 20 } },
                        usePlatform
                          ? null
                          : h(
                              'div',
                              null,
                              h(
                                'div',
                                { style: S.subHead },
                                h('span', { style: S.subTitle }, t('laozhangTitle')),
                                laozhang && laozhang.ok
                                  ? h(
                                      'span',
                                      { style: S.subStats },
                                      `${t('calls')} ${fmtFull(laozhang.total.calls)} · ${t('tokens')} ${fmtNumber(laozhang.total.tokens)} · ${t('amount')} $${(laozhang.total.quota / 500000).toFixed(2)}`,
                                    )
                                  : null,
                              ),
                              h(PlatformTable, { data: laozhang, kind: 'laozhang', t: tKids, palette }),
                            ),
                        h(
                          'div',
                          null,
                          h(
                            'div',
                            { style: S.subHead },
                            h('span', { style: S.subTitle }, t('aliyunTitle')),
                            aliyun && aliyun.ok
                              ? h(
                                  'span',
                                  { style: S.subStats },
                                  [
                                    aliyun.balance && Number.isFinite(Number(aliyun.balance.available))
                                      ? `${t('aliyunBalance')} ¥ ${Number(aliyun.balance.available).toFixed(2)}`
                                      : null,
                                    `${t('aliyunTokens')} ${fmtNumber(aliyun.total && aliyun.total.usage)}`,
                                    `${t('aliyunAmount')} ¥ ${Number((aliyun.total && aliyun.total.amount) || 0).toFixed(2)}`,
                                    aliyun.partial && aliyun.coverage ? `${t('coverage')} ${aliyun.coverage.covered}/${aliyun.coverage.requested}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · '),
                                )
                              : null,
                          ),
                          h(AliyunTable, { data: aliyun, t: tKids, palette }),
                        ),
                      )
                    : h(RecentList, { recent: viewRecent, t: tKids, tz: collect.tz }),
            ),
            h(
              'div',
              { style: S.foot },
              h('span', { style: S.chip }, collect.hook ? t('collectOn') : t('collectWaiting')),
              h('span', null, `${t('dataDir')} ${collect.dataDir || '-'}`),
              collect.lastError ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary)' } }, collect.lastError) : null,
              platform === null
                ? null
                : platform.ok
                  ? h(
                      'span',
                      null,
                      `${t('platformTotal')}: $${Number(platform.approxUsd || 0).toFixed(2)}（${t('platformRaw')} ${fmtFull(platform.totalUsage)}）`,
                    )
                  : h('span', null, `${t('platformTotal')}: ${platform.error || '-'}`),
            ),
          ),
        ),
      )

      return h(BoardBoundary, { t }, page)
    }

    /* ------------------------------------------------------- 本地面板（DSH 模型） */

    function LocalModelTable({ models, metric, t, showIdle, onToggleIdle }) {
      const all = [...models].sort((a, b) => {
        if (b.tokens !== a.tokens) return b.tokens - a.tokens
        if (b.calls !== a.calls) return b.calls - a.calls
        return String(a.name).localeCompare(String(b.name))
      })
      const idleCount = all.filter((m) => m.calls === 0).length
      const rows = showIdle ? all : all.filter((m) => m.calls > 0)
      if (all.length === 0) return h('div', { style: S.empty }, t('noModels'))
      const total = rows.reduce((sum, m) => sum + (metric === 'calls' ? m.calls : m.tokens), 0) || 1
      return h(
        'div',
        { style: { overflowX: 'auto' } },
        h(
          'table',
          { style: S.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { style: Object.assign({}, S.th, S.thFirst) }, t('model')),
              h('th', { style: S.th }, t('status')),
              h('th', { style: S.th }, t('calls')),
              h('th', { style: S.th }, t('input')),
              h('th', { style: S.th }, t('output')),
              h('th', { style: S.th }, t('cacheRead')),
              h('th', { style: S.th }, t('tokens')),
              h('th', { style: S.th }, t('share')),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((m) => {
              const used = m.calls > 0
              const value = metric === 'calls' ? m.calls : m.tokens
              return h(
                'tr',
                { key: m.key },
                h(
                  'td',
                  { style: Object.assign({}, S.td, S.tdFirst) },
                  h(
                    'div',
                    { style: S.modelCell },
                    h('span', {
                      style: Object.assign({}, S.dot, {
                        background: used ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-border-l3)',
                      }),
                    }),
                    h('span', { style: S.modelName, title: `${m.provider} / ${m.model}` }, m.name || m.model),
                    h('span', { style: S.providerTag }, m.providerName || m.provider),
                  ),
                ),
                h(
                  'td',
                  { style: Object.assign({}, S.td, { color: 'var(--dsw-alias-label-tertiary)' }) },
                  m.registered === false ? t('statusRemoved') : used ? t('statusUsed') : t('statusIdle'),
                ),
                h('td', { style: S.td }, fmtFull(m.calls)),
                h('td', { style: S.td }, fmtFull(m.input)),
                h('td', { style: S.td }, fmtFull(m.output)),
                h('td', { style: S.td }, fmtFull(m.cacheRead)),
                h('td', { style: Object.assign({}, S.td, { fontWeight: 600 }) }, fmtFull(m.tokens)),
                h(
                  'td',
                  { style: S.td },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' } },
                    h('div', { style: S.barTrack }, h('div', {
                      style: {
                        width: `${Math.max(2, (value / total) * 100)}%`,
                        height: '100%',
                        background: used ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
                      },
                    })),
                    h('span', { style: { width: 40, textAlign: 'right', color: 'var(--dsw-alias-label-tertiary)' } }, `${((value / total) * 100).toFixed(1)}%`),
                  ),
                ),
              )
            }),
          ),
        ),
        idleCount > 0
          ? h(
              'button',
              {
                className: 'ub-btn',
                type: 'button',
                style: { marginTop: 10, alignSelf: 'flex-start' },
                onClick: onToggleIdle,
                'aria-expanded': showIdle === true,
              },
              showIdle ? t('collapseIdle') : t('expandIdle', { count: idleCount }),
            )
          : null,
      )
    }

    function LocalBoard(props) {
      const [days, setDays] = React.useState(0)
      const [fromDay, setFromDay] = React.useState('')
      const [toDay, setToDay] = React.useState('')
      const [metric, setMetric] = React.useState('tokens')
      const [tab, setTab] = React.useState('models')
      const [showIdle, setShowIdle] = React.useState(false)
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const themeSource = props.themeSource
      const dark = React.useSyncExternalStore(
        themeSource && typeof themeSource.subscribe === 'function' ? themeSource.subscribe : () => () => {},
        themeSource && typeof themeSource.getSnapshot === 'function' ? themeSource.getSnapshot : () => 'light',
        () => 'light',
      )
      const palette = dark === 'dark' ? PALETTE_DARK : PALETTE_LIGHT
      const dict = zh
      const t =
        typeof props.t === 'function'
          ? props.t
          : (key, params) => {
              const text = dict[key] || key
              if (params === undefined) return text
              return String(text).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
            }

      const customRange = /^\d{4}-\d{2}-\d{2}$/.test(fromDay) && /^\d{4}-\d{2}-\d{2}$/.test(toDay)
      const query = customRange ? `from=${fromDay}&to=${toDay}` : `days=${days}`

      React.useEffect(() => {
        let alive = true
        setBusy(true)
        getJson(`/api/usage-board/local?${query}`)
          .then((payload) => {
            if (!alive) return
            setData(payload)
            setError('')
          })
          .catch((err) => {
            if (alive) setError(err?.message === 'timeout' ? t('errTimeout') : err?.message || String(err))
          })
          .finally(() => {
            if (alive) setBusy(false)
          })
        return () => {
          alive = false
        }
      }, [query, tick])

      React.useEffect(() => {
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          setTick((v) => v + 1)
        }, 45000)
        return () => clearInterval(timer)
      }, [])

      const sinceText = data && data.sinceAt ? fmtClock(data.sinceAt, data.tz) : '—'
      const rows = (data && data.models) || []
      const total = (data && data.rangeTotal) || { calls: 0, tokens: 0, input: 0, output: 0, cacheRead: 0 }
      const hours = (data && data.hours) || Array.from({ length: 24 }, (_, hour) => ({ hour, calls: 0, tokens: 0 }))
      const daysList = data ? daysWithGaps({ days: data.days || [], range: data.range || { from: null, to: null } }) : []
      const registry = (data && data.registry) || { status: 'unknown', registeredCount: 0 }

      return h(
        'div',
        { style: S.page },
        h(
          'div',
          { style: S.bar },
          h(
            'div',
            { style: S.barTitle },
            h('div', { style: S.title }, t('localTitle')),
            h('div', { style: S.subtitle }, `${t('localSubtitle')} ${sinceText}`),
          ),
          h('button', { className: 'ub-btn', type: 'button', onClick: () => setTick((v) => v + 1), disabled: busy }, busy ? t('loading') : t('refresh')),
        ),
        h(
          'div',
          { style: S.body },
          h(
            'div',
            { style: S.inner },
            error ? h('div', { className: 'ub-note', 'data-tone': 'error' }, `${t('loadFailed')}: ${error}`) : null,
            h(
              'div',
              { style: S.cards },
              h(Card, { label: t('registeredModels'), value: data === null ? '—' : String(registry.registeredCount || 0), sub: t('registryHint') }),
              h(Card, {
                label: t('usedModels'),
                value: String(data ? data.usedModels : '—'),
                sub: data
                  ? `${t('totalModels')} ${data.totalModels} · ${data.totalModels - data.usedModels} ${t('idleSuffix')}`
                  : `${t('totalModels')} —`,
              }),
              h(Card, {
                label: days === 0 && !customRange ? t('sinceTokens') : t('rangeTokens'),
                value: data ? fmtNumber(total.tokens) : '—',
                sub: `${t('input')} ${data ? fmtNumber(total.input) : '—'} · ${t('output')} ${data ? fmtNumber(total.output) : '—'}`,
              }),
              h(Card, {
                label: days === 0 && !customRange ? t('sinceCalls') : t('rangeCalls'),
                value: data ? fmtNumber(total.calls) : '—',
                sub: `${t('cacheRead')} ${data ? fmtNumber(total.cacheRead) : '—'}`,
              }),
            ),
            h(
              'div',
              { style: S.toolbar },
              h(Segmented, {
                value: customRange ? 'custom' : days,
                options: [
                  { value: 0, label: t('sinceInstall') },
                  { value: 7, label: t('range7') },
                  { value: 30, label: t('range30') },
                  { value: 90, label: t('range90') },
                ],
                onChange: (v) => {
                  setFromDay('')
                  setToDay('')
                  setDays(v)
                },
              }),
              h('input', { className: 'ub-input', type: 'date', value: fromDay, 'aria-label': t('dateFrom'), onChange: (e) => setFromDay(e.target.value) }),
              h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 } }, '~'),
              h('input', { className: 'ub-input', type: 'date', value: toDay, 'aria-label': t('dateTo'), onChange: (e) => setToDay(e.target.value) }),
              h(Segmented, {
                value: metric,
                options: [
                  { value: 'tokens', label: t('metricTokens') },
                  { value: 'calls', label: t('metricCalls') },
                ],
                onChange: (v) => setMetric(v),
              }),
            ),
            h(
              Section,
              { title: t('flowTitle'), hint: `${t('flowHintTokens')} · ${t('localSourceShort')}` },
              h(Sankey, { models: rows.filter((m) => m.calls > 0 || m.tokens > 0), metric, t, palette }),
            ),
            h(
              Section,
              {
                title: metric === 'calls' ? t('trendTitleCalls') : t('trendTitle'),
                hint: t('trendHint'),
                right: h(Legend, {
                  items: [{ label: metric === 'calls' ? t('calls') : t('metricTokens'), color: metric === 'calls' ? '#6366f1' : '#3b82f6' }],
                }),
              },
              h(DayBars, { days: daysList, metric, t, valueKey: undefined }),
            ),
            h(
              Section,
              {
                title: t('localModelsTitle'),
                hint: t('localModelsHint'),
                right: h(Segmented, {
                  value: tab,
                  options: [
                    { value: 'models', label: t('tabModels') },
                    { value: 'hours', label: t('tabHours') },
                    { value: 'recent', label: t('tabRecent') },
                  ],
                  onChange: (v) => setTab(v),
                }),
              },
              tab === 'models'
                ? h(LocalModelTable, { models: rows, metric, t, showIdle, onToggleIdle: () => setShowIdle((v) => !v) })
                : tab === 'hours'
                  ? h(HourBars, { hours, metric, t })
                  : h(RecentList, { recent: (data && data.recent) || [], t, tz: data && data.tz }),
            ),
          ),
        ),
      )
    }

    /* ----------------------------------------------------- 平台面板（官网 API） */

    function DayTable({ days, showAmount, t }) {
      if (!Array.isArray(days) || days.length === 0) return h('div', { style: S.empty }, t('empty'))
      const rows = [...days].sort((a, b) => (a.day < b.day ? 1 : -1))
      return h(
        'div',
        { style: { overflowX: 'auto' } },
        h(
          'table',
          { style: S.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { style: Object.assign({}, S.th, S.thFirst) }, t('colTime')),
              h('th', { style: S.th }, t('tokens')),
              showAmount ? h('th', { style: S.th }, t('amount')) : null,
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((d) => h(
              'tr',
              { key: d.day },
              h('td', { style: Object.assign({}, S.td, S.tdFirst) }, d.day),
              h('td', { style: S.td }, d.tokens === null || d.tokens === undefined ? '—' : fmtFull(d.tokens)),
              showAmount ? h('td', { style: S.td }, d.amount === null || d.amount === undefined ? '—' : `¥ ${Number(d.amount).toFixed(4)}`) : null,
            )),
          ),
        ),
      )
    }

    function PlatformBoard(props) {
      const [provider, setProvider] = React.useState('laozhang')
      const [days, setDays] = React.useState(30)
      const [fromDay, setFromDay] = React.useState('')
      const [toDay, setToDay] = React.useState('')
      const [rawData, setData] = React.useState(null)
      const [loadedKey, setLoadedKey] = React.useState('')
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const themeSource = props.themeSource
      const dark = React.useSyncExternalStore(
        themeSource && typeof themeSource.subscribe === 'function' ? themeSource.subscribe : () => () => {},
        themeSource && typeof themeSource.getSnapshot === 'function' ? themeSource.getSnapshot : () => 'light',
        () => 'light',
      )
      const palette = dark === 'dark' ? PALETTE_DARK : PALETTE_LIGHT
      const dict = zh
      const t =
        typeof props.t === 'function'
          ? props.t
          : (key, params) => {
              const text = dict[key] || key
              if (params === undefined) return text
              return String(text).replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
            }

      const customRange =
        /^\d{4}-\d{2}-\d{2}$/.test(fromDay) && /^\d{4}-\d{2}-\d{2}$/.test(toDay) && fromDay <= toDay
      const rangeQuery = customRange ? `from=${fromDay}&to=${toDay}` : `days=${days}`
      const maxSpanDays = provider === 'aliyun' ? 62 : 90
      const spanOf = (from, to) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return 0
        return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
      }
      const spanDaysUI = customRange ? spanOf(fromDay, toDay) : 0
      const rangeProblem = customRange && spanDaysUI > maxSpanDays
        ? `${t('maxSpan')} ${maxSpanDays} ${t('daysUnit').trim()}，当前 ${spanDaysUI}`
        : ''
      const queryKey = `${provider}:${rangeQuery}`
      React.useEffect(() => {
        let alive = true
        setBusy(true)
        if (rangeProblem !== '') {
          setBusy(false)
          setError(rangeProblem)
          return () => { alive = false }
        }
        setError('')
        getJson(`/api/usage-board/billing?provider=${provider}&${rangeQuery}`, 60000)
          .then((payload) => {
            if (!alive) return
            setData(payload)
            setLoadedKey(queryKey)
            if (payload && payload.ok !== true) setError(payload.error || t('platformError'))
          })
          .catch((err) => {
            if (alive) setError(err?.message === 'timeout' ? t('errTimeout') : err?.message || String(err))
          })
          .finally(() => {
            if (alive) setBusy(false)
          })
        return () => {
          alive = false
        }
      }, [provider, rangeQuery, rangeProblem, tick])

      // 只有响应与当前筛选一致时才拿来渲染，避免切换平台时把上一次的数据按新口径解释
      const data = loadedKey === queryKey ? rawData : null
      const caps = (data && data.capabilities) || { calls: false, hours: false, amount: true }
      const isDeepseek = provider === 'deepseek'
      const deepseekAuth = (data && data.auth) || 'none'
      const deepseekUsage = caps.usage === true
      const models = (data && data.models) || []
      const total = (data && data.total) || {}
      const isAliyun = provider === 'aliyun'
      const sankeyRows = isDeepseek
        ? []
        : (models || []).map((m) => ({
            provider: isAliyun ? 'aliyun' : 'laozhang',
            model: m.model,
            name: m.model,
            // 阿里云没有调用次数；它的 usage 混着 token/张/秒，不能当 token 用
            calls: isAliyun ? 0 : Number(m.calls) || 0,
            tokens: isAliyun ? (Number(m.input) || 0) + (Number(m.output) || 0) : Number(m.tokens) || 0,
            amount: isAliyun ? Number(m.amount) || 0 : (Number(m.quota) || 0) / 500000,
          }))
      const sankeyValue = isAliyun ? 'amount' : 'tokens'
      // Sankey 内部会丢掉 value<=0 的行，外层必须按同一口径判断有没有可画的流
      const sankeyHasValue = sankeyRows.some((row) => (sankeyValue === 'amount' ? row.amount : row.tokens) > 0)

      const daysList = isAliyun
        ? ((data && data.days) || []).map((d) => ({ day: d.day, calls: 0, input: d.input, output: d.output, tokens: d.usage, amount: d.amount, cacheRead: 0, cacheWrite: 0 }))
        : daysWithGaps({ days: (data && data.days) || [], range: (data && data.range) || { from: null, to: null } })

      return h(
        'div',
        { style: S.page },
        h(
          'div',
          { style: S.bar },
          h(
            'div',
            { style: S.barTitle },
            h('div', { style: S.title }, t('platformTitle')),
            h('div', { style: S.subtitle }, t('platformSubtitle')),
          ),
          h('button', { className: 'ub-btn', type: 'button', onClick: () => setTick((v) => v + 1), disabled: busy }, busy ? t('loading') : t('refresh')),
        ),
        h(
          'div',
          { style: S.body },
          h(
            'div',
            { style: S.inner },
            h(
              'div',
              { style: S.toolbar },
              h(Segmented, {
                value: provider,
                options: [
                  { value: 'laozhang', label: t('sourcePlatform') },
                  { value: 'aliyun', label: t('sourceAliyun') },
                  { value: 'deepseek', label: t('sourceDeepseek') },
                ],
                onChange: (v) => {
                  setProvider(v)
                  if (v === 'aliyun' && days > 62) setDays(30)
                },
              }),
              h(Segmented, {
                value: customRange ? 'custom' : days,
                options: provider === 'aliyun'
                  ? [
                      { value: 7, label: t('range7') },
                      { value: 30, label: t('range30') },
                    ]
                  : [
                      { value: 7, label: t('range7') },
                      { value: 30, label: t('range30') },
                      { value: 90, label: t('range90') },
                    ],
                onChange: (v) => {
                  setFromDay('')
                  setToDay('')
                  setDays(v)
                },
              }),
              h('input', {
                className: 'ub-input',
                type: 'date',
                value: fromDay,
                'aria-label': t('dateFrom'),
                onChange: (event) => setFromDay(event.target.value),
              }),
              h('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 } }, '~'),
              h('input', {
                className: 'ub-input',
                type: 'date',
                value: toDay,
                'aria-label': t('dateTo'),
                onChange: (event) => setToDay(event.target.value),
              }),
              h(
                'span',
                {
                  style: {
                    fontSize: 11,
                    color: rangeProblem ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-tertiary)',
                  },
                },
                `${t('maxSpan')} ${maxSpanDays} ${t('daysUnit').trim()}`,
              ),
            ),
            error ? h('div', { className: 'ub-note', 'data-tone': 'error' }, `${t('platformError')}: ${error}`) : null,
            isDeepseek
              ? h(
                  'div',
                  { className: 'ub-note' },
                  deepseekAuth === 'platform'
                    ? deepseekUsage
                      ? t('deepseekPlatformOk')
                      : t('deepseekSchemaUnrecognized')
                    : deepseekAuth === 'apiKey'
                      ? t('deepseekBalanceOnlyHint')
                      : t('deepseekNoCredentialHint'),
                )
              : null,
            h(
              'div',
              { style: S.cards },
              ...(isDeepseek
                ? [
                    h(Card, {
                      key: 'd1',
                      label: t('deepseekBalance'),
                      value: data && data.balance ? `¥ ${Number(data.balance.total).toFixed(2)}` : '—',
                      sub: data && data.balance ? `${t('deepseekToppedUp')} ¥ ${Number(data.balance.toppedUp).toFixed(2)}` : t('deepseekNoCredential'),
                    }),
                    h(Card, {
                      key: 'd2',
                      label: t('tokens'),
                      value: deepseekUsage ? fmtNumber(total.tokens) : '—',
                      sub: deepseekUsage ? t('deepseekPlatformOk') : t('deepseekBalanceOnly'),
                    }),
                    h(Card, { key: 'd3', label: t('calls'), value: '—', sub: t('noCallsHint') }),
                    h(Card, {
                      key: 'd4',
                      label: t('amount'),
                      value: caps.amount ? `¥ ${Number(total.amount || 0).toFixed(2)}` : '—',
                      sub: deepseekAuth === 'platform' ? t('deepseekLoggedIn') : t('deepseekNeedLogin'),
                    }),
                  ]
                : [
                    h(Card, { key: 'p1', label: t('models'), value: data === null ? '—' : String(models.length), sub: isAliyun ? t('aliyunBillingOnly') : t('platformLogsHint') }),
                    h(Card, {
                      key: 'p2',
                      label: t('tokens'),
                      value: data === null ? '—' : fmtNumber(isAliyun ? total.usage : total.tokens),
                      sub: `${t('input')} ${fmtNumber(total.input)} · ${t('output')} ${fmtNumber(total.output)}`,
                    }),
                    h(Card, { key: 'p3', label: t('calls'), value: data === null ? '—' : caps.calls ? fmtFull(total.calls || 0) : '—', sub: caps.calls ? '' : t('noCallsHint') }),
                    h(Card, {
                      key: 'p4',
                      label: t('amount'),
                      value: data === null ? '—' : isAliyun ? `¥ ${Number(total.amount || 0).toFixed(2)}` : `$${(Number(total.quota || 0) / 500000).toFixed(2)}`,
                      sub: isAliyun
                        ? data && data.balance
                          ? `${t('aliyunBalance')} ¥ ${Number(data.balance.available).toFixed(2)}`
                          : ''
                        : data && data.balance
                          ? `${t('laozhangBalance')} $${Number(data.balance.usd).toFixed(2)}`
                          : '',
                    }),
                  ]),
            ),
            !isDeepseek && sankeyHasValue
              ? h(
                  Section,
                  {
                    title: t('flowTitle'),
                    hint: isAliyun
                      ? `${t('aliyunAmountLegend')} · ${t('platformSourceHint')}${data && Number(data.otherAmount) > 0 ? ` · ${t('unclassifiedAmount')}` : ''}`
                      : `${t('metricTokens')} · ${t('platformSourceHint')}`,
                  },
                  h(Sankey, {
                    models: sankeyRows,
                    metric: 'tokens',
                    valueKey: sankeyValue,
                    currency: isAliyun ? '¥' : '$',
                    t: tKidsSafe(t, error),
                    palette,
                  }),
                )
              : null,
            isDeepseek && !deepseekUsage
              ? h(
                  Section,
                  { title: t('trendTitle'), hint: t('deepseekHint') },
                  h('div', { style: S.empty }, t('deepseekUsageUnavailable')),
                )
              : h(
                  Section,
                  {
                    title: isDeepseek || isAliyun ? t('trendTitleAmount') : t('trendTitle'),
                    hint: isDeepseek ? t('deepseekHint') : isAliyun ? `${t('aliyunBillingOnly')} · ${t('aliyunFreeTierHint')}` : t('platformLogsHint'),
                    right: h(Legend, {
                      items: [
                        isDeepseek || isAliyun
                          ? { label: t('aliyunAmountLegend'), color: '#e8934a' }
                          : { label: t('metricTokens'), color: '#3b82f6' },
                      ],
                    }),
                  },
                  h(DayBars, {
                    days: isDeepseek ? (data && data.days) || [] : daysList,
                    metric: 'tokens',
                    t: tKidsSafe(t, error),
                    valueKey: isDeepseek ? (caps.amount ? 'amount' : undefined) : isAliyun ? 'amount' : undefined,
                  }),
                ),
            isDeepseek
              ? h(
                  Section,
                  { title: t('tableTitle'), hint: t('deepseekHint') },
                  deepseekUsage
                    ? h(DayTable, { days: (data && data.days) || [], showAmount: caps.amount, t: tKidsSafe(t, error) })
                    : h('div', { style: S.empty }, t('deepseekUsageUnavailable')),
                )
              : h(Section, { title: t('tableTitle'), hint: t('platformTableHint') }, h(PlatformTable, { data: data, kind: isAliyun ? 'aliyun' : 'laozhang', t: tKidsSafe(t, error), palette })),
          ),
        ),
      )
    }

    function tKidsSafe(t, error) {
      const emptyText = error ? t('loadFailed') : t('empty')
      return (key, params) => (key === 'empty' ? emptyText : t(key, params))
    }

    /* ------------------------------------------------------------- 图标 */

    // 本地模型：一块「模型芯片」，中间是运行中的方格
    function LocalIcon({ size }) {
      const s = Number(size) || 16
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('rect', { x: 6.5, y: 6.5, width: 11, height: 11, rx: 2.4, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('rect', { x: 10, y: 10, width: 4, height: 4, rx: 1, fill: 'currentColor' }),
        h('path', {
          d: 'M9.5 3.6v2.1M14.5 3.6v2.1M9.5 18.3v2.1M14.5 18.3v2.1M3.6 9.5h2.1M3.6 14.5h2.1M18.3 9.5h2.1M18.3 14.5h2.1',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          opacity: 0.75,
        }),
      )
    }

    // 官网用量：云 + 向下取数箭头
    function CloudIcon({ size }) {
      const s = Number(size) || 16
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: 'M6.8 15.4h9.9a3 3 0 0 0 .3-6 4.8 4.8 0 0 0-9.2-1.1 3.5 3.5 0 0 0-1 7.1Z',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
        }),
        h('path', { d: 'M12 13.2v5.1', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
        h('path', { d: 'M9.7 16.2 12 18.5l2.3-2.3', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function PanelIcon({ size }) {
      const s = Number(size) || 16
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('path', { d: 'M4 19h16', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
        h('rect', { x: 5.5, y: 11, width: 3, height: 6, rx: 1, fill: 'currentColor' }),
        h('rect', { x: 10.5, y: 7, width: 3, height: 10, rx: 1, fill: 'currentColor' }),
        h('rect', { x: 15.5, y: 13, width: 3, height: 4, rx: 1, fill: 'currentColor', opacity: 0.55 }),
      )
    }

    /* ------------------------------------------------------------- 语料 */

    const zh = {
      panelTitle: '用量看板',
      subtitle: '按模型、按天记录每一次调用的 token 与次数',
      panelLabel: '用量看板',
      localLabel: '本地模型',
      platformLabel: '官网用量',
      localTitle: '本地模型用量',
      localSubtitle: '自安装起采集 · 起点',
      localModelsTitle: 'DSH 已添加的模型',
      localModelsHint: '含从未调用过的模型',
      localSourceShort: '本机采集',
      registeredModels: '已添加模型',
      registryHint: '来自 DSH 模型列表',
      usedModels: '有调用',
      totalModels: '共',
      sinceTokens: '安装以来 Token',
      sinceCalls: '安装以来调用',
      sinceInstall: '安装以来',
      idleSuffix: '个未调用',
      status: '状态',
      statusUsed: '在用',
      statusIdle: '未调用',
      statusRemoved: '已移除',
      noModels: 'DSH 里还没有添加模型',
      expandIdle: '展开 {count} 个未调用模型',
      collapseIdle: '收起未调用模型',
      platformTitle: '官网 API 用量',
      platformSubtitle: '来自平台账号的日志与账单，与本地统计互不混算',
      platformLogsHint: '平台日志（含其它客户端）',
      platformTableHint: '按 Token 倒序',
      noCallsHint: '该平台不提供调用次数',
      loading: '加载中',
      refresh: '刷新',
      range7: '7 天',
      range30: '30 天',
      range90: '90 天',
      rangeAll: '全部',
      metricTokens: '按 Token',
      dimModel: '按模型',
      dimProvider: '按渠道',
      dateFrom: '开始日期',
      dateTo: '结束日期',
      metricCalls: '按次数',
      todayCalls: '今日调用',
      todayTokens: '今日 Token',
      rangeCalls: '区间调用',
      rangeTokens: '区间 Token',
      cacheHit: '缓存占比',
      models: '模型数',
      range: '范围',
      daysUnit: ' 天',
      allTime: '全部时间',
      input: '输入',
      output: '输出',
      cacheRead: '缓存读',
      cacheWrite: '缓存写',
      tokens: 'Token',
      calls: '次数',
      share: '占比',
      model: '模型',
      failed: '失败',
      flowTitle: '用量流向',
      flowHintTokens: '请求 → 模型（按 Token 占比）',
      flowHintCalls: '请求 → 模型（按调用次数）',
      myRequests: '我的请求',
      totalSpend: '总花费',
      unclassifiedAmount: '含未归类金额',
      otherModels: '其他 {count} 个模型',
      trendTitle: 'Token 用量情况',
      trendHint: '按天统计 Token 消耗量',
      detailTitle: '明细',
      detailHint: '按需切换',
      tabModels: '模型明细',
      tabHours: '小时分布',
      tabPlatform: '平台用量',
      tabRecent: '最近调用',
      hourTitle: '按小时分布',
      hourHint: '区间内各小时的 Token 量',
      tableTitle: '模型明细',
      tableHint: '按 Token 倒序',
      recentTitle: '最近调用',
      recentHint: '最新 12 次（含失败）',
      empty: '还没有数据：发一次消息后再刷新',
      loadFailed: '加载失败',
      importHistory: '重新导入历史',
      importing: '导入中…',
      records: '记录',
      collectOn: '实时采集运行中',
      collectWaiting: '等待首次调用',
      dataDir: '数据目录',
      platformTotal: '老张账户累计额度',
      platformRaw: '原始计费值',
      platformNA: '平台额度不可用',
      errTimeout: '请求超时',
      renderFailed: '看板渲染出错',
      importDone: '导入完成：新增 {imported} 条，跳过 {skipped} 条，失败 {failed} 次',
      importFailed: '导入失败',
      trendTitleCalls: '调用次数情况',
      trendHintCalls: '按天统计调用次数',
      tableHintCalls: '按调用次数倒序',
      colTime: '时间',
      colDuration: '耗时',
      sourceLocal: '本机 DSH',
      sourcePlatform: '老张平台',
      sourceAliyun: '阿里云百炼',
      sourceDeepseek: 'DeepSeek 官网',
      platformSourceHint: '平台日志',
      maxSpan: '最长跨度',
      deepseekBalance: '官网余额',
      deepseekToppedUp: '充值余额',
      deepseekLoggedIn: '已登录 DeepSeek 平台',
      deepseekNeedLogin: '需要登录才能看用量',
      deepseekBalanceOnly: '仅余额',
      deepseekPlatformOk: '已连接平台，可读取按天用量',
      deepseekSchemaUnrecognized: '平台已登录，但用量接口结构未识别，本版只显示余额',
      deepseekBalanceOnlyHint: 'DeepSeek 官方只开放余额查询；按天用量需要在 DSH 里登录 DeepSeek 平台账号后才能读取。',
      deepseekNoCredential: '无凭据',
      deepseekNoCredentialHint: '没有可用的 DeepSeek 凭据：请配置 API Key（查余额）或在 DSH 登录平台账号（查用量）。',
      deepseekUsageUnavailable: '按天用量不可用（未登录或接口未识别），本版不显示图表',
      deepseekNoModels: '该数据源没有模型维度的用量',
      deepseekHint: '余额来自官方接口；用量属平台网页私有接口',
      aliyunBillingOnly: '账单口径（免费额度内的调用不计入）',
      aliyunFreeTierHint: '要看待抵扣的真实调用量请查百炼控制台用量页',
      openConsole: '打开百炼控制台',
      trendTitleAmount: '每日计费金额',
      aliyunAmountLegend: '金额（元）',
      metered: '计量',
      sourceLocalShort: '本机采集',
      sourcePlatformShort: '平台全量',
      laozhangTitle: '老张平台用量（全部客户端）',
      laozhangHint: '来自平台日志，含本机以外的调用',
      platformLoading: '正在同步平台日志…',
      platformError: '平台读取失败',
      platformEmpty: '该区间没有平台调用记录',
      platformTruncated: '日志页数达到上限，仅统计最近部分记录',
      cost: '费用',
      aliyunTitle: '平台侧用量（阿里云百炼）',
      aliyunHint: '来自阿里云账单接口，按天汇总',
      aliyunBalance: '阿里云余额',
      laozhangBalance: '账户余额',
      aliyunTokens: '百炼 Token',
      aliyunAmount: '金额',
      aliyunLoading: '正在同步阿里云账单…',
      aliyunEmpty: '阿里云账户近期没有百炼用量',
      aliyunError: '阿里云读取失败',
      amount: '金额',
      coverage: '已取天数',
    }

    const en = {
      panelTitle: 'Usage board',
      subtitle: 'Token and call counts per model and per day',
      panelLabel: 'Usage board',
      localLabel: 'Local models',
      platformLabel: 'API billing',
      localTitle: 'Local model usage',
      localSubtitle: 'Collected since install · start',
      localModelsTitle: 'Models added to DSH',
      localModelsHint: 'Includes models never called',
      localSourceShort: 'local records',
      registeredModels: 'Added models',
      registryHint: 'From the DSH model list',
      usedModels: 'With calls',
      totalModels: 'of',
      sinceTokens: 'Tokens since install',
      sinceCalls: 'Calls since install',
      sinceInstall: 'Since install',
      idleSuffix: 'never called',
      status: 'Status',
      statusUsed: 'Active',
      statusIdle: 'Never called',
      statusRemoved: 'Removed',
      noModels: 'No models added to DSH yet',
      expandIdle: 'Show {count} never-called models',
      collapseIdle: 'Hide never-called models',
      platformTitle: 'API billing usage',
      platformSubtitle: 'Platform logs and bills; never mixed with local counts',
      platformLogsHint: 'Platform logs (all clients)',
      platformTableHint: 'Sorted by tokens',
      noCallsHint: 'This platform does not report call counts',
      loading: 'Loading',
      refresh: 'Refresh',
      range7: '7 days',
      range30: '30 days',
      range90: '90 days',
      rangeAll: 'All',
      metricTokens: 'Tokens',
      dimModel: 'By model',
      dimProvider: 'By provider',
      dateFrom: 'Start date',
      dateTo: 'End date',
      metricCalls: 'Calls',
      todayCalls: 'Calls today',
      todayTokens: 'Tokens today',
      rangeCalls: 'Calls in range',
      rangeTokens: 'Tokens in range',
      cacheHit: 'Cache share',
      models: 'Models',
      range: 'Range',
      daysUnit: ' days',
      allTime: 'all time',
      input: 'Input',
      output: 'Output',
      cacheRead: 'Cache read',
      cacheWrite: 'Cache write',
      tokens: 'Tokens',
      calls: 'Calls',
      share: 'Share',
      model: 'Model',
      failed: 'Failed',
      flowTitle: 'Usage flow',
      flowHintTokens: 'Requests to models by token share',
      flowHintCalls: 'Requests to models by call count',
      myRequests: 'My requests',
      totalSpend: 'Total spend',
      unclassifiedAmount: 'includes unclassified amount',
      otherModels: '{count} more models',
      trendTitle: 'Token usage',
      trendHint: 'Daily token consumption',
      detailTitle: 'Details',
      detailHint: 'Switch as needed',
      tabModels: 'Models',
      tabHours: 'Hourly',
      tabPlatform: 'Platform',
      tabRecent: 'Recent',
      hourTitle: 'Hourly distribution',
      hourHint: 'Tokens per hour across the range',
      tableTitle: 'Model details',
      tableHint: 'Sorted by tokens',
      recentTitle: 'Recent calls',
      recentHint: 'Latest 12 calls, including failures',
      empty: 'No data yet — send a message, then refresh',
      loadFailed: 'Failed to load',
      importHistory: 'Re-import history',
      importing: 'Importing…',
      records: 'records',
      collectOn: 'Live collection is running',
      collectWaiting: 'Waiting for the first call',
      dataDir: 'Data directory',
      platformTotal: 'Laozhang account total',
      platformRaw: 'raw billing value',
      platformNA: 'Platform total unavailable',
      errTimeout: 'Request timed out',
      renderFailed: 'The board failed to render',
      importDone: 'Imported {imported}, skipped {skipped}, failed {failed}',
      importFailed: 'Import failed',
      trendTitleCalls: 'Calls per day',
      trendHintCalls: 'Daily call count',
      tableHintCalls: 'Sorted by call count',
      colTime: 'Time',
      colDuration: 'Took',
      sourceLocal: 'This machine',
      sourcePlatform: 'Laozhang',
      sourceAliyun: 'Aliyun Bailian',
      sourceDeepseek: 'DeepSeek',
      platformSourceHint: 'platform logs',
      maxSpan: 'max span',
      deepseekBalance: 'Balance',
      deepseekToppedUp: 'Topped up',
      deepseekLoggedIn: 'Signed in to DeepSeek',
      deepseekNeedLogin: 'Sign in to see usage',
      deepseekBalanceOnly: 'Balance only',
      deepseekPlatformOk: 'Platform connected; daily usage readable',
      deepseekSchemaUnrecognized: 'Signed in, but the usage endpoint shape is unrecognized; showing balance only',
      deepseekBalanceOnlyHint: 'DeepSeek only exposes balance to API keys. Daily usage needs a signed-in DeepSeek account in DSH.',
      deepseekNoCredential: 'No credential',
      deepseekNoCredentialHint: 'No DeepSeek credential: add an API key for balance, or sign in to the platform in DSH for usage.',
      deepseekUsageUnavailable: 'Daily usage unavailable (not signed in or unrecognized); no chart is shown',
      deepseekNoModels: 'This source has no per-model usage',
      deepseekHint: 'Balance from the official API; usage from a private platform endpoint',
      aliyunBillingOnly: 'Billing view; free-tier calls are not counted',
      aliyunFreeTierHint: 'check the Bailian console usage page for real call volume',
      openConsole: 'Open console',
      trendTitleAmount: 'Daily billed amount',
      aliyunAmountLegend: 'Amount (CNY)',
      metered: 'Metered',
      sourceLocalShort: 'local records',
      sourcePlatformShort: 'platform logs',
      laozhangTitle: 'Laozhang platform usage (all clients)',
      laozhangHint: 'From platform logs, including calls outside this machine',
      platformLoading: 'Syncing platform logs…',
      platformError: 'Platform request failed',
      platformEmpty: 'No platform calls in this range',
      platformTruncated: 'Log page cap reached; only the most recent records are counted',
      cost: 'Cost',
      aliyunTitle: 'Platform usage (Aliyun Bailian)',
      aliyunHint: 'Daily totals from the Aliyun billing API',
      aliyunBalance: 'Aliyun balance',
      laozhangBalance: 'Balance',
      aliyunTokens: 'Bailian tokens',
      aliyunAmount: 'Amount',
      aliyunLoading: 'Syncing the Aliyun bill…',
      aliyunEmpty: 'No recent Bailian usage on this Aliyun account',
      aliyunError: 'Aliyun request failed',
      amount: 'Amount',
      coverage: 'days fetched',
    }

    function createThemeSource(ctx) {
      const theme = ctx.get('theme')
      if (theme === undefined || typeof theme.getSnapshot !== 'function') return null
      const read = () => {
        try {
          const snapshot = theme.getSnapshot()
          return snapshot && snapshot.active && snapshot.active.colorScheme === 'dark' ? 'dark' : 'light'
        } catch {
          return 'light'
        }
      }
      return {
        getSnapshot: read,
        subscribe: (listener) => {
          const off = ctx.on('theme/change', () => listener())
          return typeof off === 'function' ? off : () => {}
        },
      }
    }

    function LocalPanel(props) {
      return h(BoardBoundary, { t: props.t }, h(LocalBoard, props))
    }

    function PlatformPanel(props) {
      return h(BoardBoundary, { t: props.t }, h(PlatformBoard, props))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'usage-board: dictionaries')
      const bind = ctx.locale.bind(NS)
      const themeSource = createThemeSource(ctx)
      // 两个独立入口：本地模型（DSH 采集）与官网 API（平台账单）
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: LOCAL_PANEL, order: 5, label: () => bind('localLabel'), locale: NS },
          LocalIcon,
        ),
      )
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PLATFORM_PANEL, order: 6, label: () => bind('platformLabel'), locale: NS },
          CloudIcon,
        ),
      )

      ctx.slots.inject('main', function* () {
        yield ctx.slots.register(
          { name: 'main', key: LOCAL_PANEL, locale: NS, inject: () => ({ themeSource }) },
          LocalPanel,
        )
        yield ctx.slots.register(
          { name: 'main', key: PLATFORM_PANEL, locale: NS, inject: () => ({ themeSource }) },
          PlatformPanel,
        )
        // 兼容：旧版入口曾用 'usage-board'，保留同一个 key 指向本地面板
        yield ctx.slots.register(
          { name: 'main', key: 'usage-board', locale: NS, inject: () => ({ themeSource }) },
          LocalPanel,
        )
      })
    }

    return { name: 'usage-board', inject: ['slots', 'locale'], apply }
  },
})
