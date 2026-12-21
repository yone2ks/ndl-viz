import { useState, useCallback, useEffect, useMemo } from 'react'
import { I18nCtx, MESSAGES, initialLang, saveLang, type Lang } from './i18n'
import FlowGraph, { type MatchSummary } from './flow/FlowGraph'
import PropertiesPanel from './components/PropertiesPanel'
import FileLoader from './components/FileLoader'
import SearchBox from './components/SearchBox'
import Tooltip from './components/Tooltip'
import { selectionFromParam, selectionToParam, type Selection } from './flow/focus'
import { joinQuery, setTerm } from './flow/query'
import ControlPlaneButton, { type CpStats } from './components/ControlPlaneButton'
import type { CpView } from './flow/session'
import type { TopologyData, OverlayKey, CyNodeData, CyEdgeData, NodeLag } from './types/topology'
import './styles/index.css'

// ボタンは MLNDL の YAML の区分（layer1 / layer2 / layer3 / control_plane）で切る。中身はツールチップで示す
// （"Layer" と番号の間はノーブレークスペース。狭い幅でも 2 行に割らない）
const OVERLAY_DEFS: { key: OverlayKey; label: string; color: string; tip: 'tipLayer2' | 'tipLayer3' }[] = [
  { key: 'l2',  label: 'Layer\u00a02', color: '#FBBF24', tip: 'tipLayer2' },
  { key: 'l3',  label: 'Layer\u00a03', color: '#34D399', tip: 'tipLayer3' },
]
const CP_COLOR = '#FB923C'

/** 制御プレーンの ▾ で選んだもの (前に選んだものを覚えておく)。protocols が null なら既定 (BGP があれば BGP だけ、なければ全部) */
interface CpChoice { protocols: string[] | null; hiddenAfs: string[]; scope: CpView['scope'] }
const CP_STORAGE_KEY = 'ndl-viz.control-plane'

function loadCpChoice(): CpChoice {
  try {
    const v = JSON.parse(localStorage.getItem(CP_STORAGE_KEY) ?? 'null') as Partial<CpChoice> | null
    if (v) {
      return {
        protocols: Array.isArray(v.protocols) ? v.protocols : null,
        hiddenAfs: Array.isArray(v.hiddenAfs) ? v.hiddenAfs : [],
        scope: v.scope === 'selected' ? 'selected' : 'all',
      }
    }
  } catch { /* ストレージが使えない・壊れているときは既定 */ }
  return { protocols: null, hiddenAfs: [], scope: 'all' }
}

function saveCpChoice(c: CpChoice): void {
  try { localStorage.setItem(CP_STORAGE_KEY, JSON.stringify(c)) } catch { /* 保存できなくても動く */ }
}

/**
 * 開いたときの検索欄の文字列 (?q=) と選択 (?sel=)。前の ?focus= も読み、VRF と VLAN (と VNI のタブ) は
 * その語の絞り込みに、機器・リンク・線は選択に読み替える
 */
function initialView(): { query: string; selection: Selection | null } {
  const params = new URLSearchParams(location.search)
  let query = params.get('q') ?? ''
  const sel = selectionFromParam(params.get('sel'))
  if (sel) return { query, selection: sel.sel }
  const old = selectionFromParam(params.get('focus'))
  if (old && (old.sel.kind === 'vrf' || old.sel.kind === 'vlan')) {
    query = setTerm(query, old.sel.kind, old.sel.id)
    if (old.vni) query = setTerm(query, 'vni', old.vni)
  }
  return { query, selection: old?.sel ?? null }
}

/** JSON のセッションの本数 (プロトコルごと、BGP の AF ごと) */
function cpStatsOf(data: TopologyData | null): CpStats {
  const sessions = (data?.edges ?? []).map(e => e.data as CyEdgeData).filter(d => d.type === 'routing_neighbor')
  const count = (keys: string[]) => {
    const m = new Map<string, number>()
    keys.forEach(k => m.set(k, (m.get(k) ?? 0) + 1))
    return [...m].map(([key, n]) => ({ key, count: n }))
  }
  const order = ['bgp', 'ospf', 'isis']
  const protocols = count(sessions.map(d => d.protocol ?? ''))
    .sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99))
  const afs = count(sessions.filter(d => d.protocol === 'bgp').flatMap(d => d.address_families ?? []))
  // AF が 1 つなら、外すと BGP を外すのと同じなので並べない
  return { protocols, afs: afs.length >= 2 ? afs : [] }
}

