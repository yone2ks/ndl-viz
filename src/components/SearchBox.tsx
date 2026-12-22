/**
 * SearchBox — 検索欄と、その横に並べる絞り込みの札 (flow/query.ts)
 *
 * 入力欄には打っている途中の語 (draft) だけを置き、確定した語 (空白・Enter・候補を選ぶ・入力欄を離れる) は検索欄の横に 1 語ずつ札で並べる。
 * 入力欄を離れるときも札にするのは、打ちかけの `vrf:` の語と、そのあと押した VRF のバッジがぶつからないように (どちらが効くか分からなくなる)。
 * 日本語の変換中 (IME) の空白と Enter は変換に使うので、札にしない。
 * VRF のバッジや VLAN の札を押して入る `vrf:` / `vlan:` / `vni:` の語も札になる。札の × で 1 つ外し、
 * 入力欄が空のときの Backspace で最後の札を入力欄に戻す (直して打ち直せる)。検索欄の × で全部外す。
 * 札は足した順に並べ、絞っているときだけ出す。入りきらなければ前のほうを「+N」にまとめる (押すと一覧を出し、そこからも外せる)。
 * 打っている語の候補を出す。候補は読み込んだ JSON から集める (書かれていないものは出さない)。
 * - `:` を打つ前: 打った文字で始まる labels のキーと vrf / vlan / vni (空欄ならすべて)。選ぶと `key:` にして値の候補に進む
 * - `key:` の後: その値のうち、打った文字を含むもの。選ぶと `key:value` を札にする
 * ↑↓ で選び、Enter で決める。Escape で候補を閉じ、もう一度 Escape で入力欄を離れる (その後の Escape は App が扱う)。
 * 当たった数は欄の右に出す。打った文字を先に取り、残りの幅に内訳が入れば内訳、合計だけ入れば合計、入らなければ出さない
 * (合計だけのときは、内訳をツールチップに出す)。欄の幅だけで決めると、内訳が長いとき (「22 台 · VLAN 4 · リンク 17」) に打った文字が狭くなるため
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../i18n'
import type { MatchSummary } from '../flow/FlowGraph'
import { vrfIds } from '../flow/focus'
import { addWord, queryWords, removeWordAt, termValue, type TermKind } from '../flow/query'
import type { TopologyData, CyNodeData } from '../types/topology'

interface Props {
  data: TopologyData | null
  /** 確定した語 (札) */
  query: string
  /** 打っている途中の語 */
  draft: string
  summary: MatchSummary | null
  onQuery: (q: string) => void
  onDraft: (d: string) => void
}

/** 当たった数を出しても、打った文字に少なくともこれだけの幅 (px) を残す (12.5px の等幅でおよそ 10 文字) */
const MIN_TEXT = 80

interface Suggestion { fill: string; label: string; note: string }

/** 候補に出すキー → (値 → 候補の右に出す補足)。labels のキーと、vrf / vlan / vni */
type Index = Map<string, { values: Map<string, string>; note: string }>

function buildIndex(data: TopologyData | null, t: ReturnType<typeof useT>): Index {
  const idx: Index = new Map()
  const all = (data?.nodes ?? []).map(n => n.data as CyNodeData)
  const devices = all.filter(d => d.type === 'node')
  // labels: 値ごとの機器の数
  const counts = new Map<string, Map<string, number>>()
  devices.forEach(d => Object.entries(d.labels ?? {}).forEach(([k, v]) => {
    if (!counts.has(k)) counts.set(k, new Map())
    counts.get(k)!.set(v, (counts.get(k)!.get(v) ?? 0) + 1)
  }))
  counts.forEach((vals, k) => idx.set(k, {
    values: new Map([...vals].map(([v, n]) => [v, t.suggestValue(n)])),
    note: t.suggestKey([...vals.values()].reduce((s, n) => s + n, 0)),
  }))
  // vrf / vlan / vni: 押すと入る語と同じ値 (id から種類の接頭辞を外したもの)
  const terms: [TermKind, Map<string, string>][] = [
    ['vrf', new Map([...(data ? vrfIds(data) : [])].filter(v => v !== 'vrf-default').sort()
      .map(v => [termValue('vrf', v), t.suggestValue(devices.filter(d => (d.vrfs ?? []).includes(v)).length)]))],
    ['vlan', new Map(all.filter(d => d.type === 'vlan').sort((a, b) => (a.vlan_id ?? 0) - (b.vlan_id ?? 0))
      .map(d => [termValue('vlan', d.id), d.label?.split('\n')[1] ?? ''] as [string, string]))],
    ['vni', new Map(all.filter(d => d.type === 'l2vni' || d.type === 'l3vni').sort((a, b) => (a.vni ?? 0) - (b.vni ?? 0))
      .map(d => [termValue('vni', d.id), d.type === 'l3vni' ? 'L3VNI' : 'L2VNI'] as [string, string]))],
  ]
  terms.forEach(([k, values]) => { if (values.size) idx.set(k, { values, note: t.suggestTerm(k) }) })
  return idx
}

