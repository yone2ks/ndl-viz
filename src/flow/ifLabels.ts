/**
 * ifLabels.ts — L1 リンクの札 (端の IF 名と、真ん中の速度) を、重ならない所に置く
 *
 * IF の札は線の端から線に沿って内側に置く。そのままだと、LAG のメンバーのように平行に並ぶ線や、
 * 1 台から扇形に出る線では、隣の線の札と同じ所に来て重なる。速度の札も、線が交わる所で重なる。
 * そこで全部の札をまとめて置く。
 * 1. IF の札: 重なるものは線に沿って外へずらす (端からの距離だけを変え、線からは離さない)。
 *    避けるもの: ほかの IF の札、カード。ずらせる範囲はまず線の半分まで (向こうの端の札と取り合わない)。
 *    半分までに空きがなければ、向こうの端の手前まで探す (短い線に札が集まるとき。vSwitch とホストの間など)。
 *    それでも空きがなければ、線の横 (片側) に出す (短い線の両端に IP 付きの幅の広い札が並ぶとき)
 * 2. 速度の札: IF の札を置いた後に、真ん中から線に沿って、または線の反対側へずらして空いている所に置く。
 *    長い線が途中の機器の上を通るときは、そのカードも避ける。
 *    短い線で IF の札と取り合うときも、帯域が隠れないように速度の札のほうが動く
 * どちらも、空きがなければ、札のまわりの余白どうしが触れるだけで済む所 (端にいちばん近い所) に置く。
 * それもなければ、重なる面積のいちばん小さい所に置く。
 * VLAN のチップ (Layer 2 を重ねたとき、線の真ん中の横に並ぶ VLAN ID) は動かさず、どちらの札も避ける。
 *
 * 位置は札がいつ出るかによらず決める。出ていない札の場所も空けておくので、
 * ホバーや拡大で札が増えても、出ている札は動かない。
 */
import type { Edge, Node } from '@xyflow/react'
import { edgeGeometryOf, arcGeometryOf, type Rect } from './edgeGeometry'
import type { CyEdgeData } from '../types/topology'

/**
 * 札の位置 (フローの座標)。s / t は source / target の端からの IF の札の距離、ss / ts はその札を線から横にずらす量
 * (ふつうは 0)。along / side は速度の札の位置: 線の真ん中から線に沿って along、線から横に side
 */
export interface LinkLabelPos { s: number; t: number; ss: number; ts: number; along: number; side: number }

/** IF の札の基本の距離。IP を併記するときは札が高いので広めに */
export const ifLabelBase = (withIp: boolean) => (withIp ? 46 : 34)
/** 速度の札の基本の位置: 線の真ん中から横に */
export const PILL_SIDE = 16

type LinkData = CyEdgeData & { offsetIndex?: number; offsetCount?: number; showLabel?: boolean; detour?: boolean }

interface Box { x1: number; y1: number; x2: number; y2: number }

// 札の大きさの見積もり (flow.css の .edge-if / .edge-pill / .vlan-rail-chip)。
// 字の幅はブラウザーで測る (等幅の字の幅はフォントで違う。SF Mono がなければ代わりのフォントになる)。
// 測れないときは 0.6em とみなす
const IF_FONT = 8.5, PILL_FONT = 9.5
const IF_CSS = `600 ${IF_FONT}px 'SF Mono', monospace`
const PILL_CSS = `600 ${PILL_FONT}px 'SF Mono', 'JetBrains Mono', monospace`
const CHIP_CSS = `700 ${IF_FONT}px 'SF Mono', monospace`
let measureCtx: CanvasRenderingContext2D | null | undefined
const textWidth = (text: string, css: string, size: number) => {
  if (measureCtx === undefined) {
    measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  }
  if (!measureCtx) return text.length * size * 0.6
  measureCtx.font = css
  return measureCtx.measureText(text).width
}
// IF 名の行には帯域を添える (` · 10G`。LinkEdge)
const ifSize = (name: string, ip?: string, speed?: string) => {
  const line = textWidth(speed ? `${name} · ${speed}` : name, IF_CSS, IF_FONT)
  return ip
    ? { w: Math.max(line, textWidth(ip, IF_CSS, IF_FONT)) + 16, h: IF_FONT * 2.7 + 6 }
    : { w: line + 10, h: IF_FONT * 1.35 + 2 }
}
const pillSize = (text: string) => ({ w: textWidth(text, PILL_CSS, PILL_FONT) + 21, h: PILL_FONT * 1.42 + 6 })
// VLAN のチップの並び (.vlan-rail-chips。チップの間は 3px)
const railChipsSize = (nums: number[]) =>
  ({ w: nums.reduce((s, n) => s + textWidth(String(n), CHIP_CSS, IF_FONT) + 13, 0) + (nums.length - 1) * 3, h: 14 })

