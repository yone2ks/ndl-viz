/**
 * query — 絞り込みの語。空白で区切った語の並び (URL の ?q=)。検索欄の横に 1 語ずつ札で出す (SearchBox)
 *
 * 打って確定した語 (空白・Enter・候補を選ぶ) と、VRF のバッジ・VLAN の札やチップ・VNI のタブを押して入る語が並ぶ。
 * 打っている途中の語 (draft) はまだ札にしないが、絞り込みには加える (joinQuery)。
 * `vrf:` / `vlan:` / `vni:` で始まる語は、その VRF・VLAN・VNI で絞る語として読む。押すと入る書式で、打ってもよい。
 * 残りの語は 1 語ずつ、今までどおり名前・IP・id・labels の `key:value`・サイト・description で引く。
 * 語どうしは AND (どれにも当てはまるものを残す)。vrf / vlan / vni はそれぞれ 1 つまで (同じ種類の語は入れ替える)。
 *
 * 値は id から種類の接頭辞を外した形で書く (`vrf-tenant-a` → `vrf:tenant-a`、`vlan-100` → `vlan:100`)。
 * id そのもの (`vrf:vrf-tenant-a`) も読む。labels のキーの vrf / vlan / vni は、この 3 つとして読む
 */

export type TermKind = 'vrf' | 'vlan' | 'vni'
const TERM = /^(vrf|vlan|vni):(\S+)$/i

export interface ParsedQuery {
  /** 種類ごとの値 (書いたままの形) */
  terms: Partial<Record<TermKind, string>>
  /** 残りの語 (1 語ずつ引く検索語) */
  texts: string[]
}

export function parseQuery(q: string): ParsedQuery {
  const terms: Partial<Record<TermKind, string>> = {}
  const rest: string[] = []
  q.trim().split(/\s+/).filter(Boolean).forEach(w => {
    const m = w.match(TERM)
    if (m) terms[m[1].toLowerCase() as TermKind] = m[2]
    else rest.push(w)
  })
  return { terms, texts: rest }
}

/** 押したときに書く値: id から `<種類>-` を外す。外せなければ id のまま */
export function termValue(kind: TermKind, id: string): string {
  return id.startsWith(`${kind}-`) ? id.slice(kind.length + 1) : id
}

/** 書いた値 → id。`<種類>-<値>` か値そのものが ids にあればそれ。なければ null (何にも当たらない) */
export function resolveTerm(kind: TermKind, value: string, ids: { has(id: string): boolean }): string | null {
  const v = value.toLowerCase()
  if (ids.has(`${kind}-${v}`)) return `${kind}-${v}`
  return ids.has(v) ? v : null
}

/**
 * その種類の語を入れ替える (id が null なら外す)。語は足した順に並べる (札の順)。
 * 同じ種類の語があればその場所で入れ替え、なければ後ろに足す
 */
export function setTerm(q: string, kind: TermKind, id: string | null): string {
  const words = queryWords(q)
  const i = words.findIndex(w => w.match(TERM)?.[1].toLowerCase() === kind)
  const next = id ? `${kind}:${termValue(kind, id)}` : null
  if (i < 0) return next ? [...words, next].join(' ') : words.join(' ')
  return (next ? words.map((w, j) => (j === i ? next : w)) : words.filter((_, j) => j !== i)).join(' ')
}

/** 語の並び */
export function queryWords(q: string): string[] {
  return q.trim().split(/\s+/).filter(Boolean)
}

/** 確定した語と打っている途中の語をつなげた、絞り込みに使う文字列 */
export function joinQuery(q: string, draft: string): string {
  return [...queryWords(q), ...queryWords(draft)].join(' ')
}

/**
 * 語を足す。vrf: / vlan: / vni: の語は同じ種類の語と入れ替える。同じ語がもうあれば足さない (大文字と小文字は区別しない)
 */
export function addWord(q: string, word: string): string {
  const m = word.match(TERM)
  if (m) return setTerm(q, m[1].toLowerCase() as TermKind, m[2])
  const words = queryWords(q)
  if (words.some(w => w.toLowerCase() === word.toLowerCase())) return q
  return [...words, word].join(' ')
}

/** i 番目の語を外す */
export function removeWordAt(q: string, i: number): string {
  return queryWords(q).filter((_, j) => j !== i).join(' ')
}
