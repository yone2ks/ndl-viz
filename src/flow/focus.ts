/**
 * focus — 今見ているもの。機器・VLAN (と VNI)・VRF・リンク・セッション・検索のどれか 1 つ
 *
 * 新しく選んだら前のものと入れ替える (検索もその 1 つ。検索欄に打つと、それまでの選択を外す)。
 * キャンバスの見え方・プロパティのパネル・ヘッダーの札・URL の ?focus= は、すべてこれから決める。
 * 検索語そのものは検索欄の文字として別に持ち (URL の ?q=)、ここには「検索で見ている」ことだけを置く。
 * カーソルを載せたときの強調は一時的なものなので、ここには入れない。
 */
import type { TopologyData, CyNodeData } from '../types/topology'

export type Focus =
  /** 機器のカード */
  | { kind: 'node'; id: string }
  /** VLAN。vni は VLAN の札の中のタブで選んだ VNI (札を開いたまま、その VNI のトンネルを見る) */
  | { kind: 'vlan'; id: string; vni?: string }
  | { kind: 'vrf'; id: string }
  /** L1 のリンク (LAG・Ethernet Segment の組を残す) */
  | { kind: 'link'; id: string }
  /** L1 のリンク以外の線 (セッションなど)。パネルに出すだけで、ほかを薄くしない */
  | { kind: 'edge'; id: string }
  /** 検索語に当たったものを見ている */
  | { kind: 'search' }

/** 2 つの focus が同じものを指すか */
export function sameFocus(a: Focus | null, b: Focus | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * URL の ?focus= の値。`<kind>:<id>`、VNI を選んでいれば `vlan:<VLAN の id>/<VNI の id>`。
 * id は mlndl の id の文法 (ADR-0002 D1) で `:` も `/` も含まないので、区切りに使える。検索は ?q= で表すので書かない
 */
export function focusToParam(f: Focus | null): string | null {
  if (!f || f.kind === 'search') return null
  if (f.kind === 'vlan' && f.vni) return `vlan:${f.id}/${f.vni}`
  return `${f.kind}:${f.id}`
}

export function focusFromParam(s: string | null): Focus | null {
  const m = s?.match(/^(node|vlan|vrf|link|edge):([^/]+)(?:\/(.+))?$/)
  if (!m) return null
  const [, kind, id, vni] = m
  if (kind === 'vlan') return vni ? { kind, id, vni } : { kind, id }
  return { kind: kind as 'node' | 'vrf' | 'link' | 'edge', id }
}

/**
 * VRF の中身: その VRF の SVI を持つ VLAN、その VRF の L3 IF を持つ機器、その VRF の L3VNI。
 * VLAN と VRF の関係は MLNDL に直接は書かず、SVI (attaches_to: {vlan:}) の vrf から導く (エクスポーターの vrf_name)
 */
export function vrfMembers(data: TopologyData, vrf: string) {
  // 図に VLAN のカードを出さない VLAN (ポートのない L3VNI の transit VLAN 等) も含めるので、図ではなく JSON から引く
  const all = data.nodes.map(n => n.data as CyNodeData)
  const vlans = all.filter(d => d.type === 'vlan' && d.vrf_name === vrf)
    .sort((a, b) => (a.vlan_id ?? 0) - (b.vlan_id ?? 0)).map(d => d.id)
  const devices = all.filter(d => d.type === 'node' && (d.vrfs ?? []).includes(vrf)).map(d => d.id)
  const l3vnis = all.filter(d => d.type === 'l3vni' && d.vrf === vrf).map(d => d.id)
  return { vlans, devices, l3vnis }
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

/** ヘッダーの札に出す種類と名前。データにないものを指していれば null */
export function focusLabel(data: TopologyData, f: Focus): { kind: 'node' | 'vlan' | 'vrf' | 'link' | 'edge'; name: string } | null {
  if (f.kind === 'search') return null
  if (f.kind === 'vrf') return vrfIds(data).has(f.id) ? { kind: 'vrf', name: f.id.replace(/^vrf-/, '') } : null
  if (f.kind === 'link' || f.kind === 'edge') {
    // 載せた IF の破線 (layout.ts の attached:<id>) は JSON の edges にないので、id の形で見る
    const known = f.id.startsWith('attached:') || data.edges.some(e => e.data.id === f.id)
    return known ? { kind: f.kind, name: f.id.replace(/^attached:/, '') } : null
  }
  const d = data.nodes.map(n => n.data as CyNodeData).find(x => x.id === f.id)
  if (!d) return null
  const [title, sub] = (d.label ?? d.id).split('\n')
  if (f.kind === 'node') return { kind: 'node', name: title }
  const vni = f.vni ? data.nodes.map(n => n.data as CyNodeData).find(x => x.id === f.vni) : undefined
  const vniName = vni ? ` · ${vni.type === 'l3vni' ? 'L3VNI' : 'VNI'} ${vni.vni ?? vni.id}` : ''
  return { kind: 'vlan', name: `${title}${sub ? ` ${sub}` : ''}${vniName}` }
}
