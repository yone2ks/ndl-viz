/**
 * palette.ts — v2 デザイントークン (role 色・エッジ色)
 */

export interface RoleStyle { accent: string; glyph: string; label: string }

export const ROLE_STYLE: Record<string, RoleStyle> = {
  spine:          { accent: '#60A5FA', glyph: 'switch-l3', label: 'Spine' },
  core:           { accent: '#A78BFA', glyph: 'switch-l3', label: 'Core' },
  distribution:   { accent: '#FBBF24', glyph: 'switch-l3', label: 'Distribution' },
  access:         { accent: '#2DD4BF', glyph: 'switch-l2', label: 'Access' },
  aggregation:    { accent: '#FBBF24', glyph: 'switch-l3', label: 'Aggregation' },
  leaf:           { accent: '#34D399', glyph: 'switch-l2', label: 'Leaf' },
  border:         { accent: '#FB923C', glyph: 'router',    label: 'Border' },
  server:         { accent: '#94A3B8', glyph: 'server',    label: 'Server' },
  firewall:       { accent: '#F87171', glyph: 'firewall',  label: 'Firewall' },
  'load-balancer':{ accent: '#FB923C', glyph: 'lb',        label: 'LB' },
  hypervisor:     { accent: '#22D3EE', glyph: 'hypervisor',label: 'Hypervisor' },
  management:     { accent: '#9CA3AF', glyph: 'mgmt',      label: 'Mgmt' },
  // 事業者網の箱 (ADR-0017 D3)。DeviceNode は雲で描く
  'provider-network': { accent: '#38BDF8', glyph: 'node',  label: 'Provider Network' },
}

/** 事業者網の箱の role (ADR-0017 D3)。配置では拠点の上の列に置き、雲で描く */
export const PROVIDER_NETWORK = 'provider-network'
export const ROLE_DEFAULT: RoleStyle = { accent: '#7C8CF8', glyph: 'node', label: 'Node' }

/** 文字列から決まる色相。同じ文字列は同じ色になる */
function hueOf(s: string): number {
  let h = 0
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % 360
}

/**
 * role の見た目。role は自由文字列 (ADR-0003) なので、語彙にない値も書かれたとおりに出して色で見分ける。
 * 語彙にない値のアイコンは既定のまま（語彙の role との違いはアイコンで分かる）。未指定は既定の見た目
 */
export function roleStyle(role?: string): RoleStyle {
  if (!role) return ROLE_DEFAULT
  if (Object.hasOwn(ROLE_STYLE, role)) return ROLE_STYLE[role]
  return { accent: `hsl(${hueOf(role)}, 65%, 60%)`, glyph: ROLE_DEFAULT.glyph, label: role }
}

export const EDGE_COLOR = {
  underlay:   '#3B82F6',
  peerlink:   '#F59E0B',
  access:     '#64748B',
  management: '#64748B',
  lag:        '#10B981',
  routing:    '#34D399',
  ebgp:       '#FB923C',
  ibgp:       '#A78BFA',
  vlan:       '#FBBF24',
  attach:     '#64748B',
} as const

/** 線の見た目。エッジと凡例で同じものを使う */
export interface LineStyle { color: string; dash?: string; width: number }

/**
 * link_speed (mlndl ADR-0021: `<数値><K|M|G|T>`、10 進のビット毎秒) をビット毎秒に直す。
 * 書式に合わなければ null (推測しない)
 */
export function parseSpeed(s: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)([KMGT])$/.exec(s ?? '')
  if (!m) return null
  return Number(m[1]) * { K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2] as 'K' | 'M' | 'G' | 'T']
}

/**
 * 帯域の色の並び。遅い = 寒色 → 速い = 暖色。明るさを揃え、暗いテーマでも明るいテーマでも読める 500 番台の色にする。
 * 細い線で見分けられるのはこのくらいまでなので 6 色
 */
