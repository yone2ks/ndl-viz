# ndl-viz

[![CI](https://github.com/yone2ks/ndl-viz/actions/workflows/ci.yml/badge.svg)](https://github.com/yone2ks/ndl-viz/actions/workflows/ci.yml)

[mlndl](https://github.com/yone2ks/mlndl) が出力する Cytoscape.js JSON を読み込み、ネットワークのトポロジーを描くビューワです。
物理のリンク (L1) をいつも描き、Layer 2 (VLAN・VXLAN)・Layer 3 (IF・VRF)・制御プレーン (BGP・OSPF・IS-IS) をボタンで重ねます。
ボタンは MLNDL の区画 (`layer1`・`layer2`・`layer3`・`control_plane`) に合わせています。
開いたときは Layer 2・3 を重ねた状態で、制御プレーンはボタンで足します。

表示するのは MLNDL に書かれた情報だけです。書かれていないこと (ノードの代表アドレス、セッションの underlay / overlay など) は推定して埋めません。

**デモ**: https://yone2ks.github.io/ndl-viz/?data=datacenter.json

![Layer 2・3 を重ねて開き、制御プレーンを足して ▾ のメニューを開き、機器を選んで値を見て、パネルの L3 の行を開き、もう一度押して近づく](docs/images/demo.gif)

## デモ

ブラウザで開くだけで、見本のトポロジーを触れます。

| 見本 | 内容 |
|---|---|
| [datacenter.json](https://yone2ks.github.io/ndl-viz/?data=datacenter.json) | はじめての方に。データセンター 1 つ。Spine-Leaf の EVPN-VXLAN の上に ESXi・vSwitch・VM とベアメタルが載る。VLAN 110 が VXLAN で 2 つのラックにまたがること、冗長の組の FW 2 台が同じホストに載っていること、border への 1 本のリンクに 3 つの VRF のセッションが載っていることを、層をまたいで読む。凡例の「枠」で rack・cluster・tenant を囲める |
| [enterprise.json](https://yone2ks.github.io/ndl-viz/?data=enterprise.json) | 企業網。本社のキャンパスの 3 層 (core / distribution / access) と 3 つの拠点を、専用線・事業者網 (IP-VPN・広域イーサ・インターネット VPN) でつなぎ、AWS へ閉域接続。OSPF・BGP・VRRP。ゲスト用の VRF は社内と同じ上りの上を VRF-lite でインターネットへ出る (VRF のバッジを押すと、その VRF の IF・VLAN・線に絞れる) |
| [evpn-multisite.json](https://yone2ks.github.io/ndl-viz/?data=evpn-multisite.json) | 2 拠点の DC の EVPN Multi-Site。サイトの中と DCI をオーバーレイのドメインに分け、anycast の BGW がつなぐ |

手元の JSON は、デモの画面にドロップしても開けます。ファイルはブラウザの中で読むだけで、どこにも送りません。

## 使い方

```bash
npm install
```

```bash
npm run dev
```

http://localhost:5173 を開き、JSON をドロップするか、右上の「JSON を開く」から読み込みます。
`public/` に置いた JSON は `?data=enterprise.json` のように URL で指定して開けます。

JSON は mlndl で YAML から作ります。

```bash
python -m mlndl export --format cytoscape topology.yaml > public/topology.json
```

## 画面

![Spine-Leaf の EVPN と、その上の ESXi・vSwitch・VM に Layer 2・Layer 3・制御プレーン (BGP) を重ねた画面](docs/images/overview.png)

- サイト (`labels.site`) ごとに枠を描き、事業者網 (`role: provider-network`) は拠点の上に雲で描きます。サイトの中では、同じラック (`labels.rack`) の機器を同じ段の中で隣どうしに並べます (ラックの左右の順は全部の段で同じ。spine などラックをまたいでつながる機器は真ん中に置いたまま)
- 凡例の「枠」で `labels` のほかの軸 (`cluster`・`rack`・`tenant` など) を選ぶと、値ごとに同じ色の破線の枠で囲みます。並べ方は変わりません。同じ値の機器が離れていれば、枠を分けて描きます。障害軸 (`region`・`az`・`pod`・`rack`) と `cluster` はホストの値を上に載る vSwitch・VM にも広げ、`tenant` などほかの軸は機器自身の値だけを見ます (`key:value` の検索も同じ)
- ホストに `attaches_to` で載る機器 (vSwitch・VM・コンテナ) は、ホストの下に並べます。vSwitch と線でつながる VM はその vSwitch の下に置きます (mlndl ADR-0030)。vSwitch のアップリンクは、載る vmnic のホストへの破線で描きます
- VLAN の札の VNI のタブを押すと、その VNI に参加する機器を 1 本の母線で結びます。オーバーレイのドメイン (`layer2.overlay_domains`) を書いた YAML では、ドメインごとに母線を分けます (EVPN Multi-Site なら、サイトの中の 2 本と DCI の 1 本。BGW には 2 本が下ります)
- BGP / OSPF / IS-IS はセッション 1 本を 1 本の線で描きます。通り道が事業者網の bridge やトンネルなら、線の札に「… 経由」を添えます
- 制御プレーンのボタンの ▾ で、出すプロトコル・BGP の AF・線を出す範囲 (すべて / 選んだ機器だけ) を選べます。最初は BGP だけを出し、選んだものはブラウザに覚えておきます
- 機器・リンク・セッションを選ぶと、右のパネルに MLNDL の値が出ます。機器は L1・L2・L3・制御プレーンの層ごとに 1 行の要約で出し、押した層だけ開きます (開いた層は、ほかの機器を選んでも開いたまま)
- 機器のカードを押すと隣の機器まで、VLAN の札を押すと札とポートを持つ機器まで画面に入れます。選んだカード・札をもう一度押すと近づいて中身を読める大きさにし、さらに押すと戻ります。ダブルクリックも同じように切り替わります
- IP・ホスト名・VLAN・VRF・サイトで検索できます。IP は L3 IF のほか、VTEP・トンネル・トポロジー外の BGP の相手のアドレスでも引けます。ほかに当たるものがなければ `description` (回線 ID など) も見ます。`cluster:prod` のように `key:value` と書くと、機器の `labels` で引き、当たった機器を全部画面に入れます (障害軸と `cluster` は、そこに `attaches_to` で載る vSwitch・VM なども含めます)。value を空にすると、その key を持つ機器すべてです。検索欄に入ると `labels` のキーと値を候補に出し (↑↓ と Enter でも選べます)、欄の右に当たった数を出します。検索語は URL の `?q=` に残るので、そのまま人に渡せます。表示は日本語と英語を切り替えられます
- 今見ているもの (機器・VLAN・VNI・VRF・リンク・検索のどれか 1 つ) は、新しく選ぶと入れ替わります。検索欄の横の札に出て、× で外せます。選んだものは URL の `?focus=` に残ります (`?focus=vrf:vrf-guest`、VNI のタブは `?focus=vlan:vlan-100/vni-50001`)。開くとそれを選んだ画面になります。

![機器を選び、パネルで L1・L2・L3・制御プレーンの要約を見て、L3 の行を開いた画面](docs/images/properties.png)

## 開発

```bash
npm run build
```

```bash
npm run lint
```

`main` に入ると、GitHub Actions (`.github/workflows/pages.yml`) がビルドしたものをデモ (GitHub Pages) に出します。

## ライセンス

MIT License (`LICENSE`)
