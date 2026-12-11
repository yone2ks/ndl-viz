/**
 * FlowGraph — React Flow ベースのトポロジービューワ本体
 */
import { useMemo, useState, useCallback, useEffect, useRef } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant,
  MiniMap, Controls, useReactFlow, useStoreApi,
  applyNodeChanges,
  type Node, type Edge, type NodeChange, type NodeTypes, type EdgeTypes,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { buildFlow, type FlowGraphData } from './layout'
import { DeviceNode } from './DeviceNode'
import { VlanNode } from './VlanNode'
import { LinkEdge } from './LinkEdge'
import { OverlayEdge } from './OverlayEdge'
import { GraphOverlays } from './GraphOverlays'
import { VxlanTunnels } from './VxlanTunnels'
import { FlowLegend } from './FlowLegend'
import { FlowCtx, LinkLabelCtx, type FlowCtxValue } from './FlowCtx'
import { placeLinkLabels, nodeRects } from './ifLabels'
import { roleStyle, speedScale as speedScaleOf } from './palette'
import { l3Name } from './l3'
import { labelValues, frameAxisKeys, frameColor } from './labels'
import { edgeShown, type CpView } from './session'
import type { TopologyData, OverlayKey, CyNodeData, CyEdgeData, NodeVtep } from '../types/topology'
import './flow.css'

const nodeTypes: NodeTypes = { device: DeviceNode, vlan: VlanNode }
const edgeTypes: EdgeTypes = { link: LinkEdge, overlay: OverlayEdge }

interface Props {
  data: TopologyData
  overlays: Set<OverlayKey>
  /** 制御プレーンのボタンの ▾ で選んだもの */
  cp: CpView
  query: string
  onSelect: (el: { data: CyNodeData | CyEdgeData } | null) => void
  /** ノード・エッジ・空白を押したとき（検索の強調を外すのに使う）*/
  onCanvasClick?: () => void
  /** 検索で当たったものの数。検索語がなければ null */
  onMatchSummary?: (s: MatchSummary | null) => void
}

/**
 * 検索で当たったものの数 (検索欄に出す)。devices は検索語で当たった機器、riders は label の検索で
 * 当たった機器に載るので含めた機器、links は検索語で直接当たったリンク (当たった機器につながるだけのリンクは数えない)
 */
export interface MatchSummary { devices: number; riders: number; vlans: number; links: number }

/**
 * VRF の中身: その VRF の SVI を持つ VLAN、その VRF の L3 IF を持つ機器、その VRF の L3VNI。
 * VLAN と VRF の関係は MLNDL に直接は書かず、SVI (attaches_to: {vlan:}) の vrf から導く (エクスポーターの vrf_name)
 */
function vrfMembers(data: TopologyData, vrf: string) {
  // 図に VLAN のカードを出さない VLAN (ポートのない L3VNI の transit VLAN 等) も含めるので、図ではなく JSON から引く
  const all = data.nodes.map(n => n.data as CyNodeData)
  const vlans = all.filter(d => d.type === 'vlan' && d.vrf_name === vrf)
    .sort((a, b) => (a.vlan_id ?? 0) - (b.vlan_id ?? 0)).map(d => d.id)
  const devices = all.filter(d => d.type === 'node' && (d.vrfs ?? []).includes(vrf)).map(d => d.id)
  const l3vnis = all.filter(d => d.type === 'l3vni' && d.vrf === vrf).map(d => d.id)
  return { vlans, devices, l3vnis }
}

/**
 * VRF の中身が通る線: その VRF の L3 IF が載る線と、その VRF の VLAN が通る線。
 * L3 IF の載る先 (L1 IF・LAG、サブ IF ならその parent) を、線の端の L1 IF の id と LAG の id で突き合わせる。名前では引かない
 */
function vrfLinks(data: TopologyData, vrf: string, graph: FlowGraphData): Set<string> {
  const ifIds = new Set<string>(), lagIds = new Set<string>()
  data.nodes.forEach(n => {
    const nd = n.data as CyNodeData
    const parentOf = new Map((nd.subinterfaces ?? []).map(s => [s.id, s.parent]))
    const lags = new Set((nd.lags ?? []).map(l => l.id))
    ;(nd.l3_interfaces ?? []).forEach(e => {
      if (e.vrf !== vrf) return
      const at = e.attaches_to ?? {}
      const base = at.subinterface ? parentOf.get(at.subinterface) : at.interface ?? at.lag
      if (base) (lags.has(base) ? lagIds : ifIds).add(base)
    })
  })
  const vlans = new Set(vrfMembers(data, vrf).vlans)
  const has = (set: Set<string>, v?: string) => v !== undefined && set.has(v)
  return new Set(graph.edges.filter(e => {
    const d = e.data as unknown as CyEdgeData
    return has(ifIds, d.source_interface) || has(ifIds, d.target_interface)
      || has(lagIds, d.source_lag) || has(lagIds, d.target_lag)
      || (graph.vlanOnLink.get(e.id) ?? []).some(r => vlans.has(r.vlanId))
  }).map(e => e.id))
}

