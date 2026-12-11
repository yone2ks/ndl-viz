/**
 * LinkEdge — L1 物理リンク (フローティングエッジ)
 *
 * ノード矩形の境界交点を結ぶ直線。並列リンクは法線方向にオフセット。
 * LAG はグロー帯 + IEEE ティック、速度/IF ラベルは LOD 連動。
 * 線の色は、トポロジーに link_speed があれば帯域の色 (図ごとに決める)、なければ link_role (palette.ts の linkStyle)。
 * 帯域は、線の真ん中の札 (IF の札が出ていないとき)・IF の札・線にマウスを載せたときの説明で読める。
 * リンクにフォーカスすると、同じ LAG / Ethernet Segment の組のリンクも一緒に目立たせる。
 */
import { memo, useContext, useEffect, useRef } from 'react'
import { useInternalNode, useStore, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react'
import { edgeGeometry, arcGeometry } from './edgeGeometry'
import { linkStyle, ATTACHED_DASH } from './palette'
import { useFlowCtx, LinkLabelCtx, lodOf, type Lod } from './FlowCtx'
import { ifLabelBase, PILL_SIDE } from './ifLabels'
import { useT } from '../i18n'
import type { CyEdgeData } from '../types/topology'

const lodSelector = (s: { transform: [number, number, number] }): Lod => lodOf(s.transform[2])

/**
 * 線の VLAN のチップ。マウスを載せたら、その VLAN に載せたものとして扱う (リンクの LAG の組の強調にしない)。
 * 載せたまま消えたとき (遠ざかってチップを出さなくなったとき) は、その扱いを外す。消えた要素からはマウスが離れたことが届かないので
 */
function RailChip({ vlanId, vlanNum, hue, focused, tip, onSelect }: {
  vlanId: string; vlanNum: number | string; hue: number; focused: boolean; tip: string; onSelect: () => void
}) {
  const { hoverVlan } = useFlowCtx()
  const hovered = useRef(false)
  useEffect(() => () => { if (hovered.current) hoverVlan(null) }, [hoverVlan])
  return (
    <button type="button"
      className={`vlan-rail-chip${focused ? ' is-focused' : ''}`}
      style={{ '--rail': `hsl(${hue}, 75%, 48%)` } as React.CSSProperties}
      data-tip={tip}
      onMouseEnter={() => { hovered.current = true; hoverVlan(vlanId) }}
      onMouseLeave={() => { hovered.current = false; hoverVlan(null) }}
      onClick={e => { e.stopPropagation(); onSelect() }}>
      {vlanNum}
    </button>
  )
}

/** detour: 同じ段の離れた機器どうしのリンク。間のカードを避けて上を回る弧で描く */
type LinkData = CyEdgeData & { offsetIndex: number; offsetCount: number; showLabel: boolean; detour?: boolean }

export const LinkEdge = memo(function LinkEdge({ id, source, target, data, selected }: EdgeProps) {
  const d = data as unknown as LinkData
  const sourceNode = useInternalNode(source)
  const targetNode = useInternalNode(target)
  const lod = useStore(lodSelector)
  const t = useT()
  const { hoveredId, overlays, vlanOnLink, ifIp, focusVlanId, selectVlan,
    query, matchedIds, vniFocusNodes, bundle, vrfFocusLinks, vrfFocusVlans, speedScale } = useFlowCtx()
  const labelPos = useContext(LinkLabelCtx)?.get(id)
  if (!sourceNode || !targetNode) return null

  const arc = d.detour ? arcGeometry(sourceNode, targetNode, d.offsetIndex, d.offsetCount) : null
  const geo = arc ?? edgeGeometry(sourceNode, targetNode, d.offsetIndex, d.offsetCount)
  const isLag = !!d.lag_id
  const style = linkStyle(d.link_role ?? '', isLag, speedScale, d.link_speed)
  // 載せた IF の線 (アップリンク → vmnic。mlndl ADR-0030) はケーブルではないので破線
  const { color } = style
  const dash = d.attached ? ATTACHED_DASH : style.dash

  // このリンクを通る VLAN レール（L2 overlay ON 時）。弧のリンクには並走させない（直線に沿って描くため）
  const rails = overlays.has('l2') && !arc ? (vlanOnLink.get(id) ?? []) : []
  // VLAN カードをホバー中・VNI のフォーカスで残す VLAN: その VLAN が通るリンクは残す。
  // VRF のフォーカス中は、その VRF の VLAN を選んだ VLAN と同じく光らせる
  const isHot = (vlanId: string) => hoveredId === vlanId || !!vniFocusNodes?.has(vlanId) || !!vrfFocusVlans?.has(vlanId)
  const hoveredRail = hoveredId !== null && rails.some(r => isHot(r.vlanId))
  const touches = hoveredId !== null
    && (source === hoveredId || target === hoveredId || hoveredRail)
  // 検索中は非マッチエッジを減光、マッチエッジは IF/IP を強制表示
  const searchActive = query !== ''
  const searchHit = searchActive && matchedIds.has(id)
  // LAG / Ethernet Segment の組にフォーカス中は、組のリンクだけを残す
  const inBundle = !!bundle?.links.has(id)
  // VRF のフォーカス中は、その VRF の IF が載る線と、その VRF の VLAN が通る線だけを残す
  const dim = searchActive ? !searchHit : bundle ? !inBundle
    : vrfFocusLinks ? !vrfFocusLinks.has(id)
    : (hoveredId !== null && !touches)

  // L3 overlay ON のとき IF ラベルに IP を併記
  const showIfIp = overlays.has('l3')
  const srcIp = showIfIp && d.source_if ? ifIp.get(source)?.get(d.source_if) : undefined
  const tgtIp = showIfIp && d.target_if ? ifIp.get(target)?.get(d.target_if) : undefined
  const showLabels = (lod === 'near' || lod === 'detail') && d.showLabel
  // IF 名 + IP はプログレッシブ・ディスクロージャ:
  //   detail まで拡大(数ノードのみ表示) / ノードホバーでその周辺 / エッジ選択時
  // のいずれかでのみ表示し、IF が多くても一度に見えるのは手元の数本だけにする
  const nodeHovered = hoveredId === source || hoveredId === target
  const showIf = lod === 'detail' || nodeHovered || !!selected || searchHit || inBundle
  const path = arc?.path ?? `M ${geo.sx},${geo.sy} L ${geo.tx},${geo.ty}`

  // IF ラベル位置 (端点から線に沿って内側)。札の位置はほかの札と重ならないようにまとめて決めたもの (ifLabels.ts)
  const offS = labelPos?.s ?? ifLabelBase(!!srcIp), offT = labelPos?.t ?? ifLabelBase(!!tgtIp)
  // 速度の札: 線の真ん中から線に沿って along、横に side
  const along = labelPos?.along ?? 0, side = labelPos?.side ?? PILL_SIDE
  const pill = { x: geo.mx + geo.nx * along + geo.px * side, y: geo.my + geo.ny * along + geo.py * side }
  // 弧のリンクは端点から真上に出るので、IF ラベルも真上に置く
  // 線に沿って空きがないときは、線の横にずらす (ss / ts)
  const sideS = labelPos?.ss ?? 0, sideT = labelPos?.ts ?? 0
  const ifS = arc ? { x: geo.sx, y: geo.sy - offS }
    : { x: geo.sx + geo.nx * offS + geo.px * sideS, y: geo.sy + geo.ny * offS + geo.py * sideS }
  const ifT = arc ? { x: geo.tx, y: geo.ty - offT }
    : { x: geo.tx - geo.nx * offT + geo.px * sideT, y: geo.ty - geo.ny * offT + geo.py * sideT }

  // LAG ティック (//)
  const ticks = isLag ? [-7, 7].map(off => {
    const cx = geo.mx + geo.nx * off, cy = geo.my + geo.ny * off
    const T = 8
    return { x1: cx - geo.px * T + geo.nx * 3, y1: cy - geo.py * T + geo.ny * 3,
             x2: cx + geo.px * T - geo.nx * 3, y2: cy + geo.py * T - geo.ny * 3 }
  }) : []

  return (
    <g className={`link-edge${dim ? ' is-dim' : ''}${touches ? ' is-hot' : ''}${inBundle ? ' is-bundle' : ''}${selected ? ' is-selected' : ''}`}>
      {/* LAG グロー帯。組にフォーカス中は濃くする（LAG を組まない ES の脚にも付ける） */}
      {(isLag || inBundle) && (
        <path d={path} stroke={color} strokeWidth={inBundle ? 14 : 11} strokeLinecap="round"
          opacity={inBundle ? 0.38 : 0.16} fill="none" className="lag-glow" />
      )}
      <path d={path} stroke={color} strokeWidth={inBundle ? 3.6 : touches ? 3 : 2.2}
        strokeDasharray={dash} strokeLinecap="round" fill="none"
        className="link-line" />
      {/* クリック領域 */}
      <path d={path} stroke="transparent" strokeWidth={16} fill="none"
        className="react-flow__edge-interaction"
        data-tip={t.linkTip(d.link_speed, `${source} ${d.source_if ?? ''} — ${target} ${d.target_if ?? ''}`)} />
      {ticks.map((t, i) => (
        <line key={i} {...t} stroke={color} strokeWidth={2} strokeLinecap="round" />
      ))}

      {/* ── VLAN レール: リンクに並走するビーズ（点列）。物理 = 実線/破線、
            VLAN = 点列で見分ける。フォーカス中の VLAN は実線+グローに変化 ── */}
      {rails.map((r, ri) => {
        const base = (isLag ? 11 : 8) + 5 + ri * 5.5
        const ox = geo.px * base, oy = geo.py * base
        const hot = isHot(r.vlanId)
        // VRF のフォーカス中は、ほかの VRF の VLAN を薄くする
        const railDim = (hoveredId !== null || vrfFocusVlans !== null) && !hot
        return (
          <line key={r.vlanId}
            x1={geo.sx + ox} y1={geo.sy + oy} x2={geo.tx + ox} y2={geo.ty + oy}
            stroke={`hsl(${r.hue}, 78%, 55%)`}
            strokeWidth={hot ? 5 : 3.6}
            strokeLinecap="round"
            strokeDasharray={hot ? undefined : '0.1 8'}
            className={`vlan-rail${hot ? ' is-hot' : ''}`}
            opacity={railDim ? 0.10 : 0.95} />
        )
      })}
      {/* レールの VLAN ID チップ（near 以上・中央線のみ）。
          クリックでその VLAN にフォーカス。フォーカス中は他 VLAN のチップを消す */}
      {(() => {
        const lit = (vlanId: string) => focusVlanId === vlanId || !!vrfFocusVlans?.has(vlanId)
        const chipRails = focusVlanId || vrfFocusVlans ? rails.filter(r => lit(r.vlanId) || isHot(r.vlanId)) : rails
        if (chipRails.length === 0 || !(lod === 'near' || lod === 'detail') || !d.showLabel) return null
        return (
          <EdgeLabelRenderer>
            <div className={`vlan-rail-chips${dim ? ' is-dim' : ''}`}
              style={{ transform: `translate(-50%,-50%) translate(${geo.mx - geo.px * (14 + chipRails.length * 4)}px,${geo.my - geo.py * (14 + chipRails.length * 4)}px)` }}>
              {chipRails.map(r => (
                <RailChip key={r.vlanId} vlanId={r.vlanId} vlanNum={r.vlanNum} hue={r.hue}
                  focused={lit(r.vlanId)} tip={t.vlanFocus(r.vlanNum)}
                  onSelect={() => selectVlan(focusVlanId === r.vlanId ? null : r.vlanId)} />
              ))}
            </div>
          </EdgeLabelRenderer>
        )
      })()}

      <EdgeLabelRenderer>
        {/* 真ん中の札は IF の札が出ていないときだけ。IF の札が出ているときは、端の札に帯域を添える
            (長い線を拡大すると真ん中が画面の外に出るため) */}
        {showLabels && !showIf && d.link_speed && (
          <div className={`edge-pill speed-pill${dim ? ' is-dim' : ''}`}
            style={{ transform: `translate(-50%,-50%) translate(${pill.x}px,${pill.y}px)` }}>
            {d.link_speed}
          </div>
        )}
        {showIf && d.source_if && (
          <div className={`edge-if${srcIp ? ' has-ip' : ''}${dim ? ' is-dim' : ''}`}
            style={{ transform: `translate(-50%,-50%) translate(${ifS.x}px,${ifS.y}px)` }}>
            <span className="if-name">{d.source_if}{d.link_speed && <span className="if-speed"> · {d.link_speed}</span>}</span>
            {srcIp && <span className="if-ip">{srcIp}</span>}
          </div>
        )}
        {showIf && d.target_if && (
          <div className={`edge-if${tgtIp ? ' has-ip' : ''}${dim ? ' is-dim' : ''}`}
            style={{ transform: `translate(-50%,-50%) translate(${ifT.x}px,${ifT.y}px)` }}>
            <span className="if-name">{d.target_if}{d.link_speed && <span className="if-speed"> · {d.link_speed}</span>}</span>
            {tgtIp && <span className="if-ip">{tgtIp}</span>}
          </div>
        )}
      </EdgeLabelRenderer>
    </g>
  )
})
