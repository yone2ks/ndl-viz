/**
 * FlowCtx — ノード/エッジコンポーネントが共有する表示状態
 */
import { createContext, useContext } from 'react'
import type { OverlayKey, CyNodeData } from '../types/topology'
import type { VlanRail, VlanEndpoint, LinkBundle } from './layout'
import type { CpView } from './session'
import type { LinkLabelPos } from './ifLabels'
import type { SpeedScale } from './palette'

export type Lod = 'far' | 'mid' | 'near' | 'detail'

export const lodOf = (zoom: number): Lod =>
  zoom < 0.4 ? 'far' : zoom < 0.85 ? 'mid' : zoom < 1.8 ? 'near' : 'detail'

export interface FlowCtxValue {
  overlays: Set<OverlayKey>
  hoveredId: string | null
  setHoveredId: (id: string | null) => void
  /** VLAN のチップにマウスを載せたとき、その VLAN に載せたものとして扱う (null で外す)。リンクのホバーは外す */
  hoverVlan: (id: string | null) => void
  adjacency: Map<string, Set<string>>
  vniByVlan: Map<string, CyNodeData[]>
  vniById: Map<string, CyNodeData>
  /** vlan id → VLAN（札を出さない、ポートのない VLAN も）*/
  vlanById: Map<string, CyNodeData>
  /** vlan id → (端点のノード id → VLAN の端点。ADR-0013 D7) */
  vlanEndpoints: Map<string, Map<string, VlanEndpoint[]>>
  vtepNodes: Map<string, string[]>
  vtepAddress: Map<string, string>
  /** オーバーレイのドメインの id → 名前 (なければ id。mlndl ADR-0029) */
  overlayDomainLabel: Map<string, string>
  vlanOnLink: Map<string, VlanRail[]>
  /** node id → (IF 名 → IP)。リンク端点の IP 表示用 */
  ifIp: Map<string, Map<string, string>>
  /** vlan id → メンバー機器の SVI 一覧 */
  sviByVlan: Map<string, { node: string; label: string; ip: string }[]>
  /** vlan id → 色相（SVI チップ・レールの色対応） */
  vlanHue: Map<string, number>
  /** VLAN の札 / チップのクリックによる永続フォーカス */
  focusVlanId: string | null
  /** VLAN を選ぶ (null で外す)。VLAN の札を押したときと同じものを選び、ほかの選択を外してパネルに VLAN を出す。画面は動かさない */
  selectVlan: (id: string | null) => void
  /** VNI タブのクリックによるフォーカス。その VNI が載る VTEP 間にトンネルを描く */
  focusVniId: string | null
  /** VLAN の札の中の VNI のタブを選ぶ (null でタブを外し、VLAN の選択に戻る) */
  selectVni: (vlanId: string, vni: string | null) => void
  /** VNI のフォーカスで残すノード（VTEP を終端する機器、VLAN とそのポートを持つ機器・端点）。フォーカスなしなら null */
  vniFocusNodes: Set<string> | null
  /** VRF のバッジ / VLAN カードの VRF を押したときのフォーカス */
  focusVrf: string | null
  /** VRF を選ぶ (null で外す)。その VRF の機器・VLAN を残し、パネルに VRF の中身を出す */
  selectVrf: (vrf: string | null) => void
  /** VRF のフォーカスで残すノード（その VRF の機器と VLAN、VLAN のポートを持つ機器・端点）。フォーカスなしなら null */
  vrfFocusNodes: Set<string> | null
  /**
   * VRF のフォーカスで残す線: その VRF の L3 IF が載る線 (L1 IF・LAG・サブ IF の載る先の id で突き合わせる) と、
   * その VRF の VLAN が通る線。フォーカスなしなら null
   */
  vrfFocusLinks: Set<string> | null
  /**
   * VRF のフォーカスで、選んだ VLAN と同じ見え方にする VLAN (SVI がその VRF にある VLAN)。
   * 線の VLAN を実線で光らせ、チップ・札・SVI・端点を選んだ VLAN と同じに出す。フォーカスなしなら null
   */
  vrfFocusVlans: Set<string> | null
  /** 選んだ VRF の L3VNI。VRF のフォーカス中はそのトンネルを描き、VTEP のバッジを光らせる。なければ null */
  vrfL3vni: CyNodeData | null
  /** 検索クエリ（IP/ホスト名/VLAN/VRF）。空なら検索なし */
  query: string
  /** クエリにマッチしたノード/VLAN/エッジの id 集合 */
  matchedIds: Set<string>
  /** フォーカス中のリンク (ホバーか選択) が入る LAG / Ethernet Segment の組。なければ null */
  bundle: LinkBundle | null
  /** 制御プレーンのボタンの ▾ で選んだもの (出すプロトコル・隠す AF・線を出す範囲) */
  cp: CpView
  /** L1 リンクの帯域の色 (図ごとに決める。palette.ts の speedScale)。link_speed が 1 本もなければ null で、色は link_role を表す */
  speedScale: SpeedScale | null
  /** 押して選んだ機器。制御プレーンの範囲が「選んだ機器だけ」のとき、この機器のセッションを出す */
  focusNodeId: string | null
  /** もう一度押して近づいたカード (機器か VLAN の札)。もう一度押すと周りを見る画面に戻る */
  closeId: string | null
}

export const FlowCtx = createContext<FlowCtxValue | null>(null)

export function useFlowCtx(): FlowCtxValue {
  const ctx = useContext(FlowCtx)
  if (!ctx) throw new Error('useFlowCtx must be used within FlowCtx.Provider')
  return ctx
}

/**
 * L1 リンクの札 (IF 名と速度) の位置 (ifLabels.ts)。機器を動かすたびに変わるので FlowCtx と分け、
 * 読むのは LinkEdge だけにする (機器のカードを描き直さない)
 */
export const LinkLabelCtx = createContext<Map<string, LinkLabelPos> | null>(null)