const GAP = 2
const STEP = 3
const boxAt = (x: number, y: number, w: number, h: number): Box =>
  ({ x1: x - w / 2 - GAP, y1: y - h / 2 - GAP, x2: x + w / 2 + GAP, y2: y + h / 2 + GAP })
/** 余白を除いた札そのもの (置いた札の箱は余白付きなので、余白を 2 つ分削って比べる) */
const shrink = (b: Box): Box => ({ x1: b.x1 + GAP * 2, y1: b.y1 + GAP * 2, x2: b.x2 - GAP * 2, y2: b.y2 - GAP * 2 })
const rectBox = (r: Rect): Box => ({ x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y + r.h })
/** ほかの札・カードと重なる面積の合計。0 なら空いている */
const overlap = (box: Box, others: Box[]) => others.reduce((sum, b) => {
  const w = Math.min(box.x2, b.x2) - Math.max(box.x1, b.x1), h = Math.min(box.y2, b.y2) - Math.max(box.y1, b.y1)
  return w > 0 && h > 0 ? sum + w * h : sum
}, 0)

/** 機器の矩形 (位置と測った大きさ)。測る前は描くときと同じ既定の大きさ */
export function nodeRects(nodes: Node[]): Map<string, Rect> {
  return new Map(nodes.map(n => [n.id, {
    x: n.position.x, y: n.position.y,
    w: n.measured?.width ?? n.width ?? 180, h: n.measured?.height ?? n.height ?? 80,
  }]))
}

/**
 * L1 リンクの札の位置を決める。ipOf は IP を併記するときの IF の IP (併記しないなら undefined を返す)。
 * railNums はリンクに載る VLAN の番号 (Layer 2 を重ねていないときは渡さない)
 */
