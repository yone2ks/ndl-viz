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
import { vrfMembers, vrfIds, type Selection } from './focus'
import { joinQuery, parseQuery, resolveTerm, setTerm, type TermKind } from './query'
import type { TopologyData, OverlayKey, CyNodeData, CyEdgeData, NodeVtep } from '../types/topology'
import './flow.css'

const nodeTypes: NodeTypes = { device: DeviceNode, vlan: VlanNode }
const edgeTypes: EdgeTypes = { link: LinkEdge, overlay: OverlayEdge }

interface Props {
  data: TopologyData
  overlays: Set<OverlayKey>
  /** 制御プレーンのボタンの ▾ で選んだもの */
  cp: CpView
  /** 確定した絞り込みの語 (検索欄の横の札。query.ts) */
  query: string
  /** 検索欄で打っている途中の語。札にはまだしないが、絞り込みには加える */
  draft: string
  /** 押したものから絞り込みを変える (VRF のバッジ・VLAN の札とチップ・VNI のタブ) */
  onQuery: (q: string) => void
  /** 押して調べているもの (focus.ts)。絞り込みとは別に持つ */
  selection: Selection | null
  onSelection: (s: Selection | null) => void
  /** プロパティのパネルに出すもの。selection から決める */
  onSelect: (el: { data: CyNodeData | CyEdgeData } | null) => void
  /** 絞り込みで残ったものの数。検索欄が空なら null */
  onMatchSummary?: (s: MatchSummary | null) => void
}

/**
 * 絞り込みで残ったものの数 (検索欄に出す)。devices は検索語で当たった機器 (VRF などで絞ったときは残った機器)、
 * riders は label の検索で当たった機器に載るので含めた機器、links は検索語で直接当たったリンク
 * (当たった機器につながるだけのリンクは数えない)
 */
export interface MatchSummary { devices: number; riders: number; vlans: number; links: number }

/** 1 語の検索語で当たったもの。fitIds があれば、その機器が全部入るように画面を合わせる */
interface TextMatch { matchedIds: Set<string>; fitIds: Set<string> | null; riders: Set<string>; linkHits: Set<string> }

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