export default function App() {
  const [data, setData] = useState<TopologyData | null>(null)
  // LAG の id → 機器の lags[] の 1 件 (リンクの端の LAG をパネルで引く)
  const lagById = useMemo(() => new Map<string, NodeLag>((data?.nodes ?? [])
    .flatMap(n => ((n.data as CyNodeData).lags ?? []).map(g => [g.id, g] as const))), [data])
  const [filename, setFilename] = useState<string>('')
  // 最初は Layer 2・3 を重ねて開く（ファイルに書いてあることを、ボタンを押さずに見せる）。
  // 制御プレーンはセッションごとの線と札が重なって全体図が読みにくくなるので、押したときだけ
  const [overlays, setOverlays] = useState<Set<OverlayKey>>(() => new Set<OverlayKey>(['l2', 'l3']))
  const [cpChoice, setCpChoice] = useState<CpChoice>(loadCpChoice)
  const cpStats = useMemo(() => cpStatsOf(data), [data])
  const cpView = useMemo<CpView>(() => {
    const present = cpStats.protocols.map(p => p.key)
    const fallback = present.includes('bgp') ? ['bgp'] : present
    return { protocols: new Set(cpChoice.protocols ?? fallback), hiddenAfs: new Set(cpChoice.hiddenAfs), scope: cpChoice.scope }
  }, [cpChoice, cpStats])
  const changeCp = useCallback((next: CpView) => {
    const c: CpChoice = { protocols: [...next.protocols], hiddenAfs: [...next.hiddenAfs], scope: next.scope }
    setCpChoice(c)
    saveCpChoice(c)
    setOverlays(prev => new Set(prev).add('cp'))
  }, [])
  const [selected, setSelected] = useState<{ data: CyNodeData | CyEdgeData } | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>('light')
  // 絞り込みの語 (flow/query.ts)。検索欄の横に札で出す。打って確定した語と、VRF のバッジや VLAN の札を押して入る vrf: / vlan: の語。
  // 打っている途中の語 (draft) と合わせて URL の ?q= に置き (開いた人に同じ絞り込みを渡せる)、最初は URL から読む (全部札にする)
  const [query, setQuery] = useState(() => initialView().query)
  const [draft, setDraft] = useState('')
  const [matchSummary, setMatchSummary] = useState<MatchSummary | null>(null)
  // 押して調べているもの (flow/focus.ts)。パネルに出す。絞り込みとは別に持ち、URL の ?sel= に置く
  const [selection, setSelection] = useState<Selection | null>(() => initialView().selection)
  const [lang, setLang] = useState<Lang>(initialLang)
  const t = MESSAGES[lang]

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  // 検索欄の文字列と選んだものを URL に置く (開いた人に同じ画面を渡せる)。打つたびに履歴を増やさないよう replaceState にする。
  // ほかのパラメーター (?data= など) は書かれたまま残し、`:` と `/` もそのまま置く (cluster:prod・vrf:guest を読める形で渡す)。
  // 前の ?focus= は読み替えたので消す
  useEffect(() => {
    const enc = (v: string) => encodeURIComponent(v).replace(/%3A/gi, ':').replace(/%2F/gi, '/')
    const rest = location.search.slice(1).split('&')
      .filter(p => p && !p.startsWith('q=') && !p.startsWith('sel=') && !p.startsWith('focus='))
    const all = joinQuery(query, draft)
    const q = all ? `q=${enc(all).replace(/%20/g, '+')}` : ''
    const sp = selectionToParam(selection)
    const search = [...rest, q, sp ? `sel=${enc(sp)}` : ''].filter(Boolean).join('&')
    history.replaceState(history.state, '', `${location.pathname}${search ? `?${search}` : ''}${location.hash}`)
  }, [query, draft, selection])

  // Esc: 選んだものを外し、選んでいなければ絞り込み (札と打っている途中の語) を外す。入力欄の中の Esc は検索欄が扱う
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as Element | null)?.closest?.('input, textarea')) return
      if (selection) setSelection(null)
      else if (query || draft) { setQuery(''); setDraft('') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection, query, draft])

  useEffect(() => {
    document.documentElement.lang = lang
    saveLang(lang)
  }, [lang])

  const toggleOverlay = useCallback((key: OverlayKey) => {
    setOverlays(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const handleLoad = useCallback((d: TopologyData, name: string) => {
    setData(d)
    setFilename(name)
    setSelected(null)
    setSelection(null)
  }, [])

  useEffect(() => {
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      const file = e.dataTransfer?.files[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = (ev) => {
        try {
          const d = JSON.parse(ev.target?.result as string) as TopologyData
          setData(d); setFilename(file.name); setSelected(null); setSelection(null)
        } catch { alert(t.loadFailed) }
      }
      reader.readAsText(file)
    }
    const onDragOver = (e: DragEvent) => e.preventDefault()
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragover', onDragOver)
    return () => {
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragover', onDragOver)
    }
  }, [t])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const url = params.get('data')
    if (url) {
      // no-cache: 毎回サーバーに新しい版がないか確かめる (GitHub Pages は JSON を 10 分キャッシュさせるので、
      // 見本を作り直した直後に古い JSON を描かないように)。変わっていなければ 304 でキャッシュを使う
      fetch(url, { cache: 'no-cache' })
        .then(r => r.json())
        .then((d: TopologyData) => {
          setData(d)
          setFilename(url.split('/').pop() ?? url)
        })
        .catch(() => alert(MESSAGES[initialLang()].fetchFailed(url)))
    }
  }, [])

  return (
    <I18nCtx.Provider value={t}>
    <div id="root">
      <header className="header">
        <h1 className="brand">ndl-viz</h1>
        {filename && <span className="filename">{filename}</span>}

        <SearchBox data={data} query={query} draft={draft} summary={matchSummary} onQuery={setQuery} onDraft={setDraft} />

        <div className="layer-selector">
          <span className="layer-btn layer-fixed" data-tip={t.tipLayer1}>
            <span className="dot" style={{ background: '#60A5FA' }} />
            Layer&nbsp;1
          </span>
          {OVERLAY_DEFS.map(({ key, label, color, tip }) => {
            const active = overlays.has(key)
            return (
              <button key={key}
                className={`layer-btn ${active ? 'active' : ''}`}
                style={active ? ({ '--chip': color } as React.CSSProperties) : undefined}
                data-tip={t[tip]}
                onClick={() => toggleOverlay(key)}>
                <span className="dot" style={{ background: color, opacity: active ? 1 : 0.35 }} />
                {label}
              </button>
            )
          })}
          <ControlPlaneButton active={overlays.has('cp')} color={CP_COLOR} stats={cpStats} view={cpView}
            onToggle={() => toggleOverlay('cp')} onChange={changeCp} />
        </div>

        <button className="theme-btn" onClick={() => setTheme(th => th === 'dark' ? 'light' : 'dark')}
          data-tip={t.toggleTheme} aria-label={t.toggleTheme}>
          {theme === 'light' ? '🌙' : '☀️'}
        </button>
        <button className="theme-btn lang-btn" onClick={() => setLang(l => l === 'ja' ? 'en' : 'ja')}
          data-tip={t.switchLang} aria-label={t.switchLang}>
          {lang === 'ja' ? 'EN' : 'JA'}
        </button>
        <FileLoader onLoad={handleLoad} />
      </header>

      <div className="main">
        {data ? (
          <FlowGraph data={data} overlays={overlays} cp={cpView} query={query} draft={draft} onQuery={setQuery}
            selection={selection} onSelection={setSelection} onSelect={setSelected} onMatchSummary={setMatchSummary} />
        ) : (
          <div className="graph-container">
            <div className="drop-overlay">
              <span className="icon">🌐</span>
              <span className="title">ndl-viz</span>
              <span className="sub">{t.dropHint}</span>
              <code className="sub hint-code">
                python -m mlndl export topology.yaml &gt; topology.json
              </code>
            </div>
          </div>
        )}
        {selected && <PropertiesPanel selected={selected} lagById={lagById} />}
      </div>
    </div>
    <Tooltip />
    </I18nCtx.Provider>
  )
}
