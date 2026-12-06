/**
 * SearchBox — 検索欄。labels のキーと値を候補に出し、当たったものの数を欄の右に出す
 *
 * 候補は読み込んだ JSON の機器の labels から集める (書かれていない軸は出さない)。
 * - `:` を打つ前: 打った文字で始まるキー (空欄ならすべてのキー)。選ぶと `key:` にして値の候補に進む
 * - `key:` の後: そのキーの値のうち、打った文字を含むもの。選ぶと `key:value` にする
 * ↑↓ で選び、Enter で決める。Escape で候補を閉じ、もう一度 Escape で検索の強調を外す
 */
import { useMemo, useState } from 'react'
import { useT } from '../i18n'
import type { MatchSummary } from '../flow/FlowGraph'
import type { TopologyData, CyNodeData } from '../types/topology'

interface Props {
  data: TopologyData | null
  query: string
  /** 検索の強調が効いているか (キャンバスを押すと外れる) */
  active: boolean
  summary: MatchSummary | null
  onChange: (q: string) => void
  onActivate: () => void
  onDeactivate: () => void
}

interface Suggestion { fill: string; label: string; note: string }

/** labels のキー → (値 → その値を持つ機器の数) */
function labelIndex(data: TopologyData | null): Map<string, Map<string, number>> {
  const idx = new Map<string, Map<string, number>>()
  ;(data?.nodes ?? []).map(n => n.data as CyNodeData).filter(d => d.type === 'node').forEach(d => {
    Object.entries(d.labels ?? {}).forEach(([k, v]) => {
      if (!idx.has(k)) idx.set(k, new Map())
      const m = idx.get(k)!
      m.set(v, (m.get(v) ?? 0) + 1)
    })
  })
  return idx
}

export default function SearchBox({ data, query, active, summary, onChange, onActivate, onDeactivate }: Props) {
  const t = useT()
  const index = useMemo(() => labelIndex(data), [data])
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(-1)

  const suggestions = useMemo<Suggestion[]>(() => {
    const q = query.trim().toLowerCase()
    const i = q.indexOf(':')
    if (i < 0) {
      return [...index].filter(([k]) => k.toLowerCase().startsWith(q)).sort(([a], [b]) => a.localeCompare(b))
        .map(([k, vals]) => ({ fill: `${k}:`, label: `${k}:`,
          note: t.suggestKey([...vals.values()].reduce((s, n) => s + n, 0)) }))
    }
    const key = q.slice(0, i).trim(), val = q.slice(i + 1).trim()
    const entry = [...index].find(([k]) => k.toLowerCase() === key)
    if (!entry) return []
    const [k, vals] = entry
    const list = [...vals].filter(([v]) => v.toLowerCase().includes(val)).sort(([a], [b]) => a.localeCompare(b))
    // 打った値がそのまま 1 つの値なら、候補は出さない (もう決まっている)
    if (list.length === 1 && list[0][0].toLowerCase() === val) return []
    return list.map(([v, n]) => ({ fill: `${k}:${v}`, label: `${k}:${v}`, note: t.suggestValue(n) }))
  }, [index, query, t])

  const shown = open && active && suggestions.length > 0
  const pick = (s: Suggestion) => {
    onChange(s.fill)
    setCursor(-1)
    // キーを選んだら、続けて値の候補を出す
    setOpen(s.fill.endsWith(':'))
  }

  // 当たったものの数。label の検索で載る機器を含めたときは、内訳をツールチップに出す
  let count: string | null = null
  let countTip: string | undefined
  if (summary && active) {
    const parts: string[] = []
    if (summary.devices + summary.riders > 0) parts.push(t.matchDevices(summary.devices + summary.riders))
    if (summary.vlans > 0) parts.push(t.matchVlans(summary.vlans))
    if (summary.links > 0) parts.push(t.matchLinks(summary.links))
    count = parts.length ? parts.join(' · ') : t.matchNone
    if (summary.riders > 0) countTip = t.matchRidersTip(summary.devices, summary.riders)
  }

  return (
    <div className="search-box">
      <span className="search-icon">⌕</span>
      <input
        type="text"
        className={query && !active ? 'is-inactive' : undefined}
        placeholder={t.searchPlaceholder}
        value={query}
        role="combobox"
        aria-expanded={shown}
        aria-autocomplete="list"
        onFocus={() => { onActivate(); setOpen(true) }}
        onBlur={() => setOpen(false)}
        onChange={e => { onChange(e.target.value); onActivate(); setOpen(true); setCursor(-1) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && shown) {
            e.preventDefault(); setCursor(c => (c + 1) % suggestions.length)
          } else if (e.key === 'ArrowUp' && shown) {
            e.preventDefault(); setCursor(c => (c <= 0 ? suggestions.length : c) - 1)
          } else if (e.key === 'Enter' && shown && cursor >= 0) {
            e.preventDefault(); pick(suggestions[cursor])
          } else if (e.key === 'Escape') {
            if (shown) { setOpen(false); setCursor(-1) } else { onDeactivate(); e.currentTarget.blur() }
          }
        }}
      />
      {count && <span className={`search-count${summary && summary.devices + summary.riders + summary.vlans + summary.links === 0 ? ' is-none' : ''}`}
        data-tip={countTip}>{count}</span>}
      {query && (
        <button className="search-clear" onClick={() => onChange('')} data-tip={t.clear} aria-label={t.clear}>×</button>
      )}
      {shown && (
        <div className="search-suggest" role="listbox">
          {suggestions.map((s, i) => (
            <div key={s.fill} role="option" aria-selected={i === cursor}
              className={`search-suggest-item${i === cursor ? ' is-on' : ''}`}
              // 押しても入力欄からフォーカスを外さない (外すと候補が閉じる)
              onMouseDown={e => e.preventDefault()}
              onClick={() => pick(s)}>
              <span className="search-suggest-label">{s.label}</span>
              <span className="search-suggest-note">{s.note}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
