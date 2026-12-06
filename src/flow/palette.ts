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

/** L1 リンクの見た目。LAG > link_role の順で決める */
export function linkStyle(role: string, isLag: boolean): LineStyle {
  if (isLag) return { color: EDGE_COLOR.lag, width: 2.2 }
  switch (role) {
    case 'underlay':   return { color: EDGE_COLOR.underlay, width: 2.2 }
    case 'peer-link':  return { color: EDGE_COLOR.peerlink, dash: '8 5', width: 2.2 }
    case 'management': return { color: EDGE_COLOR.management, dash: '2 5', width: 2.2 }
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
