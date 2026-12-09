/**
 * ifLabels.ts — L1 リンクの札 (端の IF 名と、真ん中の速度) を、重ならない所に置く
 *
 * IF の札は線の端から線に沿って内側に置く。そのままだと、LAG のメンバーのように平行に並ぶ線や、
 * 1 台から扇形に出る線では、隣の線の札と同じ所に来て重なる。速度の札も、線が交わる所で重なる。
 * そこで全部の札をまとめて置く。
 * 1. IF の札: 重なるものは線に沿って外へずらす (端からの距離だけを変え、線からは離さない)。
 *    避けるもの: ほかの IF の札、カード。ずらせる範囲は線の半分まで (向こうの端の札と取り合わない)
 * 2. 速度の札: IF の札を置いた後に、真ん中から線に沿って、または線の反対側へずらして空いている所に置く。
 *    長い線が途中の機器の上を通るときは、そのカードも避ける。
 *    短い線で IF の札と取り合うときも、帯域が隠れないように速度の札のほうが動く
 * どちらも、空きがなければ重なりのいちばん少ない所に置く。
 *
 * 位置は札がいつ出るかによらず決める。出ていない札の場所も空けておくので、
 * ホバーや拡大で札が増えても、出ている札は動かない。
 */
import type { Edge, Node } from '@xyflow/react'
import { edgeGeometryOf, arcGeometryOf, type Rect } from './edgeGeometry'
import type { CyEdgeData } from '../types/topology'

/**
 * 札の位置 (フローの座標)。s / t は source / target の端からの IF の札の距離。
 * along / side は速度の札の位置: 線の真ん中から線に沿って along、線から横に side
 */
export interface LinkLabelPos { s: number; t: number; along: number; side: number }

/** IF の札の基本の距離。IP を併記するときは札が高いので広めに */
export const ifLabelBase = (withIp: boolean) => (withIp ? 46 : 34)
/** 速度の札の基本の位置: 線の真ん中から横に */
export const PILL_SIDE = 16

type LinkData = CyEdgeData & { offsetIndex?: number; offsetCount?: number; showLabel?: boolean; detour?: boolean }

interface Box { x1: number; y1: number; x2: number; y2: number }

// 札の大きさの見積もり (flow.css の .edge-if / .edge-pill を測った値。等幅の字の幅は 0.6em)
const IF_FONT = 8.5, PILL_FONT = 9.5
// IF 名の行には帯域を添える (` · 10G`。LinkEdge)
const ifSize = (name: string, ip?: string, speed?: string) => {
  const line = speed ? `${name} · ${speed}` : name
  return ip
    ? { w: Math.max(line.length, ip.length) * IF_FONT * 0.6 + 16, h: IF_FONT * 2.7 + 6 }
    : { w: line.length * IF_FONT * 0.6 + 10, h: IF_FONT * 1.35 + 2 }
}
const pillSize = (text: string) => ({ w: text.length * PILL_FONT * 0.6 + 21, h: PILL_FONT * 1.42 + 6 })

const GAP = 2
const STEP = 3
const boxAt = (x: number, y: number, w: number, h: number): Box =>
  ({ x1: x - w / 2 - GAP, y1: y - h / 2 - GAP, x2: x + w / 2 + GAP, y2: y + h / 2 + GAP })
const hits = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2
const rectBox = (r: Rect): Box => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h })
const count = (box: Box, others: Box[]) => others.reduce((n, b) => n + (hits(b, box) ? 1 : 0), 0)

/** 機器の矩形 (位置と測った大きさ)。測る前は描くときと同じ既定の大きさ */
export function nodeRects(nodes: Node[]): Map<string, Rect> {
  return new Map(nodes.map(n => [n.id, {
    x: n.position.x, y: n.position.y,
    w: n.measured?.width ?? n.width ?? 180, h: n.measured?.height ?? n.height ?? 80,
  }]))
}

/**
 * L1 リンクの札の位置を決める。ipOf は IP を併記するときの IF の IP (併記しないなら undefined を返す)
 */
