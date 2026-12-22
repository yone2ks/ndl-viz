import { useState, type ReactNode } from 'react'
import type { CyNodeData, CyEdgeData, NodeLag, TransportLink } from '../types/topology'
import { useT, type Messages } from '../i18n'
import { afShort, bgpTypeLabel, endLabel, transportParts } from '../flow/session'

interface Props {
  selected: { data: CyNodeData | CyEdgeData } | null
  /** LAG の id → 機器の lags[] の 1 件。リンクの端の LAG の中身を出すのに使う */
  lagById?: Map<string, NodeLag>
}

const TYPE_CLASS: Record<string, string> = {
  node: 'type-node',
  interface: 'type-interface',
  link: 'type-link',
  vlan: 'type-vlan',
  vrf: 'type-vrf',
  l3interface: 'type-l3interface',
  routing_neighbor: 'type-bgp_session',
  attaches_to: 'type-attaches_to',
}

const TYPE_LABEL: Record<string, string> = {
  node: 'Node',
  interface: 'Interface',
  link: 'Physical Link',
  attaches_to: 'Supporting',
  lag_member: 'LAG Member',
  mlag_peer: 'MLAG Peer',
  vlan: 'VLAN',
  l2vni: 'L2VNI',
  l3vni: 'L3VNI',
  vlan_member: 'VLAN Member',
  vrf: 'VRF',
  l3interface: 'L3 Interface',
  vrf_l3if: 'VRF ↔ IF',
  routing_neighbor: 'Session',
}

/** routing_neighbor の見出し: プロトコルの名前 */
const PROTOCOL_LABEL: Record<string, string> = { bgp: 'BGP', ospf: 'OSPF', isis: 'IS-IS' }

// 見出しに id を出す種類: id が MLNDL に書かれたもの。attaches_to・vlan_member・lag_bundle の id はエクスポーターが作った値なので出さない
const OWN_ID_TYPES = new Set(['node', 'interface', 'link', 'vlan', 'l2vni', 'l3vni', 'vrf', 'l3interface',
  'routing_neighbor', 'ethernet_segment'])

// offsetIndex 以下は ndl-viz が描画のために付けた値で、MLNDL の情報ではない
const SKIP_KEYS = new Set(['id',
  'offsetIndex', 'offsetCount', 'showLabel', 'detour', 'hue', 'pillW', 'crossing', 'crossingNodes'])

// 見出しで示すので表に出さないキー
const HEAD_KEYS = new Set(['label', 'type', 'layer', 'description'])

// L1 リンクは無向 (ADR-0006)。source / target は endpoints の 1 番目と 2 番目なので、向きのない a / b で見せる
const KEY_LABEL: Record<string, string> = {
  source:     'node_a',
  target:     'node_b',
  source_if:  'interface_a',
  target_if:  'interface_b',
  source_lag: 'lag_a',
  target_lag: 'lag_b',
}

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 項目を区切り文字で並べる。各項目の中（vrf-tenant-a のハイフン等）では折り返さない */
const segs = (items: unknown[], sep: string) =>
  items.map((x, i) => <span key={i}>{i > 0 && sep}<span className="prop-seg">{String(x)}</span></span>)

/** 通り道 (transport_link): 種類と id。LAG とトンネルは両端の id を ↔ で結ぶ */
function transport(val: unknown): ReactNode {
  const tp = transportParts(val as TransportLink)
  if (!tp) return JSON.stringify(val)
  return <><code>{tp.kind}</code> {segs(tp.ids, ' ↔ ')}</>
}

/**
 * 一覧の 1 件の補足。項目名つきの値を ' · ' で並べる。description は文なので、別の行に出す。
 * id は出さない (ほとんどが「機器の id + 機器上の名前」の規約どおりで、名前から見当がつく。id は見出しにだけ出す)
 */
function notesOf(items: unknown[], description?: unknown): ReactNode {
  const all = items.filter(Boolean)
  return <>
    {all.length > 0 && <span className="prop-note">{segs(all, ' · ')}</span>}
    {!!description && <span className="prop-note">{String(description)}</span>}
  </>
}