/** 枠を描く labels の軸 (凡例で選ぶ)。前に選んだものを覚えておく */
const FRAME_AXIS_KEY = 'ndl-viz.frame-axis'
function loadFrameAxis(): string | null {
  try { return localStorage.getItem(FRAME_AXIS_KEY) } catch { return null }
}
function saveFrameAxis(k: string | null): void {
  try { if (k) localStorage.setItem(FRAME_AXIS_KEY, k); else localStorage.removeItem(FRAME_AXIS_KEY) } catch { /* 保存できなくても動く */ }
}

/** 毎回同じオブジェクトを渡す（新しいオブジェクトを渡すと、fitView() に渡した nodes が描画のたびに上書きされる）*/
const FIT_VIEW = { padding: 0.22, maxZoom: 1.0 }
/** 機器を押して隣まで見せるときの余白 (px)。左は凡例、右はプロパティの枠の分をあける */
const FOCUS_PAD = { top: 70, bottom: 70, left: 170, right: 340 } as const
const FOCUS_PADDING = { top: `${FOCUS_PAD.top}px`, bottom: `${FOCUS_PAD.bottom}px`,
  left: `${FOCUS_PAD.left}px`, right: `${FOCUS_PAD.right}px` } as const
/**
 * 検索で当たった所へ画面を合わせるときの余白。左は凡例の分をあける。
 * 右はプロパティの枠が開いていないことが多いので、FOCUS_PADDING ほどあけない (狭い窓で小さくなりすぎないように)
 */
const SEARCH_PADDING = { ...FOCUS_PADDING, right: '70px' } as const
/** VLAN の札を押して、札とポートを持つ機器まで見せるときの余白。札の下に開くカードが入るよう、下を多くあける */
const VLAN_FOCUS_PADDING = { ...FOCUS_PADDING, bottom: '240px' } as const
/** 選んだカードをもう一度押して近づくときの拡大の上限 (カードの小さな文字が読める大きさ) */
const CARD_CLOSE_ZOOM = 1.6
/** クリックで画面を動かすまで待つ時間。この間に 2 回目が来たらダブルクリックとして近づくだけにする (向きの違う動きが続けて走らないように) */
const CLICK_SETTLE_MS = 300
/** カードを押して周りを見る / 近づくときの画面の動きの長さ。速いとどこへ動いたか追えない */
const FOCUS_MOVE_MS = 800

/** ノード data から検索対象テキストを連結（小文字）*/
function nodeSearchText(d: CyNodeData): string {
  // vteps は type=node なら VTEP のオブジェクト、type=l2vni / l3vni なら VTEP の id
  const vteps = (d.vteps ?? []).filter((v): v is NodeVtep => typeof v === 'object')
  const parts: (string | number | undefined)[] = [
    d.id, d.label, d.role, d.device_type, d.subnet, d.gateway, d.vrf_name, d.vlan_id, d.vni, d.local_as,
    ...(d.vrfs ?? []), ...(d.vlans ?? []),
    ...(d.l3_interfaces ?? []).flatMap(e => [l3Name(e), e.ip, e.ipv6, e.vrf, e.attaches_to?.vlan]),
    // VTEP のアドレス (共有の VTEP のアドレスは L3 IF の IP ではない。mlndl ADR-0014)
    ...vteps.flatMap(v => [v.address, v.address_v6]),
    // トンネル IF のアドレスと、トポロジー外の宛先 (mlndl ADR-0011 D6)
    ...(d.tunnels ?? []).flatMap(t => [t.ip, t.ipv6, t.destination_ip]),
    // トポロジー外の BGP の相手のアドレス (mlndl ADR-0010)
    ...(d.bgp_sessions ?? []).map(b => b.peer.address),
  ]
  return parts.filter(Boolean).join(' ').toLowerCase()
}

/** description は、ほかの検索がどれも当たらないときだけ見る (回線 ID などを引くため。mlndl ADR-0017 D4)。表示するだけでパースはしない */
const descOf = (d: { description?: string }) => (d.description ?? '').toLowerCase()