function FlowGraphInner({ data, overlays, cp, query, draft, onQuery, selection, onSelection, onSelect, onMatchSummary }: Props) {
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
  // fitIds があれば、その機器が全部入るように画面を合わせる。なければ最初に当たった機器を真ん中にする。
  // 検索語は、絞り込みの語 (札と打っている途中の語) から vrf: / vlan: / vni: の語を除いた残り。1 語ずつ引き、語どうしは AND (query.ts)
  const full = joinQuery(query, draft)
  const parsed = useMemo(() => parseQuery(full), [full])
  const q = parsed.texts.join(' ').toLowerCase()
  const matchText = useCallback((q: string): TextMatch => {
    const ids = new Set<string>()
    const none = new Set<string>()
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
  }, [graph, data])
  // 語ごとの当たり。1 語なら今までどおり (当たった群に画面を合わせる)。2 語以上なら当たりは和で持ち、残すものは語ごとの共通部分 (scope)
  const perWord = useMemo(() => (q ? q.split(' ').map(matchText) : []), [q, matchText])
  const { matchedIds, fitIds, riders, linkHits } = useMemo<TextMatch>(() => {
    if (perWord.length === 1) return perWord[0]
    const union = (key: 'matchedIds' | 'riders' | 'linkHits') => new Set(perWord.flatMap(m => [...m[key]]))
    return { matchedIds: union('matchedIds'), fitIds: null, riders: union('riders'), linkHits: union('linkHits') }
  }, [perWord])

  // ノード位置はドラッグ可能にするためローカル state で管理
  const [nodes, setNodes] = useState<Node[]>(graph.nodes)
  const [prevGraph, setPrevGraph] = useState(graph)
  // 選んだもの (selection) のうち機器とリンク。機器は制御プレーンの「選んだ機器だけ」と、絞っていないときの隣の強調に使う
  const focusNodeId = selection?.kind === 'node' ? selection.id : null
  const focusLinkId = selection?.kind === 'link' ? selection.id : null
  // 選んだカードをもう一度押して近づいたとき、そのカードの id。もう一度押すと周りを見る画面に戻る (画面の動きなので selection とは別に持つ)
  const [closeId, setCloseId] = useState<string | null>(null)
  if (graph !== prevGraph) { setPrevGraph(graph); setNodes(graph.nodes); setCloseId(null) }
  // カードを押してから画面を動かすまでのタイマー (handleNodeClick)。ほかの選び方で選んだら取り消す
  const pendingMove = useRef<number | undefined>(undefined)
  // キャンバスから選ぶ (null で外す)。近づいた状態と、待っている画面の動きは取り消す。絞り込みは変えない
  const choose = useCallback((s: Selection | null) => {
    window.clearTimeout(pendingMove.current)
    setCloseId(null)
    onSelection(s)
  }, [onSelection])
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setNodes(ns => applyNodeChanges(changes, ns)),
    [],
  )

  const edges = useMemo<Edge[]>(() => graph.edges, [graph])

  const [hoveredId, setHoveredId] = useState<string | null>(null)
  // リンクのホバー / 選択。LAG・Ethernet Segment の組を一緒に目立たせる（ホバーを優先）
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null)
  // VLAN のチップにマウスを載せたとき: その VLAN に載せたものとして扱う (null で外す)。
  // 線のチップは描画の上ではリンクの中 (EdgeLabelRenderer の portal) にあり、React はチップに載せるとリンクにも載せたと数える。
  // そのままだとリンクの入る LAG の組の強調が VLAN の強調より勝つので、リンクのホバーは外す
  const hoverVlan = useCallback((vlanId: string | null) => { setHoveredId(vlanId); setHoveredLinkId(null) }, [])
  const bundle = (hoveredLinkId && graph.linkBundles.get(hoveredLinkId))
    || (focusLinkId && graph.linkBundles.get(focusLinkId)) || null

  // ── 絞り込み: 検索欄の vrf: / vlan: / vni: の語 (query.ts) と、残りの検索語 ──
  // 書いた値を id に直す。語がなければ null、書いてあって当たらなければ '' (何も残さない)
  const vrfIdSet = useMemo(() => vrfIds(data), [data])
  const termId = (kind: TermKind, ids: { has(id: string): boolean }): string | null => {
    const v = parsed.terms[kind]
    return v === undefined ? null : resolveTerm(kind, v, ids) ?? ''
  }
  const vrfTerm = termId('vrf', vrfIdSet)
  const vlanTerm = termId('vlan', graph.vlanById)
  const vniTerm = termId('vni', graph.vniById)
  const structured = vrfTerm !== null || vlanTerm !== null || vniTerm !== null || perWord.length > 1
  // 光らせる・開くのに使う id (当たらない語は null)
  const focusVrf = vrfTerm || null
  const focusVlanId = vlanTerm || null
  const focusVniId = vniTerm || null
  // その VLAN を持つ機器: ポートを持つ機器・端点 (札とつながるもの) と、SVI を持つ機器。
  // 機器の VLAN はポート ∪ SVI (mlndl ADR-0026)。ポートのない leaf に SVI だけ置く構成 (anycast gateway) でも、その leaf を残す
  const vlanHolders = useCallback((vlanId: string) => [
    ...(graph.adjacency.get(vlanId) ?? []),
    ...(graph.sviByVlan.get(vlanId) ?? []).map(s => s.node),
  ], [graph])
  // その VLAN が通る線
  const linksWithVlans = useCallback((vlans: Set<string>) => new Set(graph.edges
    .filter(e => (graph.vlanOnLink.get(e.id) ?? []).some(r => vlans.has(r.vlanId))).map(e => e.id)), [graph])
  // VNI に載る VLAN。L2VNI は vlans をすべて (機器によって番号の違う VLAN も同じ VNI に載る。mlndl ADR-0026)。
  // L3VNI は VRF に紐づくので、その VRF の VLAN をすべて
  const vniVlans = useMemo(() => {
    const vni = focusVniId ? graph.vniById.get(focusVniId) : undefined
    if (!vni) return null
    return vni.type === 'l3vni'
      ? graph.nodes.filter(n => n.type === 'vlan' && (n.data as unknown as CyNodeData).vrf_name === vni.vrf).map(n => n.id)
      : vni.vlans ?? []
  }, [focusVniId, graph])
  // VNI で残すもの: VTEP を終端する機器、VNI に載る VLAN とそのポートを持つ機器・端点 (ホスト)、その VLAN が通る線
  const vniScope = useMemo(() => {
    const vni = focusVniId ? graph.vniById.get(focusVniId) : undefined
    if (!vni || !vniVlans) return null
    return {
      nodes: new Set([
        ...((vni.vteps ?? []) as string[]).flatMap(v => graph.vtepNodes.get(v) ?? []),
        ...vniVlans,
        ...vniVlans.flatMap(vlanHolders),
      ]),
      links: linksWithVlans(new Set(vniVlans)),
    }
  }, [focusVniId, vniVlans, graph, linksWithVlans, vlanHolders])
  // VRF で残すもの: その VRF の機器と VLAN、VLAN のポートを持つ機器、ゲートウェイの先の端点 (focus.ts の vrfMembers)。
  // 線は、その VRF の IF が載る線とその VRF の VLAN が通る線だけ (両端の機器が VRF にあっても、ピアリンク等は残さない)
  const vrfScope = useMemo(() => {
    if (!focusVrf) return null
    const m = vrfMembers(data, focusVrf)
    return {
      ...m,
      nodes: new Set([...m.devices, ...m.endpoints, ...m.vlans, ...m.vlans.flatMap(vlanHolders)]),
      links: vrfLinks(data, focusVrf, graph),
    }
  }, [focusVrf, data, graph, vlanHolders])
  // VLAN で残すもの: 札と、ポートか SVI を持つ機器・端点、その VLAN が通る線
  const vlanScope = useMemo(() => (focusVlanId
    ? { nodes: new Set([focusVlanId, ...vlanHolders(focusVlanId)]), links: linksWithVlans(new Set([focusVlanId])) }
    : null), [focusVlanId, linksWithVlans, vlanHolders])
  // 語ごとに残すものの共通部分 (AND)。どの語もなければ null (絞っていない)。
  // VNI のタブは VLAN を VNI の範囲 (ほかの VTEP まで) に広げるので、VNI の語があれば VLAN の語では絞らない
  const scope = useMemo(() => {
    const none = { nodes: new Set<string>(), links: new Set<string>() }
    const parts: { nodes: Set<string>; links: Set<string> }[] = []
    if (vrfTerm !== null) parts.push(vrfScope ?? none)
    if (vniTerm !== null) parts.push(vniScope ?? none)
    else if (vlanTerm !== null) parts.push(vlanScope ?? none)
    // 検索語: 当たった機器・VLAN と、当たったリンク・当たった機器につながる線 (matchedIds に一緒に入っている)
    perWord.forEach(m => parts.push({ nodes: m.matchedIds, links: m.matchedIds }))
    if (!parts.length) return null
    const [first, ...rest] = parts
    const both = (key: 'nodes' | 'links') => new Set([...first[key]].filter(id => rest.every(p => p[key].has(id))))
    const nodes = both('nodes')
    // vlan: の語の札は、ほかの語に当たらなくても残す (開いた札が薄くならないように)
    if (focusVlanId) nodes.add(focusVlanId)
    return { nodes, links: both('links') }
  }, [vrfTerm, vniTerm, vlanTerm, vrfScope, vniScope, vlanScope, perWord, focusVlanId])
  // 検索語で当たったもの (金の枠・IF の強調)。ほかの語でも絞っていれば、その中に残るものだけ
  const hitIds = useMemo(() => (scope && q
    ? new Set([...matchedIds].filter(id => scope.nodes.has(id) || scope.links.has(id))) : matchedIds),
  [scope, q, matchedIds])
  // 選んだ VLAN と同じ見え方にする VLAN: VLAN の語、VRF の VLAN、VNI に載る VLAN
  const litVlans = useMemo(() => {
    const s = new Set<string>([...(focusVlanId ? [focusVlanId] : []), ...(vrfScope?.vlans ?? []), ...(vniVlans ?? [])])
    return s.size ? s : null
  }, [focusVlanId, vrfScope, vniVlans])
  // VRF の L3VNI (VRF と L3VNI は 1 対 1。validator が双方向で照合する)。トンネルを描き、VTEP のバッジを光らせる
  const vrfL3vni = useMemo(() => (focusVrf
    ? [...graph.vniById.values()].find(v => v.type === 'l3vni' && v.vrf === focusVrf) ?? null : null),
  [focusVrf, graph])

  // 検索欄に出す数。検索語だけなら当たったカードと、検索語で直接当たった L1 リンク。
  // VRF などで絞っていれば、残った機器と VLAN の札 (と、その中で検索語に当たったリンク)
  const summary = useMemo<MatchSummary | null>(() => {
    if (!full) return null
    // 載せた IF の破線 (アップリンク → vmnic) はケーブルではないので数えない
    const cable = (e: Edge) => e.type === 'link' && !(e.data as unknown as CyEdgeData).attached
    if (!structured) {
      const hitNodes = graph.nodes.filter(n => matchedIds.has(n.id))
      return {
        devices: hitNodes.filter(n => n.type === 'device' && !riders.has(n.id)).length,
        riders: riders.size,
        vlans: hitNodes.filter(n => n.type === 'vlan').length,
        links: graph.edges.filter(e => linkHits.has(e.id) && cable(e)).length,
      }
    }
    const kept = graph.nodes.filter(n => scope?.nodes.has(n.id))
    return {
      devices: kept.filter(n => n.type === 'device').length,
      riders: 0,
      vlans: kept.filter(n => n.type === 'vlan').length,
      links: graph.edges.filter(e => linkHits.has(e.id) && scope?.links.has(e.id) && cable(e)).length,
    }
  }, [full, structured, graph, matchedIds, riders, linkHits, scope])
  useEffect(() => { onMatchSummary?.(summary) }, [summary, onMatchSummary])

  // 絞り込みで残った所へ画面を動かす。凡例に隠れないよう余白をあける (パネルが開いていれば、その分も)。
  // 検索語だけなら当たった群が入るように (fitIds)、なければ最初に当たった機器を真ん中に。残ったものがなければ false
  const goToMatches = (duration: number): boolean => {
    if (structured) {
      const ids = graph.nodes.filter(n => scope?.nodes.has(n.id)).map(n => ({ id: n.id }))
      if (!ids.length) return false
      fitView({ nodes: ids, padding: selection ? FOCUS_PADDING : SEARCH_PADDING, maxZoom: FIT_VIEW.maxZoom, duration })
      return true
    }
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

  // 絞り込みの語が変わったら (打っている途中の語も)、残った所へ画面を動かす。押して絞り込みを変えたときは、押した側が動かす (skipMove)
  const skipMove = useRef(false)
  const prevQuery = useRef(full)
  useEffect(() => {
    if (prevQuery.current === full) return
    prevQuery.current = full
    if (skipMove.current) { skipMove.current = false; return }
    if (full) goToMatchesRef.current(400)
  }, [full])
  // 押して検索欄の文字列を変える。move が false なら画面を動かさない (押した所を見ているので)
  const changeQuery = useCallback((next: string, move: boolean) => {
    if (next === query) return
    skipMove.current = !move
    onQuery(next)
  }, [query, onQuery])

  // VRF のバッジ: その VRF で絞り、パネルに VRF の中身を出す。画面は VRF 全体が入るように引く。もう一度押すと外す
  const selectVrf = useCallback((vrf: string | null) => {
    changeQuery(setTerm(query, 'vrf', vrf), !!vrf)
    if (vrf) choose({ kind: 'vrf', id: vrf })
    else if (selection?.kind === 'vrf') choose(null)
  }, [changeQuery, query, choose, selection])
  // VLAN のチップ (線・機器のカード): その VLAN で絞り、パネルに VLAN を出す。画面は動かさない (チップは近づいて見ているときに押すので)。
  // もう一度押すと外す。VNI のタブはその VLAN の札の中のものなので、VLAN を替えたり外したりしたら一緒に外す
  const selectVlan = useCallback((vlanId: string | null) => {
    changeQuery(setTerm(setTerm(query, 'vni', null), 'vlan', vlanId), false)
    if (vlanId) choose({ kind: 'vlan', id: vlanId })
    else if (selection?.kind === 'vlan') choose(null)
  }, [changeQuery, query, choose, selection])
  // VLAN の札の中の VNI のタブ (null でタブを外す)。札は開いたまま、近づいた状態も保つ
  const selectVni = useCallback((_vlanId: string, vni: string | null) =>
    changeQuery(setTerm(query, 'vni', vni), false), [changeQuery, query])

  // プロパティのパネルに出すもの。selection から決める (URL の ?sel= で開いたときも同じ)。データにないものを指していれば外す
  const panel = useMemo<{ data: CyNodeData | CyEdgeData } | null | undefined>(() => {
    if (!selection) return null
    if (selection.kind === 'vrf') {
      const { vlans, devices, endpoints, l3vnis } = vrfMembers(data, selection.id)
      if (!devices.length && !vlans.length) return undefined
      // 空の一覧は出さない (L3VNI のない VRF-lite、SVI のない VRF、ゲートウェイの先に端点のない VRF)
      const summary = { id: selection.id, type: 'vrf', ...(l3vnis.length && { l3vni: l3vnis }), ...(vlans.length && { vlans }),
        nodes: devices, ...(endpoints.length && { endpoints }) }
      return { data: summary as unknown as CyNodeData }
    }
    if (selection.kind === 'link' || selection.kind === 'edge') {
      const e = graph.edges.find(x => x.id === selection.id)
      return e ? { data: e.data as unknown as CyEdgeData } : undefined
    }
    const n = graph.nodes.find(x => x.id === selection.id && x.type === (selection.kind === 'node' ? 'device' : 'vlan'))
    return n ? { data: n.data as unknown as CyNodeData } : undefined
  }, [selection, graph, data])
  useEffect(() => {
    if (panel === undefined) onSelection(null)
    else onSelect(panel)
  }, [panel, onSelection, onSelect])
  // カードの選んだ印 (React Flow の selected) を selection に合わせる。Esc で選択を外したとき、URL から選んで開いたときも揃う
  const selectedCard = selection?.kind === 'node' || selection?.kind === 'vlan' ? selection.id : null
  const shownNodes = useMemo(() => nodes.map(n => (!!n.selected !== (n.id === selectedCard)
    ? { ...n, selected: n.id === selectedCard } : n)), [nodes, selectedCard])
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
    hoveredId: hoveredId ?? focusNodeId,
    setHoveredId, hoverVlan,
    adjacency, vniByVlan: graph.vniByVlan,
    vlanEndpoints: graph.vlanEndpoints,
    vniById: graph.vniById, vlanById: graph.vlanById, vtepNodes: graph.vtepNodes, vtepAddress: graph.vtepAddress,
    overlayDomainLabel: graph.overlayDomainLabel,
    vlanOnLink: graph.vlanOnLink,
    ifIp: graph.ifIp, sviByVlan: graph.sviByVlan, vlanHue: graph.vlanHue,
    focusVlanId, selectVlan,
    focusVniId, selectVni,
    focusVrf, selectVrf, vrfL3vni,
    scopeNodes: scope?.nodes ?? null, scopeLinks: scope?.links ?? null, litVlans,
    query: q, matchedIds: hitIds, cp, focusNodeId, bundle, closeId, speedScale,
  }), [speedScale, overlays, hoveredId, hoverVlan, focusVlanId, selectVlan, focusNodeId, focusVniId, selectVni, focusVrf, selectVrf, vrfL3vni,
    scope, litVlans, graph, adjacency, q, hitIds, cp, bundle, closeId])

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
  const showAround = useCallback((node: Node, duration = FOCUS_MOVE_MS) => {
    if (node.type === 'vlan') {
      const members = new Set(graph.vlanMembers.get(node.id) ?? [])
      const around = graph.nodes.filter(n => n.id === node.id || (n.type === 'device' && members.has(n.id)))
      fitView({ nodes: around.map(n => ({ id: n.id })), padding: VLAN_FOCUS_PADDING,
        maxZoom: Math.max(getZoom(), 1.1), duration })
      return
    }
    const hosts = new Set(graph.edges
      .filter(e => (e.data as unknown as CyEdgeData).type === 'attaches_to' && e.source === node.id)
      .map(e => e.target))
    const around = graph.nodes.filter(n => n.type === 'device'
      && (n.id === node.id || (adjacency.get(node.id)?.has(n.id) && !hosts.has(n.id))))
    fitView({ nodes: around.map(n => ({ id: n.id })), padding: FOCUS_PADDING,
      maxZoom: Math.max(getZoom(), 1.1), duration })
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

  // 選んであるものへ画面を合わせる (URL の ?sel= で開いたとき)。機器と VLAN はカードを押したときと同じ所、
  // VRF はその機器と端点、線は両端の機器。選んでいなければ false
  const goToSelection = (): boolean => {
    if (!selection) return false
    if (selection.kind === 'node' || selection.kind === 'vlan') {
      const n = nodes.find(x => x.id === selection.id)
      if (n) showAround(n, 0)
      return !!n
    }
    const ids = selection.kind === 'vrf' ? (({ devices, endpoints }) => [...devices, ...endpoints])(vrfMembers(data, selection.id))
      : (() => { const e = graph.edges.find(x => x.id === selection.id); return e ? [e.source, e.target] : [] })()
    if (!ids.length) return false
    fitView({ nodes: ids.map(id => ({ id })), padding: FOCUS_PADDING, maxZoom: FIT_VIEW.maxZoom, duration: 0 })
    return true
  }
  const goToSelectionRef = useRef(goToSelection)
  useEffect(() => { goToSelectionRef.current = goToSelection })

  // graph が変わるたびにノード測定完了後に fitView を再実行。検索欄に文字があれば (URL の ?q= で開いたときなど)、残った所へ動かす。
  // なければ、選んであるものがあれば (URL の ?sel=)、そこへ動かす
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!goToMatchesRef.current(0) && !goToSelectionRef.current()) fitView({ ...FIT_VIEW, duration: 0 })
    }, 50)
    return () => clearTimeout(timer)
  }, [graph, fitView])

  // 1 回目は選んで周りを見る。選んであるカードをもう一度押すと近づき、さらに押すと周りに戻る。
  // ダブルクリックは近づくだけ (2 回目では選択も絞り込みも変えない。1 回目のクリックで選ぶ)。
  // 選ぶ (パネル・強調) のはすぐ。画面を動かすのは少し待ち、その間に 2 回目が来たら 1 回目の動きを取り消す。
  // 待たないと、ダブルクリックの 1 回目と 2 回目で引く動きと寄る動きが続けて走り、画面が揺れる (pendingMove は上で宣言)。
  // VLAN の札は、押すとその VLAN で絞る (VLAN は機器の集まりなので、VRF のバッジと同じく絞り込みにする)。機器を押しても絞り込みは変えない
  // 直前の 1 回目のクリックの前に、そのカードに近づいていたか。ダブルクリックの 2 回目で、どちらへ動くかを決める
  const beforeClick = useRef<{ id: string; wasClose: boolean } | null>(null)
  useEffect(() => () => window.clearTimeout(pendingMove.current), [])
  const handleNodeClick = useCallback((e: React.MouseEvent, node: Node) => {
    window.clearTimeout(pendingMove.current)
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
    const already = selection?.kind === (isVlan ? 'vlan' : 'node') && selection.id === node.id
    if (!already) onSelection({ kind: isVlan ? 'vlan' : 'node', id: node.id })
    // 画面はこのあと札の周りへ動かすので、絞り込みを変えたことでは動かさない
    if (isVlan && focusVlanId !== node.id) changeQuery(setTerm(setTerm(query, 'vni', null), 'vlan', node.id), false)
    const close = already && closeId !== node.id
    setCloseId(close ? node.id : null)
    pendingMove.current = window.setTimeout(() => (close ? showClose(node) : showAround(node)), CLICK_SETTLE_MS)
  }, [onSelection, selection, focusVlanId, changeQuery, query, closeId, showAround, showClose])

  const handleEdgeClick = useCallback((_e: React.MouseEvent, edge: Edge) => {
    choose({ kind: edge.type === 'link' ? 'link' : 'edge', id: edge.id })
  }, [choose])

  return (
    <FlowCtx.Provider value={ctx}>
    <LinkLabelCtx.Provider value={linkLabels}>
      <ReactFlow
        nodes={shownNodes}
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
        // 背景を押すと選択を外す。絞り込みは残す (外すのは検索欄の × か Esc)
        onPaneClick={() => choose(null)}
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