export function placeLinkLabels(
  edges: Edge[], rects: Map<string, Rect>, ipOf: (node: string, ifName: string) => string | undefined,
  railNums?: (edgeId: string) => number[] | undefined,
): Map<string, LinkLabelPos> {
  interface IfItem {
    edge: string; end: 's' | 't'; node: string
    ex: number; ey: number; ux: number; uy: number; px: number; py: number
    w: number; h: number; base: number; max: number; far: number
  }
  interface PillItem {
    edge: string; mx: number; my: number; nx: number; ny: number; px: number; py: number
    w: number; h: number; reach: number
  }
  const ifItems: IfItem[] = []
  const pills: PillItem[] = []
  const out = new Map<string, LinkLabelPos>()
  const cards = [...rects.values()].map(rectBox)
  // 動かさないもの: VLAN のチップ。真ん中の線 (代表の 1 本) の、速度の札と反対の側に出る (LinkEdge)
  const chips: Box[] = []

  edges.forEach(e => {
    if (e.type !== 'link') return
    const d = e.data as unknown as LinkData
    const sr = rects.get(e.source), tr = rects.get(e.target)
    if (!sr || !tr) return
    const arc = d.detour ? arcGeometryOf(sr, tr, d.offsetIndex, d.offsetCount) : null
    const geo = arc ?? edgeGeometryOf(sr, tr, d.offsetIndex, d.offsetCount)
    const len = Math.hypot(geo.tx - geo.sx, geo.ty - geo.sy)
    out.set(e.id, { s: ifLabelBase(false), t: ifLabelBase(false), ss: 0, ts: 0, along: 0, side: PILL_SIDE })
    const nums = d.showLabel && !arc ? railNums?.(e.id) : undefined
    if (nums?.length) {
      const off = 14 + nums.length * 4
      const { w, h } = railChipsSize(nums)
      chips.push(boxAt(geo.mx - geo.px * off, geo.my - geo.py * off, w, h))
    }
    // 速度の札は代表の 1 本にだけ出る (LinkEdge)
    if (d.showLabel && d.link_speed) {
      const { w, h } = pillSize(d.link_speed)
      pills.push({ edge: e.id, mx: geo.mx, my: geo.my, nx: geo.nx, ny: geo.ny, px: geo.px, py: geo.py, w, h,
        reach: Math.max(0, len / 2 - 30) })
    }
    // 札の線に沿った長さの半分 (線の向きで、幅と高さのどちらが効くかが変わる)
    const reach = (w: number, h: number) => (Math.abs(geo.nx) * w + Math.abs(geo.ny) * h) / 2
    const sizeOf = (node: string, ifName: string | undefined) => {
      if (!ifName) return null
      const ip = ipOf(node, ifName)
      return { ...ifSize(ifName, ip, d.link_speed), base: ifLabelBase(!!ip) }
    }
    const sizes = { s: sizeOf(e.source, d.source_if), t: sizeOf(e.target, d.target_if) }
    const add = (end: 's' | 't', node: string) => {
      const size = sizes[end]
      if (!size) return
      const { w, h, base } = size
      const [ex, ey] = end === 's' ? [geo.sx, geo.sy] : [geo.tx, geo.ty]
      // 弧は端から真上に置く (L1 リンクの弧は上を回る)。直線は線に沿って内側へ
      const [ux, uy] = arc ? [0, geo.py] : end === 's' ? [geo.nx, geo.ny] : [-geo.nx, -geo.ny]
      const max = arc ? base + 60 : Math.max(base, len / 2 - h / 2)
      // 半分を越えるときも、向こうの端の札 (基本の位置) の手前まで
      const other = sizes[end === 's' ? 't' : 's']
      const far = arc ? max
        : Math.max(max, len - (other ? other.base + reach(other.w, other.h) : 0) - reach(w, h) - GAP * 2)
      // 弧の札は横にずらさない
      const [px, py] = arc ? [0, 0] : [geo.px, geo.py]
      ifItems.push({ edge: e.id, end, node, ex, ey, ux, uy, px, py, w, h, base, max, far })
    }
    add('s', e.source)
    add('t', e.target)
  })

  // 1. IF の札。機器ごとに、線の向きの順に置く (隣り合う線の札が順に外へずれる)。平行な線は並びの順
  const angle = (i: IfItem) => Math.atan2(i.uy, i.ux)
  ifItems.sort((a, b) => a.node.localeCompare(b.node) || angle(a) - angle(b))
  const placed: Box[] = [...chips]
  ifItems.forEach(it => {
    const obstacles = [...placed, ...cards]
    const costAt = (dist: number) => overlap(boxAt(it.ex + it.ux * dist, it.ey + it.uy * dist, it.w, it.h), obstacles)
    let best = it.base, bestCost = Infinity
    for (let dist = it.base; dist <= it.max; dist += STEP) {
      const c = costAt(dist)
      if (c < bestCost) { best = dist; bestCost = c }
      if (c === 0) break
    }
    // 半分までに空きがなければ、向こうの端の手前まで。空きが見つかったときだけ使う
    for (let dist = it.max + STEP; bestCost > 0 && dist <= it.far; dist += STEP) {
      if (costAt(dist) === 0) { best = dist; bestCost = 0 }
    }
    // それでもなければ 1px ずつ探す (札と札のあいだの狭い隙間)
    for (let dist = it.base; bestCost > 0 && dist <= it.far; dist += 1) {
      if (costAt(dist) === 0) { best = dist; bestCost = 0 }
    }
    // 線の横に出す。線から離れすぎない所 (札の横幅の半分 + 3 から 30 まで) を、線に近い順・端に近い順に探す
    let side = 0
    const sideOff = (Math.abs(it.px) * it.w + Math.abs(it.py) * it.h) / 2 + 3
    if (bestCost > 0 && !(it.px === 0 && it.py === 0)) {
      sides:
      for (let off = sideOff; off <= sideOff + 30; off += 2) {
        for (const sd of [off, -off]) {
          for (let dist = it.base; dist <= it.far; dist += 1) {
            const box = boxAt(it.ex + it.ux * dist + it.px * sd, it.ey + it.uy * dist + it.py * sd, it.w, it.h)
            if (overlap(box, obstacles) === 0) { best = dist; bestCost = 0; side = sd; break sides }
          }
        }
      }
    }
    // 空きがなければ、余白が触れるだけの所のうち端にいちばん近い所。それもなければ重なりのいちばん小さい所
    if (bestCost > 0) {
      const realAt = (dist: number) =>
        overlap(shrink(boxAt(it.ex + it.ux * dist, it.ey + it.uy * dist, it.w, it.h)), obstacles)
      let least = Infinity
      for (let dist = it.base; dist <= it.far; dist += 1) {
        const c = realAt(dist)
        if (c < least) { best = dist; least = c }
        if (c === 0) break
      }
    }
    placed.push(boxAt(it.ex + it.ux * best + it.px * side, it.ey + it.uy * best + it.py * side, it.w, it.h))
    const pos = out.get(it.edge)!
    pos[it.end] = best
    pos[it.end === 's' ? 'ss' : 'ts'] = side
  })

  // 2. 速度の札。真ん中に近い所から、線の両側を順に試す
  pills.forEach(p => {
    const at = (along: number, side: number) =>
      boxAt(p.mx + p.nx * along + p.px * side, p.my + p.ny * along + p.py * side, p.w, p.h)
    const obstacles = [...placed, ...cards]
    let best = { along: 0, side: PILL_SIDE }, bestCost = Infinity
    search:
    for (const side of [PILL_SIDE, -PILL_SIDE, PILL_SIDE + 14, -PILL_SIDE - 14]) {
      for (let a = 0; a <= p.reach; a += STEP * 2) {
        for (const along of a === 0 ? [0] : [a, -a]) {
          const c = overlap(at(along, side), obstacles)
          if (c < bestCost) { best = { along, side }; bestCost = c }
          if (c === 0) break search
        }
      }
    }
    placed.push(at(best.along, best.side))
    Object.assign(out.get(p.edge)!, best)
  })
  return out
}
