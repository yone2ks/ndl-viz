/**
 * labels (mlndl ADR-0009) の軸の扱い。枠を描く軸の候補と、載る機器への値の広げ方
 *
 * 軸名の分類は mlndl の docs/label-vocabulary.md (informative) に従う。
 * - 障害軸 (site・region・az・pod・rack) と cluster は、ホストの値を attaches_to で載る機器 (vSwitch・VM・コンテナ) に広げる。
 *   VM はホストのラックや AZ で動き、VM のクラスタはホストで決まる (cluster はホストに書き、VM には書かない)
 * - それ以外の軸 (tenant・env など) は広げない。1 台のホストに別のテナントの VM が載ることがあるので、機器自身の値だけを見る
 * 機器自身に値があれば、広げた値より機器自身の値を使う
 */
import type { TopologyData, CyNodeData, CyEdgeData } from '../types/topology'

/** ホストの値を載る機器に広げる軸 */
export const INHERITED_LABEL_KEYS: ReadonlySet<string> = new Set(['site', 'region', 'az', 'pod', 'rack', 'cluster'])

/** 枠の軸の候補に先に並べる推奨の軸名 (大きい物理の範囲から、次に管理軸)。site はサイトの枠でいつも描くので含めない */
const RECOMMENDED_ORDER = ['region', 'az', 'pod', 'rack', 'cluster', 'tenant', 'env', 'stage', 'owner', 'cost-center']

const devicesOf = (data: TopologyData) => data.nodes.map(n => n.data as CyNodeData).filter(d => d.type === 'node')

/** 載る先 → attaches_to で載る機器 */
function ridersOf(data: TopologyData): Map<string, string[]> {
  const riders = new Map<string, string[]>()
  data.edges.forEach(e => {
    const ed = e.data as unknown as CyEdgeData
    if (ed.type !== 'attaches_to') return
    if (!riders.has(ed.target)) riders.set(ed.target, [])
    riders.get(ed.target)!.push(ed.source)
  })
  return riders
}

/**
 * 機器 id → その軸の値。own は機器自身に書かれた値だけ、all は載る機器に広げた値も含めたもの
 * (広げない軸では own と同じ)
 */
export function labelValues(data: TopologyData, key: string): { own: Map<string, string>; all: Map<string, string> } {
  const own = new Map<string, string>()
  devicesOf(data).forEach(d => { const v = d.labels?.[key]; if (v != null) own.set(d.id, v) })
  const all = new Map(own)
  if (!INHERITED_LABEL_KEYS.has(key)) return { own, all }
  const riders = ridersOf(data)
  const stack = [...own.keys()]
  while (stack.length) {
    const host = stack.pop()!
    ;(riders.get(host) ?? []).forEach(r => {
      if (all.has(r)) return
      all.set(r, all.get(host)!)
      stack.push(r)
    })
  }
  return { own, all }
}

/** 枠の軸の候補: 機器の labels にあるキー (site を除く)。推奨の軸名を先に、ほかは名前の順 */
export function frameAxisKeys(data: TopologyData): string[] {
  const keys = new Set<string>()
  devicesOf(data).forEach(d => Object.keys(d.labels ?? {}).forEach(k => keys.add(k)))
  keys.delete('site')
  const rank = (k: string) => { const i = RECOMMENDED_ORDER.indexOf(k); return i < 0 ? RECOMMENDED_ORDER.length : i }
  return [...keys].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/** 枠の色 (値ごと)。サイトの枠 (青紫) と Ethernet Segment の枠 (琥珀) と見分けられる色から順に使う */
const FRAME_COLORS = ['#14b8a6', '#ec4899', '#8b5cf6', '#0ea5e9', '#84cc16', '#f97316', '#64748b', '#e11d48']
export const frameColor = (i: number): string => FRAME_COLORS[i % FRAME_COLORS.length]