/**
 * labels の検索 (`key:value`)。key がどれかの機器の labels のキーと一致するときだけ label の検索にする
 * (IPv6 のアドレスなど、`:` を含むほかの検索を奪わないため)。value は部分一致で、空なら key を持つ機器すべて。
 * 障害軸と cluster は、ホストの値を載る機器 (vSwitch・VM・コンテナ) にも広げて引く (labels.ts。mlndl ADR-0030 D10:
 * クラスタはホストの labels に書くので、ホストで引いて上の VM まで見せる)。tenant などほかの軸は機器自身の値だけ。
 * label の検索でなければ null。direct は機器自身の値で当たった機器、all は載る機器も含めたもの
 */
function labelMatches(data: TopologyData, q: string): { direct: Set<string>; all: Set<string> } | null {
  const i = q.indexOf(':')
  if (i <= 0) return null
  const key = q.slice(0, i).trim(), value = q.slice(i + 1).trim()
  const realKey = data.nodes.map(n => n.data as CyNodeData).filter(d => d.type === 'node')
    .flatMap(d => Object.keys(d.labels ?? {})).find(k => k.toLowerCase() === key)
  if (realKey == null) return null
  const { own, all } = labelValues(data, realKey)
  const hit = (m: Map<string, string>) => new Set([...m].filter(([, v]) => v.toLowerCase().includes(value)).map(([id]) => id))
  return { direct: hit(own), all: hit(all) }
}

