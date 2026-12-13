/**
 * FocusChip — 今見ているもの (focus.ts) を検索欄の横に札で出す。× で外す
 *
 * 検索で見ているときは出さない (検索欄そのものが今見ているものを示し、× も検索欄にある)。
 * VRF の札は、機器のカードの VRF のバッジと同じ色にする
 */
import { useT } from '../i18n'
import { focusLabel, type Focus } from '../flow/focus'
import { vrfColor } from '../flow/palette'
import type { TopologyData } from '../types/topology'

interface Props {
  data: TopologyData | null
  focus: Focus | null
  onClear: () => void
}

export default function FocusChip({ data, focus, onClear }: Props) {
  const t = useT()
  const label = data && focus ? focusLabel(data, focus) : null
  if (!focus || !label) return null
  // VLAN は名前に「VLAN 130」を含むので、種類の語を重ねない
  const kind = label.kind === 'vlan' ? null : t.focusKind[label.kind]
  const style = focus.kind === 'vrf' ? ({ '--vrf': vrfColor(focus.id) } as React.CSSProperties) : undefined
  return (
    <span className={`focus-chip is-${label.kind}`} style={style}>
      {kind && <span className="focus-chip-kind">{kind}</span>}
      <span className="focus-chip-name">{label.name}</span>
      <button type="button" className="focus-chip-clear" onClick={onClear}
        data-tip={t.clearFocus} aria-label={t.clearFocus}>×</button>
    </span>
  )
}