export default function SearchBox({ data, query, draft, summary, onQuery, onDraft }: Props) {
  const t = useT()
  const index = useMemo(() => buildIndex(data, t), [data, t])
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const fullRef = useRef<HTMLSpanElement>(null)
  const shortRef = useRef<HTMLSpanElement>(null)
  const [countMode, setCountMode] = useState<'full' | 'short' | 'none'>('full')
  const words = queryWords(query)

  const suggestions = useMemo<Suggestion[]>(() => {
    const w = draft.trim().toLowerCase()
    const i = w.indexOf(':')
    if (i < 0) {
      return [...index].filter(([k]) => k.toLowerCase().startsWith(w)).sort(([a], [b]) => a.localeCompare(b))
        .map(([k, { note }]) => ({ fill: `${k}:`, label: `${k}:`, note }))
    }
    const key = w.slice(0, i), val = w.slice(i + 1)
    const entry = [...index].find(([k]) => k.toLowerCase() === key)
    if (!entry) return []
    const [k, { values }] = entry
    const list = [...values].filter(([v]) => v.toLowerCase().includes(val))
    // 打った値がそのまま 1 つの値なら、候補は出さない (もう決まっている。Enter で札にする)
    if (list.length === 1 && list[0][0].toLowerCase() === val) return []
    return list.map(([v, note]) => ({ fill: `${k}:${v}`, label: `${k}:${v}`, note }))
  }, [index, draft])

  const shown = open && suggestions.length > 0
  // 語を札にする (いくつでも)。打っている途中の語は next にする
  const commit = (ws: string[], next = '') => {
    const q = ws.filter(Boolean).reduce(addWord, query)
    if (q !== query) onQuery(q)
    onDraft(next)
  }
  const pick = (s: Suggestion) => {
    setCursor(-1)
    // キーを選んだら、続けて値の候補を出す。値まで選んだら札にする
    if (s.fill.endsWith(':')) { onDraft(s.fill); setOpen(true) } else { commit([s.fill]); setOpen(false) }
  }
  const removeAt = (i: number) => onQuery(removeWordAt(query, i))

  // 当たったものの数。欄が広いときは内訳、狭いときは合計 (内訳はツールチップ)。
  // label の検索で載る機器を含めたときは、その内訳もツールチップに出す
  let full: string | null = null
  let total = 0
  let countTip: string | undefined
  if (summary) {
    const parts: string[] = []
    if (summary.devices + summary.riders > 0) parts.push(t.matchDevices(summary.devices + summary.riders))
    if (summary.vlans > 0) parts.push(t.matchVlans(summary.vlans))
    if (summary.links > 0) parts.push(t.matchLinks(summary.links))
    total = summary.devices + summary.riders + summary.vlans + summary.links
    full = parts.length ? parts.join(' · ') : t.matchNone
    countTip = summary.riders > 0 ? `${full} (${t.matchRidersTip(summary.devices, summary.riders)})` : full
  }
  const filtering = words.length > 0 || draft.trim() !== ''
  const shortText = total === 0 ? t.matchNone : String(total)

  // 当たった数の出し方を決める。欄の中の幅から、打った文字 (少なくとも MIN_TEXT) と ⌕・× の幅を引き、
  // 残りに内訳が入れば内訳、合計が入れば合計、入らなければ出さない。欄の幅が変わったときも決め直す
  useLayoutEffect(() => {
    const box = boxRef.current, input = inputRef.current
    if (!box || !input) return
    const decide = () => {
      const cs = getComputedStyle(box)
      const gap = parseFloat(cs.columnGap) || 0
      let room = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      for (const el of box.children) {
        const e = el as HTMLElement
        if (e === input || e.classList.contains('search-count') || e.classList.contains('search-suggest')
          || e.classList.contains('search-count-measure')) continue
        room -= e.offsetWidth + gap
      }
      const ctx = document.createElement('canvas').getContext('2d')
      let text = MIN_TEXT
      if (ctx && draft) {
        ctx.font = getComputedStyle(input).font
        // キャレットと少しの余白の分を足す
        text = Math.max(MIN_TEXT, ctx.measureText(draft).width + 12)
      }
      const left = room - text - gap
      const fw = fullRef.current?.offsetWidth ?? Infinity
      const sw = shortRef.current?.offsetWidth ?? Infinity
      setCountMode(fw <= left ? 'full' : sw <= left ? 'short' : 'none')
    }
    decide()
    const ro = new ResizeObserver(decide)
    ro.observe(box)
    return () => ro.disconnect()
  }, [draft, full, shortText, filtering])

  return (
    <div className={`search-area${words.length ? ' has-chips' : ''}`}>
      <div ref={boxRef} className={`search-box${filtering ? ' is-filtering' : ''}`}>
        <span className="search-icon">⌕</span>
        <input
          ref={inputRef}
          type="text"
          placeholder={words.length ? t.searchAdd : t.searchPlaceholder}
          value={draft}
          role="combobox"
          aria-expanded={shown}
          aria-autocomplete="list"
          onFocus={() => setOpen(true)}
          onBlur={() => { setOpen(false); if (draft.trim()) commit([draft.trim()]) }}
          onChange={e => {
            const v = e.target.value
            setOpen(true); setCursor(-1)
            // 空白を打ったら (貼り付けも)、そこまでの語を札にする。変換中は入力欄に置くだけ
            if (/\s/.test(v) && !(e.nativeEvent as InputEvent).isComposing) {
              const parts = v.split(/\s+/)
              commit(parts.slice(0, -1), parts[parts.length - 1])
            } else onDraft(v)
          }}
          onKeyDown={e => {
            // 変換中のキー (変換を決める Enter など) は IME に任せる
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' && shown) {
              e.preventDefault(); setCursor(c => (c + 1) % suggestions.length)
            } else if (e.key === 'ArrowUp' && shown) {
              e.preventDefault(); setCursor(c => (c <= 0 ? suggestions.length : c) - 1)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (shown && cursor >= 0) pick(suggestions[cursor])
              else if (draft.trim()) { commit([draft.trim()]); setOpen(false) }
            } else if (e.key === 'Backspace' && draft === '' && words.length > 0) {
              // 最後の札を入力欄に戻す (絞り込みは変わらない)
              e.preventDefault()
              onDraft(words[words.length - 1])
              removeAt(words.length - 1)
            } else if (e.key === 'Escape') {
              if (shown) { setOpen(false); setCursor(-1) } else e.currentTarget.blur()
            }
          }}
        />
        {full && countMode !== 'none' && (
          <span className={`search-count${total === 0 ? ' is-none' : ''}`} data-tip={countTip}>
            {countMode === 'full' ? full : shortText}
          </span>
        )}
        {/* 内訳と合計の幅を測る (見えない) */}
        {full && (
          <span className="search-count search-count-measure" aria-hidden="true">
            <span ref={fullRef}>{full}</span>
            <span ref={shortRef}>{shortText}</span>
          </span>
        )}
        {filtering && (
          <button className="search-clear" onClick={() => { onQuery(''); onDraft('') }} data-tip={t.clear} aria-label={t.clear}>×</button>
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
      {words.length > 0 && <FilterChips words={words} onRemove={removeAt} />}
    </div>
  )
}

const CHIP_GAP = 4
/** 「+N」の札に取っておく幅 */
const MORE_WIDTH = 40
/** 札があるときに検索欄に残す幅と、検索欄と札の間 (index.css の .search-area.has-chips .search-box と .search-area の gap) */
const BOX_MIN = 160 + 8

/** 1 つの札。`key:value` の key は薄く出す */
function Chip({ word, onRemove }: { word: string; onRemove: () => void }) {
  const t = useT()
  const i = word.indexOf(':')
  return (
    <span className="filter-chip">
      {i > 0 && <span className="filter-chip-key">{word.slice(0, i + 1)}</span>}
      <span className="filter-chip-value">{i > 0 ? word.slice(i + 1) : word}</span>
      <button className="filter-chip-remove" onClick={onRemove} aria-label={t.chipRemove(word)} data-tip={t.chipRemove(word)}>×</button>
    </span>
  )
}

/**
 * 絞り込みの札の並び。入りきらなければ前のほうを「+N」にまとめ、後ろ (最後に足した語) を見せる。
 * 札の幅は見えない所で測る。入る幅は、検索欄と札の行 (.search-area) の幅から検索欄の最小の幅を引いたもの。
 * 並びの幅 (width・flex-basis) は見せる札の幅にする (残りは検索欄が使う)
 */
function FilterChips({ words, onRemove }: { words: string[]; onRemove: (i: number) => void }) {
  const t = useT()
  const measureRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLSpanElement>(null)
  const [widths, setWidths] = useState<number[]>([])
  const [room, setRoom] = useState(Infinity)
  const [menu, setMenu] = useState(false)

  // 札が変わったときだけ測り直す (words は描くたびに新しい配列になるので、中身で比べる)
  const wordsKey = words.join(' ')
  useLayoutEffect(() => {
    const el = measureRef.current
    if (el) setWidths([...el.children].map(c => (c as HTMLElement).offsetWidth))
  }, [wordsKey])
  useLayoutEffect(() => {
    const el = rowRef.current?.parentElement
    if (!el) return
    const update = () => setRoom(el.clientWidth - BOX_MIN)
    const ro = new ResizeObserver(update)
    ro.observe(el)
    update()
    return () => ro.disconnect()
  }, [])
  // 「+N」の一覧は、外を押したら閉じる
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMenu(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menu])

  const totalWidth = widths.reduce((s, w) => s + w, 0) + CHIP_GAP * Math.max(0, widths.length - 1)
  // 後ろから入るだけ見せる
  let hidden = 0
  let width = totalWidth
  if (widths.length === words.length && totalWidth > room + 0.5) {
    let used = MORE_WIDTH
    let shown = 0
    for (let i = words.length - 1; i >= 0 && used + CHIP_GAP + widths[i] <= room; i--) { used += CHIP_GAP + widths[i]; shown++ }
    hidden = words.length - shown
    width = used
  }
  const moreMenuOpen = menu && hidden > 0

  return (
    <div className="filter-chips" ref={rowRef} style={width ? { flexBasis: width, width } : undefined}>
      <div className="filter-chips-measure" ref={measureRef} aria-hidden>
        {words.map((w, i) => <Chip key={`${i}-${w}`} word={w} onRemove={() => {}} />)}
      </div>
      {hidden > 0 && (
        <span className="filter-more" ref={moreRef}>
          <button className="filter-chip filter-more-btn" onClick={() => setMenu(m => !m)} aria-expanded={moreMenuOpen}
            data-tip={words.slice(0, hidden).join('  ')}>
            {t.chipMore(hidden)}
          </button>
          {moreMenuOpen && (
            <div className="filter-more-menu">
              {words.slice(0, hidden).map((w, i) => <Chip key={`${i}-${w}`} word={w} onRemove={() => onRemove(i)} />)}
            </div>
          )}
        </span>
      )}
      {words.map((w, i) => (i < hidden ? null : <Chip key={`${i}-${w}`} word={w} onRemove={() => onRemove(i)} />))}
    </div>
  )
}