function FlowGraphInner({ data, overlays, cp, query, onSelect, onCanvasClick, onMatchSummary }: Props) {
  const graph = useMemo(() => buildFlow(data), [data])

  // ── labels の軸の枠 (サイトの枠のほかに、選んだ軸の値ごとに同じ色の枠で囲む)。並べ方は変えない ──
  const axisKeys = useMemo(() => frameAxisKeys(data), [data])
  const [frameAxis, setFrameAxis] = useState<string | null>(loadFrameAxis)
  const axis = frameAxis && axisKeys.includes(frameAxis) ? frameAxis : null
  const axisGroups = useMemo(() => {
    if (!axis) return []
    const { all } = labelValues(data, axis)
    const values = [...new Set(all.values())].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return values.map((value, i) => ({
      value, color: frameColor(i), ids: [...all].filter(([, v]) => v === value).map(([id]) => id),
    }))
  }, [data, axis])
  const chooseAxis = useCallback((k: string | null) => { setFrameAxis(k); saveFrameAxis(k) }, [])
  const { setCenter, getZoom, fitView, setViewport, screenToFlowPosition } = useReactFlow()
  const store = useStoreApi()

  // ── 検索マッチ ──
  // 当たる順: (1) labels の key:value (2) 機器・VLAN・リンクの値 (3) サイトの名前 (4) description。
  // 前の段で当たれば後の段は見ない (サイト名や補足の文に同じ語があっても、検索を広げすぎないため)。
  // fitIds があれば、その機器が全部入るように画面を合わせる。なければ最初に当たった機器を真ん中にする
  const q = query.trim().toLowerCase()
  const { matchedIds, fitIds, riders, linkHits } = useMemo(() => {
    const ids = new Set<string>()
    const none = new Set<string>()
    if (!q) return { matchedIds: ids, fitIds: null, riders: none, linkHits: none }
    const matchedNodes = new Set<string>()
    const withEdges = (extra: (ed: CyEdgeData) => boolean) => graph.edges.forEach(e => {
      if (extra(e.data as unknown as CyEdgeData) || matchedNodes.has(e.source) || matchedNodes.has(e.target)) ids.add(e.id)
    })
    const hit = (id: string) => { ids.add(id); matchedNodes.add(id) }

    // (1) labels の検索 (`cluster:prod` など)。当たった群が全部入るように画面を合わせる
    const byLabel = labelMatches(data, q)
    if (byLabel) {
      graph.nodes.forEach(n => { if (byLabel.all.has(n.id)) hit(n.id) })
      withEdges(() => false)
      const riders = new Set([...matchedNodes].filter(id => !byLabel.direct.has(id)))
      return { matchedIds: ids, fitIds: matchedNodes.size > 0 ? matchedNodes : null, riders, linkHits: none }
    }

    // (2) 機器・VLAN の値と、リンクの値
    graph.nodes.forEach(n => { if (nodeSearchText(n.data as unknown as CyNodeData).includes(q)) hit(n.id) })
    const edgeText = (ed: CyEdgeData) =>
      [ed.source_if, ed.target_if, ed.link_speed, ed.label, ed.lag_id, ed.source_lag, ed.target_lag, ed.ethernet_segment]
        .filter(Boolean).join(' ').toLowerCase()
    const edgeHit = graph.edges.some(e => edgeText(e.data as unknown as CyEdgeData).includes(q))
    if (matchedNodes.size > 0 || edgeHit) {
      withEdges(ed => edgeText(ed).includes(q))
      const linkHits = new Set(graph.edges.filter(e => edgeText(e.data as unknown as CyEdgeData).includes(q)).map(e => e.id))
      if (matchedNodes.size > 0) return { matchedIds: ids, fitIds: null, riders: none, linkHits }
      // リンクだけに当たったら (IF の名前など)、そのリンクの両端の機器が入るように画面を合わせる
      const ends = new Set(graph.edges.filter(e => ids.has(e.id)).flatMap(e => [e.source, e.target]))
      return { matchedIds: ids, fitIds: ends, riders: none, linkHits }
    }

    // (3) サイトの名前（labels.site）。サイトの全機器が入るように画面を合わせる
    graph.nodes.forEach(n => {
      if (graph.sites[graph.siteIdOf.get(n.id) ?? -1]?.label?.toLowerCase().includes(q)) hit(n.id)
    })
    if (matchedNodes.size > 0) {
      withEdges(() => false)
      return { matchedIds: ids, fitIds: matchedNodes, riders: none, linkHits: none }
    }

    // (4) description。リンクに当たったら、両端の機器が入るように画面を合わせる (両端の機器自体は当たりにしない)
    graph.nodes.forEach(n => { if (descOf(n.data as unknown as CyNodeData).includes(q)) hit(n.id) })
    const fit = new Set(matchedNodes)
    const linkHits = new Set<string>()
    graph.edges.forEach(e => {
      if (descOf(e.data as unknown as CyEdgeData).includes(q)) {
        ids.add(e.id); linkHits.add(e.id); fit.add(e.source); fit.add(e.target)
      }
    })
    withEdges(() => false)
    return { matchedIds: ids, fitIds: fit.size > 0 ? fit : null, riders: none, linkHits }
  }, [q, graph, data])

  // 検索欄に出す数。機器と VLAN の札は当たったカード、リンクは検索語で直接当たった L1 リンク
  const summary = useMemo<MatchSummary | null>(() => {
    if (!q) return null
    const hitNodes = graph.nodes.filter(n => matchedIds.has(n.id))
    return {
      devices: hitNodes.filter(n => n.type === 'device' && !riders.has(n.id)).length,
      riders: riders.size,
      vlans: hitNodes.filter(n => n.type === 'vlan').length,
      // 載せた IF の破線 (アップリンク → vmnic) はケーブルではないので数えない
      links: graph.edges.filter(e => linkHits.has(e.id) && e.type === 'link' && !(e.data as unknown as CyEdgeData).attached).length,
    }
  }, [q, graph, matchedIds, riders, linkHits])
  useEffect(() => { onMatchSummary?.(summary) }, [summary, onMatchSummary])

  // 当たった所へ画面を動かす。凡例に隠れないよう余白をあける。
  // 当たったものがなければ false
  const goToMatches = (duration: number): boolean => {
    const first = graph.nodes.find(n => matchedIds.has(n.id))
    if (fitIds) {
      fitView({ nodes: [...fitIds].map(id => ({ id })), padding: SEARCH_PADDING, maxZoom: FIT_VIEW.maxZoom, duration })
    } else if (first) {
      const w = first.measured?.width ?? 184, h = first.measured?.height ?? 92
      setCenter(first.position.x + w / 2, first.position.y + h / 2, { zoom: Math.max(getZoom(), 1.0), duration })
    } else {
      return false
    }
    return true
  }
  // 図を描き直したとき (URL の ?q= で開いたときなど) にも使うので、最新のものを ref に置く
  const goToMatchesRef = useRef(goToMatches)
  useEffect(() => { goToMatchesRef.current = goToMatches })

  // graph が変わるたびにノード測定完了後に fitView を再実行。検索語があれば (URL の ?q= で開いたときなど)、当たった所へ動かす
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!goToMatchesRef.current(0)) fitView({ ...FIT_VIEW, duration: 0 })
    }, 50)
    return () => clearTimeout(timer)
  }, [graph, fitView])

  // クエリ変更時、当たった所へ画面を動かす
  const [prevQ, setPrevQ] = useState(q)
  if (q !== prevQ) {
    setPrevQ(q)
    if (q) goToMatches(400)
  }

  // ノード位置はドラッグ可能にするためローカル state で管理
  const [nodes, setNodes] = useState<Node[]>(graph.nodes)
  const [prevGraph, setPrevGraph] = useState(graph)
  // 押した機器に永続フォーカス（ホバー・VLAN のフォーカスが優先）
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null)
  // VRF のバッジを押したときのフォーカス
  const [focusVrf, setFocusVrf] = useState<string | null>(null)
  // 選んだカードをもう一度押して近づいたとき、そのカードの id。もう一度押すと周りを見る画面に戻る
  const [closeId, setCloseId] = useState<string | null>(null)
  if (graph !== prevGraph) { setPrevGraph(graph); setNodes(graph.nodes); setFocusNodeId(null); setFocusVrf(null); setCloseId(null) }
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setNodes(ns => applyNodeChanges(changes, ns)),
    [],
  )

  const edges = useMemo<Edge[]>(() => graph.edges, [graph])

  const [hoveredId, setHoveredId] = useState<string | null>(null)
  // リンクのホバー / 選択。LAG・Ethernet Segment の組を一緒に目立たせる（ホバーを優先）
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null)
  const [focusLinkId, setFocusLinkId] = useState<string | null>(null)
  // VLAN のチップにマウスを載せたとき: その VLAN に載せたものとして扱う (null で外す)。
  // 線のチップは描画の上ではリンクの中 (EdgeLabelRenderer の portal) にあり、React はチップに載せるとリンクにも載せたと数える。
  // そのままだとリンクの入る LAG の組の強調が VLAN の強調より勝つので、リンクのホバーは外す
  const hoverVlan = useCallback((vlanId: string | null) => { setHoveredId(vlanId); setHoveredLinkId(null) }, [])
  const bundle = (hoveredLinkId && graph.linkBundles.get(hoveredLinkId))
    || (focusLinkId && graph.linkBundles.get(focusLinkId)) || null
  // VLAN カード選択中はその VLAN に永続フォーカス（ホバーは一時的に優先）
  const [focusVlanId, setFocusVlanId] = useState<string | null>(null)
  // カードを押してから画面を動かすまでのタイマー (handleNodeClick)。ほかの選び方で選んだら取り消す
  const pendingMove = useRef<number | undefined>(undefined)
  // VNI タブ選択中は、その VNI が載る VTEP 間のトンネルを描く
  const [focusVniId, setFocusVniId] = useState<string | null>(null)
  const vniFocusNodes = useMemo(() => {
    const vni = focusVniId ? graph.vniById.get(focusVniId) : undefined
    if (!vni) return null
    // VNI は VLAN カードから選ぶので、VLAN とそのポートを持つ機器・端点（ホスト）も残す。
    // L2VNI は載る VLAN (vlans) をすべて残す。機器によって番号の違う VLAN も同じ VNI に載る (mlndl ADR-0026)。
    // L3VNI は VRF に紐づくので、選んだ VLAN だけでなくその VRF の VLAN をすべて残す
    const vlans = vni.type === 'l3vni'
      ? graph.nodes.filter(n => n.type === 'vlan' && (n.data as unknown as CyNodeData).vrf_name === vni.vrf).map(n => n.id)
      : vni.vlans ?? []
    return new Set([
      ...((vni.vteps ?? []) as string[]).flatMap(v => graph.vtepNodes.get(v) ?? []),
      ...vlans,
      ...vlans.flatMap(v => [...(graph.adjacency.get(v) ?? [])]),
    ])
  }, [focusVniId, graph])
  // VRF のフォーカスで残すノード: その VRF の機器と VLAN、VLAN のポートを持つ機器・端点 (L3VNI のフォーカスと同じ)
  const vrfFocusNodes = useMemo(() => {
    if (!focusVrf) return null
    const { vlans, devices } = vrfMembers(data, focusVrf)
    return new Set([...devices, ...vlans, ...vlans.flatMap(v => [...(graph.adjacency.get(v) ?? [])])])
  }, [focusVrf, graph, data])
  // VRF のフォーカスで残す線。両端の機器が VRF にあっても、その VRF の IF が載らない線 (ピアリンク等) は残さない
  const vrfFocusLinks = useMemo(() => (focusVrf ? vrfLinks(data, focusVrf, graph) : null), [focusVrf, graph, data])
  // VRF の VLAN は、選んだ VLAN と同じ見え方にする
  const vrfFocusVlans = useMemo(() => (focusVrf ? new Set(vrfMembers(data, focusVrf).vlans) : null), [focusVrf, data])
  // 選んだ VRF の L3VNI (VRF と L3VNI は 1 対 1。validator が双方向で照合する)。トンネルを描き、VTEP のバッジを光らせる
  const vrfL3vni = useMemo(() => (focusVrf
    ? [...graph.vniById.values()].find(v => v.type === 'l3vni' && v.vrf === focusVrf) ?? null : null),
  [focusVrf, graph])
  // VRF を選ぶ (null で外す)。パネルにはその VRF の中身を出す
  const selectVrf = useCallback((vrf: string | null) => {
    setFocusVrf(vrf)
    setFocusVlanId(null); setFocusVniId(null); setFocusNodeId(null); setFocusLinkId(null); setCloseId(null)
    onCanvasClick?.()
    if (!vrf) { onSelect(null); return }
    const { vlans, devices, l3vnis } = vrfMembers(data, vrf)
    // 空の一覧は出さない (L3VNI のない VRF-lite、SVI のない VRF)
    const summary = { id: vrf, type: 'vrf', ...(l3vnis.length && { l3vni: l3vnis }), ...(vlans.length && { vlans }), nodes: devices }
    onSelect({ data: summary as unknown as CyNodeData })
  }, [data, onSelect, onCanvasClick])
  // VLAN を選ぶ (null で外す)。線や機器のカードの VLAN のチップから呼ぶ。VLAN の札を押したときと同じものを選び、
  // ほかの選択 (機器・リンク・VRF・VNI) を外してパネルに VLAN を出す。画面は動かさない (チップは近づいて見ているときに押すので)
  const selectVlan = useCallback((vlanId: string | null) => {
    window.clearTimeout(pendingMove.current)
    setFocusVlanId(vlanId); setFocusVrf(null); setFocusVniId(null); setFocusNodeId(null); setFocusLinkId(null); setCloseId(null)
    onCanvasClick?.()
    const vlan = vlanId ? graph.nodes.find(n => n.id === vlanId) : undefined
    onSelect(vlan ? { data: vlan.data as unknown as CyNodeData } : null)
  }, [graph, onSelect, onCanvasClick])
  // フォーカスで残す隣: L1 の隣と VLAN に、表示中のオーバーレイの線の相手を足す（線だけ残って相手が薄くならないように）
  const adjacency = useMemo(() => {
    const adj = new Map([...graph.adjacency].map(([id, set]) => [id, new Set(set)]))
    const add = (a: string, b: string) => {
      if (!adj.has(a)) adj.set(a, new Set())
      adj.get(a)!.add(b)
    }
    graph.edges.forEach(e => {
      const d = e.data as unknown as CyEdgeData
      if (edgeShown(d, overlays, cp, focusNodeId)) {
        add(e.source, e.target); add(e.target, e.source)
      }
    })
    return adj
  }, [graph, overlays, cp, focusNodeId])
  // 線の帯域の色。表示中の層によらず、トポロジー全体の L1 リンクで決める
  const speedScale = useMemo(
    () => speedScaleOf(graph.edges.map(e => e.data as unknown as CyEdgeData)), [graph])
  const ctx = useMemo<FlowCtxValue>(() => ({
    overlays,
    hoveredId: hoveredId ?? focusVlanId ?? focusNodeId,
    setHoveredId, hoverVlan,
    adjacency, vniByVlan: graph.vniByVlan,
    vlanEndpoints: graph.vlanEndpoints,
    vniById: graph.vniById, vlanById: graph.vlanById, vtepNodes: graph.vtepNodes, vtepAddress: graph.vtepAddress,
    overlayDomainLabel: graph.overlayDomainLabel,
    vlanOnLink: graph.vlanOnLink,
    ifIp: graph.ifIp, sviByVlan: graph.sviByVlan, vlanHue: graph.vlanHue,
    focusVlanId, selectVlan,
    focusVniId, setFocusVniId, vniFocusNodes,
    focusVrf, selectVrf, vrfFocusNodes, vrfFocusLinks, vrfFocusVlans, vrfL3vni,
    query: q, matchedIds, cp, focusNodeId, bundle, closeId, speedScale,
  }), [speedScale, overlays, hoveredId, hoverVlan, focusVlanId, selectVlan, focusNodeId, focusVniId, vniFocusNodes, focusVrf, selectVrf, vrfFocusNodes, vrfFocusLinks, vrfFocusVlans, vrfL3vni,
    graph, adjacency, q, matchedIds, cp, bundle, closeId])

  // L1 リンクの札 (IF 名と速度) を重ならない所に置く。IP を併記するとき (L3 の表示) は IF の札が大きいので、それで測る
  // Layer 2 を重ねたときは、線の真ん中の VLAN のチップも避ける
  const withIp = overlays.has('l3')
  const withRails = overlays.has('l2')
  const linkLabels = useMemo(() => placeLinkLabels(edges, nodeRects(nodes),
    (node, ifName) => (withIp ? graph.ifIp.get(node)?.get(ifName) : undefined),
    withRails ? id => graph.vlanOnLink.get(id)?.map(r => r.vlanNum) : undefined),
  [edges, nodes, withIp, withRails, graph])

  // 機器: 隣の機器まで画面に入れる。VM が載るホストは入れない（遠くにあることが多く、全 VM に共通で、入れると引きすぎる）。
  // VLAN の札: 札とポートを持つ機器まで画面に入れる
  const showAround = useCallback((node: Node) => {
    if (node.type === 'vlan') {
      const members = new Set(graph.vlanMembers.get(node.id) ?? [])
      const around = graph.nodes.filter(n => n.id === node.id || (n.type === 'device' && members.has(n.id)))
      fitView({ nodes: around.map(n => ({ id: n.id })), padding: VLAN_FOCUS_PADDING,
        maxZoom: Math.max(getZoom(), 1.1), duration: FOCUS_MOVE_MS })
      return
    }
    const hosts = new Set(graph.edges
      .filter(e => (e.data as unknown as CyEdgeData).type === 'attaches_to' && e.source === node.id)
      .map(e => e.target))
    const around = graph.nodes.filter(n => n.type === 'device'
      && (n.id === node.id || (adjacency.get(node.id)?.has(n.id) && !hosts.has(n.id))))
    fitView({ nodes: around.map(n => ({ id: n.id })), padding: FOCUS_PADDING,
      maxZoom: Math.max(getZoom(), 1.1), duration: FOCUS_MOVE_MS })
  }, [fitView, getZoom, graph, adjacency])

  // そのカードに近づき、凡例とプロパティの枠のあいだの真ん中に置く。VLAN の札は、選ぶと札の下に開くカード (サブネット・SVI・VNI) を読めるようにする。
  // 開いたカードはノード (札) の枠の外に描くので React Flow は大きさを知らない。描いたものを測って倍率と位置を決める
  // (fitView は倍率が上限で止まると余白を無視して画面の真ん中に置くので使わない)
  const showClose = useCallback((node: Node) => {
    const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(node.id)}"]`)
    const box = (node.type === 'vlan' ? el?.querySelector('.vlan-card') ?? el : el)?.getBoundingClientRect()
    if (!box) return
    const zoomNow = getZoom()
    // 機器のカードは、引いているときは中身を省いて低く描き、近づくと下へ伸びる。いちばん高いときの高さで場所を決める
    const w = box.width / zoomNow
    const h = Math.max(box.height / zoomNow, node.type === 'vlan' ? 0 : graph.cardHeights.get(node.id) ?? 0)
    const { width, height } = store.getState()
    const areaW = width - FOCUS_PAD.left - FOCUS_PAD.right
    const areaH = height - FOCUS_PAD.top - FOCUS_PAD.bottom
    const zoom = Math.max(zoomNow, Math.min(CARD_CLOSE_ZOOM, areaW / w, areaH / h))
    const topLeft = screenToFlowPosition({ x: box.left, y: box.top })
    setViewport({ x: FOCUS_PAD.left + areaW / 2 - (topLeft.x + w / 2) * zoom,
      y: FOCUS_PAD.top + areaH / 2 - (topLeft.y + h / 2) * zoom, zoom }, { duration: FOCUS_MOVE_MS })
  }, [getZoom, store, screenToFlowPosition, setViewport, graph])

  // 1 回目は選んで周りを見る。選んであるカードをもう一度押すと近づき、さらに押すと周りに戻る。
  // ダブルクリックも 1 回の操作として同じように切り替える (選んでいなければ近づく、近づいていれば周りに戻る)。
  // 選ぶ (パネル・強調) のはすぐ。画面を動かすのは少し待ち、その間に 2 回目が来たら 1 回目の動きを取り消す。
  // 待たないと、ダブルクリックの 1 回目と 2 回目で引く動きと寄る動きが続けて走り、画面が揺れる (pendingMove は上で宣言)
  // 直前の 1 回目のクリックの前に、そのカードに近づいていたか。ダブルクリックの 2 回目で、どちらへ動くかを決める
  const beforeClick = useRef<{ id: string; wasClose: boolean } | null>(null)
  useEffect(() => () => window.clearTimeout(pendingMove.current), [])
  const handleNodeClick = useCallback((e: React.MouseEvent, node: Node) => {
    window.clearTimeout(pendingMove.current)
    onSelect({ data: node.data as unknown as CyNodeData })
    onCanvasClick?.()
    const isVlan = node.type === 'vlan'
    // ダブルクリックの 2 回目 (detail はブラウザが数える連続クリックの回数): 1 回目の前に近づいていれば周りに戻り、そうでなければ近づく
    if (e.detail >= 2) {
      const wasClose = beforeClick.current?.id === node.id && beforeClick.current.wasClose
      setCloseId(wasClose ? null : node.id)
      if (wasClose) showAround(node)
      else showClose(node)
      return
    }
    beforeClick.current = { id: node.id, wasClose: closeId === node.id }
    const already = node.id === (isVlan ? focusVlanId : focusNodeId)
    if (!already) {
      setFocusVrf(null)
      setFocusVlanId(isVlan ? node.id : null)
      setFocusVniId(null)
      setFocusNodeId(isVlan ? null : node.id)
      setFocusLinkId(null)
    }
    const close = already && closeId !== node.id
    setCloseId(close ? node.id : null)
    pendingMove.current = window.setTimeout(() => (close ? showClose(node) : showAround(node)), CLICK_SETTLE_MS)
  }, [onSelect, onCanvasClick, focusVlanId, focusNodeId, closeId, showAround, showClose])

  const handleEdgeClick = useCallback((_e: React.MouseEvent, edge: Edge) => {
    window.clearTimeout(pendingMove.current)
    onSelect({ data: edge.data as unknown as CyEdgeData })
    onCanvasClick?.()
    setFocusVrf(null)
    setFocusVlanId(null)
    setFocusVniId(null)
    setFocusLinkId(edge.type === 'link' ? edge.id : null)
    setCloseId(null)
  }, [onSelect, onCanvasClick])

  return (
    <FlowCtx.Provider value={ctx}>
    <LinkLabelCtx.Provider value={linkLabels}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={FIT_VIEW}
        minZoom={0.12}
        maxZoom={4}
        proOptions={{ hideAttribution: true }}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onEdgeMouseEnter={(e, edge) => {
          // 線の VLAN のチップに載せたときはリンクに載せたと数えない (hoverVlan)
          if (edge.type === 'link' && !(e.target as Element).closest?.('.vlan-rail-chips')) setHoveredLinkId(edge.id)
        }}
        onEdgeMouseLeave={() => setHoveredLinkId(null)}
        onPaneClick={() => { window.clearTimeout(pendingMove.current); onSelect(null); onCanvasClick?.(); setFocusVlanId(null); setFocusVniId(null); setFocusNodeId(null); setFocusLinkId(null); setFocusVrf(null); setCloseId(null) }}
        nodesConnectable={false}
        elementsSelectable
        defaultEdgeOptions={{ type: 'link' }}
      >
        <Background variant={BackgroundVariant.Dots} gap={26} size={1.2}
          color="rgba(148,163,184,0.14)" />
        <GraphOverlays tiers={graph.tiers} sites={graph.sites} segmentFrames={graph.segmentFrames}
          siteIdOf={graph.siteIdOf} cardHeights={graph.cardHeights} graphW={graphWOf(graph.graphW)}
          axisKey={axis} axisGroups={axisGroups} />
        <VxlanTunnels />
        <FlowLegend edges={graph.edges} overlays={overlays} cp={cp}
          axisKeys={axisKeys} axis={axis} axisGroups={axisGroups} onAxis={chooseAxis} />
        <MiniMap
          pannable zoomable
          className="flow-minimap"
          nodeColor={n => roleStyle((n.data as unknown as CyNodeData | undefined)?.role).accent}
          nodeStrokeWidth={3}
          maskColor="rgba(5,8,16,0.72)"
        />
        <Controls className="flow-controls" showInteractive={false} />
      </ReactFlow>
    </LinkLabelCtx.Provider>
    </FlowCtx.Provider>
  )
}

const graphWOf = (w: number) => w

export default function FlowGraph(props: Props) {
  return (
    <ReactFlowProvider>
      <FlowGraphInner {...props} />
    </ReactFlowProvider>
  )
}