export const SPEED_COLORS = ['#6366F1', '#0EA5E9', '#14B8A6', '#84CC16', '#F59E0B', '#F43F5E'] as const
/** 帯域の値が色より多い図で使う固定の段の上限 (その値を含む): 1G / 10G / 25G / 50G / 100G まで / それより速い */
const SPEED_TIER_MAX = [1e9, 10e9, 25e9, 50e9, 100e9, Infinity]
/** 帯域を書いていない (か書式に合わない) 線の色。色相を持たせず、どの帯域の色とも違うと分かるようにする */
export const SPEED_UNWRITTEN_COLOR = '#64748B'

/** 帯域 (ビット毎秒) → 線の色。図ごとに決める (speedScale) */
export type SpeedScale = Map<number, string>

/**
 * 図の帯域の色を決める。L1 リンクに link_speed が 1 本も書かれていなければ null (線の色は link_role を表す)。
 * 図に書かれた帯域の値を遅い順に並べ、色の並びに端から端まで均等に割り当てる (図の中で同じ色の帯域はない)。
 * 同じ帯域の別の書き方 (`1G` と `1000M`) は同じ色。値が色より多い図だけ、固定の段で色を決める (近い帯域が同じ色になる)。
 * 切り替えのボタンは置かず、書かれた値だけで決める (凡例に今の意味と値を出す)
 */
export function speedScale(links: { type?: string; link_speed?: string }[]): SpeedScale | null {
  const written = links.filter(d => d.type === 'link' && !!d.link_speed)
  if (written.length === 0) return null
  const values = [...new Set(written.map(d => parseSpeed(d.link_speed)).filter((v): v is number => v !== null))]
    .sort((a, b) => a - b)
  const n = values.length, last = SPEED_COLORS.length - 1
  const colorAt = (v: number, i: number) =>
    n > SPEED_COLORS.length ? SPEED_COLORS[SPEED_TIER_MAX.findIndex(max => v <= max)]
    : n === 1 ? SPEED_COLORS[1]
    : SPEED_COLORS[Math.round(i * last / (n - 1))]
  return new Map(values.map((v, i) => [v, colorAt(v, i)]))
}

/** 帯域の線の色。書いていない (か書式に合わない) 線は灰色 */
export function speedColor(scale: SpeedScale, speed: string | undefined): string {
  const bps = parseSpeed(speed)
  return (bps !== null && scale.get(bps)) || SPEED_UNWRITTEN_COLOR
}

/**
 * L1 リンクの見た目。
 * 色: 帯域で色を分けるとき (scale がある) は帯域の色。そうでなければ LAG > link_role の順。
 * 破線: link_role (peer-link・management) で決める。帯域で色を分けるときも残す
 */
export function linkStyle(role: string, isLag: boolean, scale: SpeedScale | null = null, speed?: string): LineStyle {
  const dash = role === 'peer-link' ? '8 5' : role === 'management' ? '2 5' : undefined
  if (scale) return { color: speedColor(scale, speed), dash, width: 2.2 }
  if (isLag) return { color: EDGE_COLOR.lag, width: 2.2 }
  switch (role) {
    case 'underlay':   return { color: EDGE_COLOR.underlay, width: 2.2 }
    case 'peer-link':  return { color: EDGE_COLOR.peerlink, dash, width: 2.2 }
    case 'management': return { color: EDGE_COLOR.management, dash, width: 2.2 }
    default:           return { color: EDGE_COLOR.access, width: 2.2 }
  }
}

/** 載せた IF の線 (アップリンクがホストの vmnic に載る。mlndl ADR-0030) の破線 */
export const ATTACHED_DASH = '7 4'

/** オーバーレイの線の見た目 */
export const OVERLAY_STYLE = {
  routing: { color: EDGE_COLOR.routing, dash: '8 4', width: 1.8 },
  ebgp:    { color: EDGE_COLOR.ebgp, width: 2.2 },
  ibgp:    { color: EDGE_COLOR.ibgp, dash: '8 4', width: 1.8 },
  vlan:    { color: EDGE_COLOR.vlan, dash: '3 5', width: 1.6 },
  attach:  { color: EDGE_COLOR.attach, dash: '5 5', width: 1.4 },
} satisfies Record<string, LineStyle>

export function vrfColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return `hsl(${h % 360}, 70%, 65%)`
}