export function placeLinkLabels(
  edges: Edge[], rects: Map<string, Rect>, ipOf: (node: string, ifName: string) => string | undefined,
): Map<string, LinkLabelPos> {
  interface IfItem {
    edge: string; end: 's' | 't'; node: string
    ex: number; ey: number; ux: number; uy: number
    w: number; h: number; base: number; max: number
  }
  interface PillItem {
    edge: string; mx: number; my: number; nx: number; ny: number; px: number; py: number
    w: number; h: number; reach: number
  }
  const ifItems: IfItem[] = []
  const pills: PillItem[] = []
  const out = new Map<string, LinkLabelPos>()
  const cards = [...rects.values()].map(rectBox)

  edges.forEach(e => {
    if (e.type !== 'link') return
    const d = e.data as unknown as LinkData
    const sr = rects.get(e.source), tr = rects.get(e.target)
    if (!sr || !tr) return
    const arc = d.detour ? arcGeometryOf(sr, tr, d.offsetIndex, d.offsetCount) : null
    const geo = arc ?? edgeGeometryOf(sr, tr, d.offsetIndex, d.offsetCount)
    const len = Math.hypot(geo.tx - geo.sx, geo.ty - geo.sy)
    out.set(e.id, { s: ifLabelBase(false), t: ifLabelBase(false), along: 0, side: PILL_SIDE })
    // 速度の札は代表の 1 本にだけ出る (LinkEdge)
    if (d.showLabel && d.link_speed) {
      const { w, h } = pillSize(d.link_speed)
      pills.push({ edge: e.id, mx: geo.mx, my: geo.my, nx: geo.nx, ny: geo.ny, px: geo.px, py: geo.py, w, h,
        reach: Math.max(0, len / 2 - 30) })
    }
    const add = (end: 's' | 't', node: string, ifName: string | undefined) => {
      if (!ifName) return
      const ip = ipOf(node, ifName)
      const { w, h } = ifSize(ifName, ip, d.link_speed)
      const base = ifLabelBase(!!ip)
      const [ex, ey] = end === 's' ? [geo.sx, geo.sy] : [geo.tx, geo.ty]
      // 弧は端から真上に置く (L1 リンクの弧は上を回る)。直線は線に沿って内側へ
      const [ux, uy] = arc ? [0, geo.py] : end === 's' ? [geo.nx, geo.ny] : [-geo.nx, -geo.ny]
      const max = arc ? base + 60 : Math.max(base, len / 2 - h / 2)
      ifItems.push({ edge: e.id, end, node, ex, ey, ux, uy, w, h, base, max })
    }
    add('s', e.source, d.source_if)
    add('t', e.target, d.target_if)
  })

  // 1. IF の札。機器ごとに、線の向きの順に置く (隣り合う線の札が順に外へずれる)。平行な線は並びの順
  const angle = (i: IfItem) => Math.atan2(i.uy, i.ux)
  ifItems.sort((a, b) => a.node.localeCompare(b.node) || angle(a) - angle(b))
  const placed: Box[] = []
  ifItems.forEach(it => {
    let best = it.base, bestHits = Infinity
    for (let dist = it.base; dist <= it.max; dist += STEP) {
      const n = count(boxAt(it.ex + it.ux * dist, it.ey + it.uy * dist, it.w, it.h), [...placed, ...cards])
      if (n < bestHits) { best = dist; bestHits = n }
      if (n === 0) break
    }
    placed.push(boxAt(it.ex + it.ux * best, it.ey + it.uy * best, it.w, it.h))
    out.get(it.edge)![it.end] = best
  })

  // 2. 速度の札。真ん中に近い所から、線の両側を順に試す
  pills.forEach(p => {
    const at = (along: number, side: number) =>
      boxAt(p.mx + p.nx * along + p.px * side, p.my + p.ny * along + p.py * side, p.w, p.h)
    let best = { along: 0, side: PILL_SIDE }, bestHits = Infinity
    search:
    for (const side of [PILL_SIDE, -PILL_SIDE, PILL_SIDE + 14, -PILL_SIDE - 14]) {
      for (let a = 0; a <= p.reach; a += STEP * 2) {
        for (const along of a === 0 ? [0] : [a, -a]) {
          const n = count(at(along, side), [...placed, ...cards])
          if (n < bestHits) { best = { along, side }; bestHits = n }
          if (n === 0) break search
        }
      }
    }
    placed.push(at(best.along, best.side))
    Object.assign(out.get(p.edge)!, best)
  })
  return out
}
