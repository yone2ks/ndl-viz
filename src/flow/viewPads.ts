/** 画面を合わせるときに、図の周りにあける余白 (px) */
export interface Pads { top: number; right: number; bottom: number; left: number }

/** 何も重なっていない辺の余白 */
const EDGE = 70
/** 凡例・プロパティの枠と図のあいだ */
const GAP = 16
/** 下の端がここより上なら (畳んだ凡例や枠)、横ではなく上をあける */
const LOW = 100
/** 凡例と枠のあいだにこれだけの幅がなければ、横に並べず、その下に図を置く */
const MIN_WIDTH = 320
/** 凡例と枠の下にこれだけの高さがなければ、重なるのはあきらめて画面いっぱいに図を置く */
const MIN_HEIGHT = 200

/**
 * 左上の凡例と右上のプロパティの枠を測り、図が隠れない余白を決める。
 * @param root React Flow の要素
 * @param withPanel プロパティの枠が開いている (または、これから開く) か
 * @param bottom 下の余白。VLAN の札の下に開くカードのように、下を多くあけたいときに渡す
 */
export function viewPads(root: HTMLElement | null, withPanel: boolean, bottom = EDGE): Pads {
  const pads: Pads = { top: EDGE, right: EDGE, bottom, left: EDGE }
  if (!root) return pads
  const width = root.clientWidth, height = root.clientHeight
  let below = 0
  const put = (side: 'left' | 'right', room: number, boxBottom: number) => {
    below = Math.max(below, boxBottom)
    if (boxBottom <= LOW) pads.top = Math.max(pads.top, boxBottom + GAP)
    else pads[side] = room + GAP
  }
  // 枠は開くときに横へ動くので、動きの影響を受けない offset で測る
  const legend = root.querySelector<HTMLElement>('.flow-legend')
  if (legend) put('left', legend.offsetLeft + legend.offsetWidth, legend.offsetTop + legend.offsetHeight)
  const panel = withPanel ? document.querySelector<HTMLElement>('.props-panel') : null
  if (panel) put('right', width - panel.offsetLeft, panel.offsetTop + panel.offsetHeight)

  if (width - pads.left - pads.right >= MIN_WIDTH) return pads
  const narrow: Pads = { top: below + GAP, right: GAP, bottom: Math.min(bottom, 2 * EDGE), left: GAP }
  if (height - narrow.top - narrow.bottom >= MIN_HEIGHT) return narrow
  return { ...narrow, top: GAP }
}

/** React Flow の fitView に渡す形 */
export function fitPadding({ top, right, bottom, left }: Pads) {
  return { top: `${top}px`, right: `${right}px`, bottom: `${bottom}px`, left: `${left}px` } as const
}
