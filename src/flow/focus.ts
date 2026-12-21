/**
 * selection — 押して調べているもの。機器・VLAN・VRF・リンク・線のどれか 1 つで、プロパティのパネルに出す
 *
 * 絞り込み (何を見ているか) は検索欄の文字列 (query.ts、URL の ?q=) で持ち、ここには入れない。
 * 選んでも絞り込みは変わらず、絞り込みを変えても選択は残る。
 * URL の ?sel= に置く。前の ?focus= も読み、VRF と VLAN はその語の絞り込みに読み替える (App.tsx)
 */
import type { TopologyData, CyNodeData, CyEdgeData } from '../types/topology'

export type Selection =
  /** 機器のカード */
  | { kind: 'node'; id: string }
  /** VLAN の札 */
  | { kind: 'vlan'; id: string }
  /** VRF (バッジから選ぶ。パネルに VRF の中身を出す) */
  | { kind: 'vrf'; id: string }
  /** L1 のリンク (LAG・Ethernet Segment の組を残す) */
  | { kind: 'link'; id: string }
  /** L1 のリンク以外の線 (セッションなど) */
  | { kind: 'edge'; id: string }

/** URL の ?sel= の値。`<kind>:<id>`。id は mlndl の id の文法 (ADR-0002 D1) で `:` を含まないので、区切りに使える */
export function selectionToParam(s: Selection | null): string | null {
  return s ? `${s.kind}:${s.id}` : null
}

/**
 * ?sel= (と前の ?focus=) の値を読む。前の ?focus= の `vlan:<id>/<VNI の id>` は VLAN と VNI を返し、呼ぶ側で絞り込みに読み替える
 */
export function selectionFromParam(s: string | null): { sel: Selection; vni?: string } | null {
  const m = s?.match(/^(node|vlan|vrf|link|edge):([^/]+)(?:\/(.+))?$/)
  if (!m) return null
  const [, kind, id, vni] = m
  return { sel: { kind: kind as Selection['kind'], id }, ...(vni && { vni }) }
}

/**
 * VRF の中身: その VRF の VLAN、その VRF の L3 IF を持つ機器、VLAN の端点の機器、その VRF の L3VNI。
 *
 * VLAN と VRF の関係は MLNDL に直接は書かないので、参照から 2 通りに導く。
 * - SVI (attaches_to: {vlan:}) の vrf (エクスポーターの vrf_name)
 * - VLAN の端点 (mlndl ADR-0013 D7。ポート → L1 リンクの対向 → 対向の L3 IF) に、その VRF の L3 IF がある。
 *   FW や VM のルーターがゲートウェイで、leaf に SVI のない VLAN (FW の内側のセグメント) をここで拾う。
 *   端点は参照で確定したもの (resolution: direct) だけを使い、タグの一致から推し量ったものは使わない
 * endpoints はそれらの VLAN の端点の機器のうち、その VRF の L3 IF を持たないもの (ゲートウェイの先の VM・サーバー)
 */
export function vrfMembers(data: TopologyData, vrf: string) {
  // 図に VLAN のカードを出さない VLAN (ポートのない L3VNI の transit VLAN 等) も含めるので、図ではなく JSON から引く
  const all = data.nodes.map(n => n.data as CyNodeData)
  const vrfIfs = new Set(all.flatMap(d => (d.l3_interfaces ?? []).filter(i => i.vrf === vrf).map(i => i.id)))
  const members = data.edges.map(e => e.data as unknown as CyEdgeData).filter(d => d.type === 'vlan_member')
  const direct = (d: CyEdgeData) => (d.endpoints ?? []).filter(p => p.resolution === 'direct')
  const viaGateway = new Set(members.filter(d => direct(d).some(p => p.l3_interface && vrfIfs.has(p.l3_interface)))
    .map(d => d.source))
  const vlans = all.filter(d => d.type === 'vlan' && (d.vrf_name === vrf || viaGateway.has(d.id)))
    .sort((a, b) => (a.vlan_id ?? 0) - (b.vlan_id ?? 0)).map(d => d.id)
  const devices = all.filter(d => d.type === 'node' && (d.vrfs ?? []).includes(vrf)).map(d => d.id)
  const inVrf = new Set(devices)
  const vlanSet = new Set(vlans)
  const endpoints = [...new Set(members.filter(d => vlanSet.has(d.source)).flatMap(d => direct(d).map(p => p.node)))]
    .filter(n => !inVrf.has(n)).sort()
  const l3vnis = all.filter(d => d.type === 'l3vni' && d.vrf === vrf).map(d => d.id)
  return { vlans, devices, endpoints, l3vnis }
}

/** VRF の一覧 (機器の vrfs と VLAN の vrf_name から集める。default VRF は vrfs に出ない) */
export function vrfIds(data: TopologyData): Set<string> {
  const ids = new Set<string>()
  data.nodes.forEach(n => {
    const d = n.data as CyNodeData
    ;(d.vrfs ?? []).forEach(v => ids.add(v))
    if (d.vrf_name) ids.add(d.vrf_name)
  })
  return ids
}