/** LAG 1 件: 1 行目に機器上の名前 (なければ id) とメンバー、補足に id・束ね方・min_links・ES、description */
function lagSummary(o: Obj): ReactNode {
  const lacp = isObj(o.lacp) ? o.lacp : undefined
  const items = [
    lacp?.mode && (lacp.mode === 'static' ? 'static (LACP なし)' : `LACP ${String(lacp.mode)}`),
    o.min_links != null && `min_links ${String(o.min_links)}`,
    o.ethernet_segment && `ES ${String(o.ethernet_segment)}`,
  ]
  return <><code>{String(o.name ?? o.id)}</code> {segs((o.members as unknown[] | undefined) ?? [], ', ')}
    {notesOf(items, o.description)}</>
}

/** オブジェクト 1 件を要約する。既知の形（L3 IF / VTEP）は 1 行目に名前とアドレス、2 行目に補足。ほかは key=value */
function summarize(t: Messages, key: string, o: Obj): ReactNode {
  if (key === 'lags') return lagSummary(o)
  if (key === 'l3_interfaces') {
    const addrs = [o.ip, o.ipv6].filter(Boolean).join(' ')
    // YAML でこの L3 IF に書かれていることだけを出す (attaches_to と vrf)。分類や役割など導いた値は出さない
    const at = isObj(o.attaches_to) ? Object.entries(o.attaches_to)[0] : undefined
    return <><code>{String(o.name ?? o.id)}</code> {addrs}
      {notesOf([at && `${at[0]}: ${String(at[1])}`, o.vrf && `vrf ${String(o.vrf)}`])}</>
  }
  if (key === 'bgp_sessions') {
    // ノードの BGP セッション: セッションは name を持たないので、1 行目は相手・相手の AS・eBGP / iBGP・AF。
    // 補足に id、この機器の端と VRF
    const peer = o.peer as Obj
    const afs = ((o.address_families as string[] | undefined) ?? []).map(afShort).join('+')
    const head = [peer.local_as != null && `AS${peer.local_as}`, bgpTypeLabel(o.bgp_type as string | undefined), afs].filter(Boolean)
    // 通り道は bridge・トンネルのときだけ添える (直結のリンクの id は線を見ればわかる)
    const tl = o.transport_link as TransportLink | undefined
    const via = tl?.bridge ?? tl?.tunnel?.[0]
    const items = [endLabel(o.local as Obj, t.unnumbered), o.vrf && `vrf ${String(o.vrf)}`, !peer.node && t.peerOutside,
      via && t.crossing(via)]
    return <>→ <code>{String(peer.node ?? peer.address ?? '')}</code> {segs(head, ' · ')}
      {notesOf(items)}</>
  }
  if (key === 'bridges') {
    // 箱のポートで L2 を転送する bridge (ADR-0018 D1): 名前 (なければ id)、補足に id とポート (L1 IF / LAG / ES の id)
    const ports = ((o.ports as Obj[] | undefined) ?? []).map(p => `ports ${String(p.interface ?? p.lag ?? p.ethernet_segment)}`)
    return <><code>{String(o.name ?? o.id)}</code>
      {notesOf(ports, o.description)}</>
  }
  if (key === 'attached_interfaces') {
    // 別の機器の L1 IF に載る L1 IF (vSwitch のアップリンク・VF。ADR-0030): 名前 → 載る先の IF 名と機器
    const at = isObj(o.attaches_to) ? o.attaches_to : {}
    const target = [at.interface_name ?? at.interface, at.node && `(${String(at.node)})`].filter(Boolean).join(' ')
    return <><code>{String(o.name ?? o.id)}</code> → {target}{notesOf([])}</>
  }
  if (key === 'subinterfaces') {
    // サブ IF: 名前とタグ番号、補足に id と載る IF
    return <><code>{String(o.name ?? o.id)}</code> {o.vlan_id != null && `vlan_id ${String(o.vlan_id)}`}
      {notesOf([o.parent && `parent ${String(o.parent)}`])}</>
  }
  if (key === 'tunnels') {
    // トンネル IF: id と種類・アドレス、補足に source・相手・VRF・MTU
    const items = [o.source && `source ${String(o.source)}`,
      (o.destination_interface ?? o.destination_ip) && `destination ${String(o.destination_interface ?? o.destination_ip)}`,
      o.vrf && `vrf ${String(o.vrf)}`, o.transport_vrf && `transport_vrf ${String(o.transport_vrf)}`,
      o.mtu != null && `mtu ${String(o.mtu)}`]
    return <><code>{String(o.id)}</code> {[o.type, o.ip, o.ipv6].filter(Boolean).join(' ')}
      {notesOf(items)}</>
  }
  if (key === 'vteps') {
    // VTEP は name を持たない。ネットワークの中で VTEP を表すのはアドレスなので、1 行目はアドレス (なければ id)
    const addr = o.address ?? o.address_v6
    const items = [o.source && `source ${String(o.source)}`,
      Array.isArray(o.shared_with) && t.sharedWith(o.shared_with.join(', ')),
      o.overlay_domain && `overlay_domain ${String(o.overlay_domain)}`]
    return <><code>{String(addr ?? o.id)}</code>
      {notesOf(items, o.description)}</>
  }
  return Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${isObj(v) || Array.isArray(v) ? JSON.stringify(v) : String(v)}`)
    .join(' · ')
}

/** 値の表示。オブジェクトの配列は 1 件 1 行、オブジェクト（labels 等）は key: value を 1 行ずつ */
function renderValue(t: Messages, key: string, val: unknown, lagById?: Map<string, NodeLag>): ReactNode {
  // リンクの端の LAG: 機器の lags[] から中身を引く。引けなければ id だけ
  if ((key === 'source_lag' || key === 'target_lag') && typeof val === 'string') {
    const lag = lagById?.get(val)
    return lag ? lagSummary(lag as unknown as Obj) : val
  }
  if (Array.isArray(val)) {
    if (!val.some(isObj)) return segs(val, ', ')
    return val.map((v, i) => (
      <div key={i} className="prop-item">{isObj(v) ? summarize(t, key, v) : String(v)}</div>
    ))
  }
  if (isObj(val) && key === 'transport_link') return transport(val)
  if (isObj(val) && (key === 'from' || key === 'to')) {
    // セッションの端: 機器・IF 名・アドレス・AS を 1 行に。L3 IF の id は出さない (IF 名で出す)
    const notes = [val.route_reflector_client && 'route_reflector_client'].filter(Boolean)
    return <><code>{String(val.node ?? val.address ?? '')}</code> {endLabel(val, t.unnumbered)}
      {notes.length > 0 && <span className="prop-note">{segs(notes, ' · ')}</span>}</>
  }
  if (isObj(val)) {
    return Object.entries(val).map(([k, v]) => (
      <div key={k} className="prop-item">{k}: {isObj(v) ? JSON.stringify(v) : String(v)}</div>
    ))
  }
  return String(val)
}

/** 機器の層の区分。MLNDL の YAML の区画 (layer1 / layer2 / layer3 / control_plane) に合わせる */
type LayerKey = 'l1' | 'l2' | 'l3' | 'cp'
const NODE_LAYERS: { key: LayerKey; keys: string[] }[] = [
  { key: 'l1', keys: ['labels', 'lags', 'attached_interfaces'] },
  { key: 'l2', keys: ['vlans', 'vteps', 'subinterfaces', 'bridges'] },
  { key: 'l3', keys: ['l3_interfaces', 'vrfs', 'tunnels'] },
  { key: 'cp', keys: ['local_as', 'bgp_sessions'] },
]
/** 機器の見出しの下に 1 行で並べる属性 (値だけ。キーはツールチップ) */
const NODE_HEAD_KEYS = ['role', 'device_type', 'implementation']

const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : [])
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

/** 層の 1 行要約。閉じたままで、その層に何があるかを読めるようにする (件数と、代表の名前・アドレス) */
function layerSummary(t: Messages, key: LayerKey, d: Obj): string[] {
  const out: (string | false | undefined)[] = []
  if (key === 'l1') {
    if (isObj(d.labels)) out.push(...Object.entries(d.labels).map(([k, v]) => `${k}: ${String(v)}`))
    const lags = arr(d.lags)
    if (lags.length) out.push(`LAG ${lags.length} (${lags.map(g => String(g.name ?? g.id)).join(', ')})`)
    const ai = arr(d.attached_interfaces)
    if (ai.length) out.push(t.layerAttached(ai.length))
  } else if (key === 'l2') {
    const vlans = strs(d.vlans)
    if (vlans.length) out.push(`VLAN ${vlans.length} (${vlans.join(', ')})`)
    const vteps = arr(d.vteps)
    if (vteps.length) out.push(`VTEP ${vteps.map(v => String(v.address ?? v.address_v6 ?? v.id)).join(', ')}`)
    const subifs = arr(d.subinterfaces)
    if (subifs.length) out.push(t.layerSubifs(subifs.length))
    const bridges = arr(d.bridges)
    if (bridges.length) out.push(`bridge ${bridges.length} (${bridges.map(b => String(b.name ?? b.id)).join(', ')})`)
  } else if (key === 'l3') {
    const ifs = arr(d.l3_interfaces)
    if (ifs.length) out.push(`L3 IF ${ifs.length}`)
    const vrfs = strs(d.vrfs)
    if (vrfs.length) out.push(`VRF ${vrfs.length} (${vrfs.join(', ')})`)
    const tunnels = arr(d.tunnels)
    if (tunnels.length) out.push(t.layerTunnels(tunnels.length))
  } else {
    if (d.local_as != null) out.push(`AS${String(d.local_as)}`)
    const ss = arr(d.bgp_sessions)
    if (ss.length) {
      // eBGP / iBGP ごとの本数と、相手の機器 (トポロジー外ならアドレス)
      const by = new Map<string, number>()
      ss.forEach(x => { const k = bgpTypeLabel(x.bgp_type as string | undefined); by.set(k, (by.get(k) ?? 0) + 1) })
      const peers = ss.map(x => { const p = isObj(x.peer) ? x.peer : {}; return String(p.node ?? p.address ?? '') })
      out.push([...by].map(([k, n]) => `${k} ${n}`).join(' · ') + ` → ${peers.join(', ')}`)
    }
  }
  return out.filter((x): x is string => !!x)
}

/** 開いている層。選ぶものを変えても残す (Wireshark のパケットの詳細と同じ)。ブラウザーにも覚えておく */
const OPEN_KEY = 'ndl-viz:props-open'
function loadOpen(): Set<LayerKey> {
  try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]') as LayerKey[]) } catch { return new Set() }
}

/** パネルを見出しだけに畳んでいるか。選択を外すとパネルごと消えるので、次に選んだときのために覚えておく */
const FOLD_KEY = 'ndl-viz:props-folded'
function loadFolded(): boolean {
  try { return localStorage.getItem(FOLD_KEY) === '1' } catch { return false }
}

/** キーと値の表。値の出し方は今までと同じ (renderValue) */
function PropsTable({ t, entries, lagById }: { t: Messages; entries: [string, unknown][]; lagById?: Map<string, NodeLag> }) {
  return (
    <table className="props-table">
      <tbody>
        {entries.map(([key, val]) => (
          <tr key={key}>
            <td className="prop-key">{KEY_LABEL[key] ?? key}</td>
            <td className="prop-val">{renderValue(t, key, val, lagById)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** 見出しの名前。機器は label、VLAN は番号、線は両端。ほかは id */
function titleOf(typeKey: string, data: Obj): string {
  if (typeKey === 'node') return String(data.label ?? data.id)
  if (typeKey === 'vlan') return `VLAN ${String(data.vlan_id ?? '')}`
  if (typeKey === 'routing_neighbor') {
    const end = (e: unknown) => (isObj(e) ? String(e.node ?? e.address ?? '') : '')
    return `${end(data.from)} ↔ ${end(data.to)}`
  }
  if (data.source && data.target) return `${String(data.source)} ↔ ${String(data.target)}`
  return String(data.id ?? '')
}

/** 見出しの下に添える属性 (値だけを · で並べ、キーはツールチップ)。表には重ねて出さない */
function headAttrsOf(typeKey: string, data: Obj): [string, string][] {
  const pick = (keys: string[]) => keys.filter(k => data[k] != null && data[k] !== '')
    .map(k => [k, String(data[k])] as [string, string])
  if (typeKey === 'node') return pick(NODE_HEAD_KEYS)
  if (typeKey === 'vlan') return pick(['name'])
  if (typeKey === 'link') return pick(['link_speed', 'link_role'])
  if (typeKey === 'routing_neighbor') {
    const afs = (data.address_families as string[] | undefined)?.map(afShort).join('+')
    return [
      ...(data.bgp_type ? [['bgp_type', bgpTypeLabel(data.bgp_type as string)] as [string, string]] : []),
      ...(afs ? [['address_families', afs] as [string, string]] : []),
      ...(data.bfd === true ? [['bfd', 'BFD'] as [string, string]] : []),
    ]
  }
  return []
}

export default function PropertiesPanel({ selected, lagById }: Props) {
  const t = useT()
  const [open, setOpen] = useState<Set<LayerKey>>(loadOpen)
  const toggle = (k: LayerKey) => setOpen(prev => {
    const next = new Set(prev)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...next])) } catch { /* 保存できなくても動く */ }
    return next
  })
  const [folded, setFolded] = useState(loadFolded)
  const toggleFold = () => {
    const next = !folded
    setFolded(next)
    try { localStorage.setItem(FOLD_KEY, next ? '1' : '0') } catch { /* 保存できなくても動く */ }
  }

  if (!selected) {
    return (
      <aside className="props-panel">
        <div className="panel-title">Properties</div>
        <div className="props-empty">{t.propsEmpty}</div>
      </aside>
    )
  }

  const data = selected.data as unknown as Obj
  const typeKey = String(data.type ?? 'default')
  const cls = TYPE_CLASS[typeKey] ?? 'type-default'
  const label = typeKey === 'routing_neighbor'
    ? PROTOCOL_LABEL[String(data.protocol ?? '')] ?? TYPE_LABEL[typeKey]
    : TYPE_LABEL[typeKey] ?? typeKey
  const title = titleOf(typeKey, data)
  const headAttrs = headAttrsOf(typeKey, data)
  const showId = OWN_ID_TYPES.has(typeKey) && data.id && String(data.id) !== title

  // 表に出さないもの: 見出しで示すもの (label・type・layer・見出しの属性・description・リンクの両端の機器)、
  // 値のないもの、false (書かれていない既定値)、リンクの端の L1 IF の id (IF 名で出す)。セッションの両端は from / to で出す
  const shown = new Set(headAttrs.map(([k]) => k))
  const skip = (k: string) => SKIP_KEYS.has(k) || HEAD_KEYS.has(k) || shown.has(k)
    || (typeKey === 'routing_neighbor' && ['source', 'target', 'protocol', 'address_families', 'bgp_type'].includes(k))
    || (typeKey === 'link' && ['lag_id', 'source', 'target', 'source_interface', 'target_interface'].includes(k))
    || (typeKey === 'vlan' && k === 'vlan_id')
  const entries = Object.entries(data).filter(
    ([k, v]) => !skip(k) && v !== undefined && v !== null && v !== '' && v !== false
      && !(Array.isArray(v) && v.length === 0)
  )

  // 機器は層ごとの 1 行要約にまとめる。どの層にも入らないキーは、層の後に表で出す (隠さない)
  const layered = typeKey === 'node'
    ? NODE_LAYERS.map(l => ({ ...l, rows: entries.filter(([k]) => l.keys.includes(k)) })).filter(l => l.rows.length)
    : []
  const inLayer = new Set(layered.flatMap(l => l.keys))
  const rest = entries.filter(([k]) => !inLayer.has(k))

  return (
    <aside className={`props-panel${folded ? ' is-folded' : ''}`}>
      {/* 凡例と同じく、見出しを押すと畳む。畳んでも何を選んでいるか (種類・名前・id) は残す */}
      <button type="button" className="panel-title panel-fold" aria-expanded={!folded} onClick={toggleFold}
        data-tip={folded ? t.propsUnfold : t.propsFold}>
        Properties <span className="panel-caret" aria-hidden>{folded ? '▸' : '▾'}</span>
      </button>
      <div className="element-head">
        <span className={`element-type ${cls}`}>{label}</span>
        <span className="element-title">{title}</span>
        {!!showId && <code className="element-id">{String(data.id)}</code>}
      </div>
      {!folded && <>
      {headAttrs.length > 0 && (
        <div className="element-attrs">
          {headAttrs.map(([k, v], i) => (
            <span key={k} title={k}>{i > 0 && <span className="sep"> · </span>}{v}</span>
          ))}
        </div>
      )}
      {!!data.description && <div className="element-desc">{String(data.description)}</div>}

      {layered.map(l => {
        const isOpen = open.has(l.key)
        return (
          <section key={l.key} className={`layer-row${isOpen ? ' open' : ''}`}>
            <button type="button" className="layer-head" aria-expanded={isOpen} onClick={() => toggle(l.key)}>
              <span className="layer-caret" aria-hidden>{isOpen ? '▾' : '▸'}</span>
              <span className={`layer-tag layer-${l.key}`}>{t.layerTag[l.key]}</span>
              <span className="layer-sum">{layerSummary(t, l.key, data).join(' · ')}</span>
            </button>
            {isOpen && <div className="layer-body"><PropsTable t={t} entries={l.rows} lagById={lagById} /></div>}
          </section>
        )
      })}
      {rest.length > 0 && <PropsTable t={t} entries={rest} lagById={lagById} />}
      </>}
    </aside>
  )
}
