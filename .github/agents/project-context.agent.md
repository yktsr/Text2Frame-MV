---
description: "Text2Frame-MV プロジェクトの専門エージェント。コードの追加・修正・テスト・ビルドを支援する。RPGツクールMV/MZ プラグイン開発、テキスト⇄イベントコマンド変換、タグ文法の実装、VSCode拡張、テストケース追加時に使用。"
tools: [read, edit, search, execute]
---

**作業の約束(git の規律・触らないもの・検証)は root の [AGENTS.md](../../AGENTS.md)。**
エージェントが自動で読むのはあちらで、この文書は名指しされたときだけ文脈に入る。
ここは**事実と理由**だけを持つ ── 規則をこちらへ戻すと、直す所が2か所になる。

## プロジェクト概要

**Text2Frame-MV** は RPG ツクール MV/MZ 向けの開発支援ツール群です。

- **`Text2Frame.js`** … テキスト(.txt) → ツクールのイベントコマンド JSON へ取り込む(コンパイル/デプロイ)。
- **`Frame2Text.js`** … 逆変換。イベント JSON → テキスト(エクスポート/書き出し)。
- **`vscode-extension/`** … 上記をUIだけで扱う VSCode 拡張(ハイライト・補完・保存時デプロイ・一括処理・TreeView・反映前の差分確認・編集履歴・テストプレイとデバッグ等)。

テキストとデータは**双方向**に変換でき、翻訳・シナリオ編集ワークフローを支援します。

## 開発環境(重要)

- **node 20 以上が必要**(tsc / rollup / vsce 3.x の要件)。古い node では動かない。
- Windows で WSL を使う場合は、node/npm を WSL 側で動かす(Windows のシステム node が古いと tsc/rollup が動かない)。
- VSCode 拡張は **VS Code 内蔵 Node(拡張ホスト)** 上でコンパイラを `require` するため、Windows ネイティブでも動く(WSL Remote 不要)。

## ファイル構成

| パス | 役割 |
|---|---|
| `Text2Frame.js` | テキスト→JSON コンパイラ本体。ツクールのプラグインとしても動作。`module.exports = { compile, applyThreeWayMerge, applyMergePull, applyTextFile, applyCommandsToData, commandsEqual, resolveStrategy, readBaseText, saveBaseText, deriveBaseId, baseIdForTarget, baseDirForTextDir, getMessageDefaults, restoreAuthoredLines, parseFrontMatter }` |
| `Frame2Text.js` | JSON→テキスト。`module.exports = { decompile, VERSION, baseDirForTextDir, enumerateTargets, indexTexts, outPathFor, defaultFileName, pullTargetToText, renderFrontMatter, buildPullText, writeBackToGame }`。取り出しは merge 既定(内部で `Text2Frame.applyMergePull` を lazy require) |
| `Text2Frame.{cjs.js,es.mjs,umd.js}` | `npm run build`(rollup)生成物。**直接編集しない**。`// developer mode` 以降(CLI部)は build で除去される |
| `t2f-sync.js` | 双方向同期コントローラ(CLI専用。ツクールのプラグインではない)。Text2Frame/Frame2Text を**公開APIとして**使い、1プロセスで push/pull を所有。自分の書き込みを内容ハッシュで無視してループを防ぐ。`module.exports = { pushFile, pullTarget, pullDataFile, syncOnce, createEchoGuard }` |
| `t2f-mcp.js` | MCP(Model Context Protocol)サーバ(CLI専用)。Text2Frame/Frame2Text を**公開APIとして**使う4つ目の前面。`handle(要求, 文脈)` は純粋な関数で、標準入出力を持つのは殻だけ(テストはプロセス内で叩く)。**標準出力は通信路なので、本物の `process.stdout.write` を退避し、以後 `process.stdout.write` は stderr へ流す**。`console.log` は eslint の override で禁止 |
| `t2f-help.js` | `Text2Frame.js` の `@help` を見出しごとに切り、タグ名→見出しの対応を作る。MCP の `t2f_syntax` と、拡張の `scripts/update-tag-help.js` の両方がここを呼ぶ(`files` に `tools/` が入らないのでルートに置いた) |
| `db/` | **生成物(コミットしない)。** 拡張の `vscode-extension/out/db/` から `tools/copy-db.js` が写す15ファイル(うち3つは `src/` 級)。**一括コピーではなく名指しの一覧**で、写した各ファイルが `db/` の外を `require` していないことを機械で検める(そこが閉じていないと、拡張と `.vsix` は緑のまま npm の利用者だけが静かに機能を失う)。`t2f-mcp.js` の逆引き `t2f_usages` が借りている純粋な層で、`.vsix` には `out/db/` として既に入っているが npm の tarball には写さないと入らない。`prepack` が `build:db`(拡張のコンパイル) → `copy-db` の順で作る。`lint` の列挙には**足さない**(tsc が target ES2020 で `??` を出し、根は `ecmaVersion: 2018`) |
| `t2f-history.js` | 書き換える直前の中身を `.t2f-history` に控える**書き手**。形式は拡張の `src/db/history.ts` が持ち、読み・巻き戻しはあちらが権威。ずれは `vscode-extension/test/test_mcp_history.js` が拡張の読み手に通して見張る |
| `vscode-extension/` | VSCode 拡張(モノレポのサブディレクトリ)。下記「VSCode拡張」参照 |
| `data/` | リポジトリ同梱の最小サンプル JSON(`Map001.json` は空イベント、`CommonEvents.json` は2件) |
| `sample/` | フルのサンプルゲーム(未追跡、巨大)。`text/` はここ(`sample/data`)から生成されている |
| `text/*.txt` | 生成済みテキスト(未追跡)。置き場所は root 直下の1階層で、`text` / `text-en` のように分けられる(祖先もこの区分ごと)。名前は `<ツリー順>_<マップ名>_<イベント名>_page<N>_map###-event###.txt`(`MapInfos.json` が読めなければ `map###_event###_page#.txt` / `common###.txt`) |
| `.t2f-base/` | 3-way の共通祖先(未追跡)。下記「データフロー」参照 |
| `.t2f-history/` | 編集履歴(未追跡)。**書くのは拡張と MCP サーバ**、読み・巻き戻しは拡張だけ。`text2frame.history.keep` 件で打ち切り |
| `test/` | mocha テスト。`*.txt`=入力, `expected_*.json`=期待出力 |
| `.gitattributes` | テキストソースを LF に正規化 |

## 開発コマンド

```bash
npm test                       # test/test_*.js を全部(1ファイル1プロセスで並列。tools/run-tests.js)
npm test -- test/test_x.js     # 1本だけ / --serial で直列 / --jobs N で並列数
npm run test_text2frame        # Text2Frame テスト(test_json_eq.js)だけ
npm run test_frame2text        # 往復変換テスト(139件)だけ。npm test にも含まれる
npm run lint                   # ESLint(--max-warnings=0)
npm run update-snapshot        # 書き出しのスナップショット(test/snapshot/decompile-*.txt)を作り直す
npm run update-mcp-snapshot    # MCP のプロトコルの筆記録(test/snapshot/mcp-protocol.txt)を作り直す
npm run check-params           # @default と実装の食い違いを一覧(承知のうえの分は ACCEPTED に理由つき)
npm run build                  # rollup で dist/*.cjs.js / dist/*.es.mjs / dist/*.umd.js を生成
# ★実データ往復検証(2902件。sample/ が必要=未追跡なので CI では走らない):
#   **テキストの落とし先も必ず渡す。** `--text` の既定は `text` で、しかもリポジトリの根を
#   基準に解くので、データを /tmp に置いても**テキストと .t2f-base はリポジトリに生まれる**
#   (実際に未追跡の2,903件を作った)。絶対パスを渡せば逃げられる:
cp -r sample/data /tmp/vd && node tools/verify-roundtrip.js /tmp/vd --text=/tmp/vd-text --en=true --max=0
npm run build:dist             # build + stamp(Version/build id バナー付与)
# VSCode 拡張(vscode-extension/ で):
npm run compile                # tsc → out/
npm run bundle-compiler        # 親の Text2Frame.js / Frame2Text.js を lib/ にコピー
T2F_GAME_DIR=/path/to/game npm test   # 実プロジェクトが要る2件も走らせる(未設定なら skip。実データはコピーに対して)
```

**CI(`.github/workflows/nodejs.yml`)**: push[master]/PR で 3 ジョブ。core = `npm ci → build → audit → lint → npm test`、extension = `npm ci → compile → lint → npm test`、package = 配布物3種を作って公開モードの読み込みまで見る。2902 往復は `sample/` が未追跡のため CI 対象外(自己完結の検体139件でガード)。全体は 50 suites / 984 件(**手で書いた数なので古くなる**)。

## データフロー

1. テキストの**先頭 YAML フロントマター**がデプロイ先を表す:
   ```
   ---
   kind: event        # または common
   mapId: 1
   eventId: 1
   pageId: 1
   commonEventId: 3   # kind: common のとき
   ---
   ```
   値は全部文字列として読む。`pageId` の既定は `1`。取り出しが書く `generator:`(版番号)は読み戻さないが消させない。
   知らないキーもそのまま持つ。**見出しが無いテキストは一括反映と同期から無視される**(宛先が決まらないため)。
2. デプロイ(テキスト→データ): `compile(body)` でコマンド配列に変換 → 対象 JSON の `events[eventId].pages[pageId-1].list`(または `CommonEvents[id].list`)へ反映。**戦略は `merge`(既定)/ `overwrite` / `add` の3つ**(`resolveStrategy` で検証。未知値は null)。ただし走査で回る一括・取り出し・同期の入口は `merge`/`overwrite` だけ受ける(`add` は走査のたびに内容が二重になるため)。`merge` は祖先(BASE)があれば 3-way、無ければ現在のゲーム状態を祖先として記録した上でテキストを反映(TOFU。初回=全反映、以後 3-way)、空なら overwrite を自動選択。
3. 書き出し(データ→テキスト): `decompile(list, englishTag, {pretty, translationOnly})`。**取り出しも既定は merge**(翻訳を残しつつゲーム変更を取り込む。`Text2Frame.applyMergePull` 経由)。生の上書きは `overwrite`。
4. **祖先スナップショット(3-way 用)**: `<root>/.t2f-base/<key>.txt`(gitignore 済)。`key` は `<テキストの置き場所>/<宛先の鍵>` で、置き場所=root 直下の1階層(`text` / `text-en`。多言語で祖先を分けるため)、宛先の鍵=`map###_event###_page<N>` または `common###`(`baseIdForTarget`)。**front matter に `locale` キーは無い。** 宛先から決めるので、テキストの名前を変えても同じ置き場所の中で移しても同じ祖先を使う。反映/取り出しの成功時に自動保存され、次回から自動 3-way。`baseRoot` を渡さないと `process.cwd()` に落ちる。明示 `--base`/`BasePath` 指定時はそれを優先。VSCode 拡張・CLI・プラグインで同じ規約=相互運用可。同じ箇所を両方変更した競合は両方残し、平易マーカー(`=== テキストの変更 / from text ===` 等)で表示。マーカーが残っている間は祖先を進めず、統合は投げる(反映)か見送る(取り出し)。**上書きはマーカーを通す**(詰まった統合からの出口なので塞いでいない。`test/test_batch_import_warnings.js` が固定)。
5. **CSV の往復(スプレッドシートで書いてもらう)**: `ゲーム → 取り出し → text/*.txt → 畳む → scenario.csv`
   と、その逆。**入口は CLI(`--mode csv`)だけ**(取り出しは `frame2text`、取り込みは `text2frame`)。
   ツクールのプラグインコマンドからは使えない ── 一度 `形式` の引数を足したが、
   **ゲームの画面の引数を増やさない**という判断で戻した(`@command` / `@arg` は 2.2 と同じ)。
   **CSV はテキストの射影で、ゲームのデータの写しではない** — 書くのは `text/*.txt` までで、
   そこから先は今の反映がそのまま動く(3方向マージ・祖先・衝突の目印・`.t2f-history` が全部ただで付く)。
   - 畳み方の権威は **`compile` 自身**(`lineMap` と `blockSpans`)。自前の正規表現で窓を決めない
   - **取り込みは CSV からテキストを作らない。** いまのテキストを同じ畳み方でもう一度畳み、
     `ID` が合う行だけ差し替え、**CSV に無い行はそのまま残す**。だから `--rows dialogue` で
     セリフだけ出した表を戻しても、出していない行(タグ・空行・スイッチ操作)が消えない。
     「セルを並べてテキストにする」形だと実測で 377/957 しか一致しない
   - 行の宛先は**札**(`宛先` と `ID`)。順番は「足された行(`ID` が空)の置き場所」だけに使う。
     `版`(畳んだテキストの8桁ハッシュ)が合わなければ、その対象だけ断る
   - **見出しの行が「出した行の範囲」と「その宛先の指紋」を持つ**(`見た目` に `rows=all` /
     `rows=dialogue`、`版` に指紋)。作るのは `_csv.headRow` の1か所で、取り出しと
     `tools/snapshot-csv.js` が同じ口を通る。`見た目` を使うのは、見出しの行では
     **両方向で意味を持たない唯一の列**だから。筆記録の「部分集合」の検査は
     **`ID` を持つ行だけ**を見る(見出しの行は2つの表でわざと違う)
   - **取り込みは「出した範囲」を推測しない。** 見出しの行の印を読む
     (`exportedMode` → `csvKindsOfMode`)。印が無い古い CSV のときだけ、シートに残っている
     種別から推測し、**推測したことを報告に出す**(`inferredExport`)。推測は
     **その種別の行を全部消されると外れる** ── 絞った表では1行しか見えない宛先が
     実物で約半分(460/956・184/271)あり、そこで消しても黙って何もしなかった。
     推測はシートの `種別` のセルを信用するので、**書き換えると見えてもいない行が消せた**
     (実測 `removed=2`)。印を読む道ではどちらも起きない
   - **中身の行が1つも無い宛先は書かない**(`untouched`)。見出しの行だけの群は絞った表では
     当たり前(手元の筆記録で130のうち87)なので、書くと取り込みが一括反映に化けて、
     誰も触っていないイベントまで書き直す。`applied` には数えない
   - **見出しの行にも結果を書く**(`判定` は `見出し` のまま、`エラー` に結果)。
     中身の行を全部消された宛先では、シートに残っているのがその行だけになる
   - `メモ` の列はコメントアウト行(`%`)に往復する。`compile` が落とすのでゲームには入らない
     (**その文字はプロジェクトの設定なので `gameRoot` 越しに読む**)
   - **選択肢の行(`<When: …>`)は消せない。** あの行の中身はタグ＝構造で、分岐の中身
     (シートに出していない 自動 の行)はテキストに残るので、1行だけ消すと**中身が分岐の外に出る**
     (選択肢ウィンドウを出した直後に走る)。`--allow-delete` でも `--force` でも断る
     (`mergeRows` は `force` を受け取らないので、うっかり通す道が無い)。窓ごとなくすなら
     テキストで消す。番人は `test/test_csv_choice_rows.js` と `tools/csv-roundtrip.js` の
     「選択肢の行は消せない」(実物で 172/172・12/12)
   - **`--rows dialogue` が見せる種別は4つ**: `セリフ` / `選択肢`(`<When: …>`) /
     **`選択肢枠`**(窓を開く `102`・取り消しの枝 `403`・閉じる `404`) / **`スクロール`**
     (`105` のブロックまるごと1行)。枠を出すのは、出さないと「はい」と「いいえ」が隣に並ぶだけで
     **1つの質問の2択なのかが読めない**から(実物で +371行＝+8.7%、kindworld は +24行)。
     `<End>` は条件分岐(`412`)と同じ字面なので、**字面ではなく compile の code で分ける**。
     枠は**見せるが触らせない**(消すのも書き換えるのも断る)。`スクロール` は中の文章は自由で、
     **最初と最後の行は枠**(崩したら断る。消すのは枠ごと1行なので普通の行と同じに扱える)
   - **選択肢の文言は、タグなしで書いてよい。** シートに `いいえ` と書かれたら、基の行の
     文字から `<When: いいえ>` を組み立て直す(字下げ・綴り `<選択肢: >`・空白の癖がそのまま残る)。
     **1行が選択肢かどうかと、その文言がどこかを決めるのは `compile`**
     (`csvChoiceLabelOf` が `<ShowChoices>`＋その1行＋`<End>` を通して `[102,402,0,404]` に
     なるか見る)。綴りの規則を2か所目に書かない。通すのは「文言だけ」と
     「`<When: …>` のまま」の2つで、**`<>` が混じった文言は断る**(`<When: <When: x>>` を
     文言として通してしまう)。空のセル・改行入り・**文言の前の空白**(タグを読むときに
     落ちるので黙って消さない)も断る。付け直したら `エラー` の列にそう書く
   - **消すかどうかの判断と、押す所の文面は1か所。** `CSV_HINTS` と `dropped()` と
     `csvKindsOfMode()`。`CSV_HINTS` が持っているのは**今ある唯一の入口(CLI)の言い方**で、
     別の入口は `importCsv` / `mergeRows` の `hints` で差し替える。断る理由そのものは
     どちらが呼んでも1か所が決める

## 公開 API

**補う値の優先順位は1か所で決まる**(`_internal.useProjectParameters`):

```
明示したオプション  >  そのゲームの js/plugins.js  >  出荷時の既定
```

真ん中を読むのは**そのプラグインが実際に入っているときだけ** ── `plugins.js` に `status` が真の
項目があり、**かつ** `js/plugins/<名前>.js` が実在すること。項目だけ残して消したゲームでは、
その設定はゲームの中で何も動かしていない。読む鍵は2組:

| プラグイン | 鍵 | 組の扱い | options の名前 |
| --- | --- | --- | --- |
| `Text2Frame` | `Default Background` / `Default Window Position` / `Comment Out Char` | **3つで1組**(1つ欠けたら組ごと使わない) | `background` / `windowPosition` / `commentOutChar` |
| `Frame2Text` | `EnglishTag` / `OmitDefaultTags` | **鍵ごと**(片方しか無い `plugins.js` が実在する) | `englishTag` / `omitDefaults` |

**`gameRoot` を渡し忘れると静かに壊れる(いちばん踏む穴)。** `compile` / `decompile` /
`buildPullText` / `applyTextFile` は `opts.gameRoot` をもらったときだけ上の真ん中を読み、
その呼び出しの間だけ使って `finally` で戻す。渡さなければ**出荷時の既定**のまま。だから:

- 既定を「透明」にしているプロジェクトのテキストを反映すると、**全部「ウィンドウ」に倒れる**
- `Comment Out Char` を `%` 以外にしているプロジェクトでは、**コメント行が本文として反映される**。
  行が消える位置が変わるので、`lineMap` に依る処理は**丸ごと間違う**

渡し忘れの方向が「今までどおりの既定に落ちる」なので、テストも往復検査も気づかない。
**行や既定を読む新しい処理を足すときは、まず `gameRoot` を受けること。** 先例は
`test/test_message_tags_custom_defaults.js` と `test/test_csv_fold.js`(渡し忘れると鳴る)。
`enumerateTargets` と `applyCommandsToData` は既定を読まないので要らない。

**明示は「未指定」と区別できる形で渡す。** `undefined`(と空文字)が「指定なし」。入口が既定値を
畳んで渡すと、そのゲームの設定に従う道が消える ── CLI の `-w` と `--omit-default-tags`、拡張の
`englishTag` / `omitDefaultTags` は、そのために**既定を宣言していない**。
拡張では宣言しないだけでは足りない ── VS Code が `default` の無い設定に型から既定を入れる
(boolean なら `false`)ので、`get()` は未設定でも `false` を返す。入/切は `optionalFlag`
(`inspect` を見て、人が入れた値だけを採る。判断は `src/settingValue.ts` の1か所)で読む。
番人は `vscode-extension/test/test_settingValue.js`。
読めない値を明示したときは**投げる**(ゲームの設定の間違いは、黙って出荷時の既定に戻す)。
投げるのは背景と位置だけ ── **コメント文字はどんな字でも通る**(正規表現の部品ではなく字面として
照らすので、`.` や `(` も1文字として効く。拡張の色分けも同じ扱い)。
`applyTextFile` は中でもう一度 `COMMAND_LINE` を通るので、明示した値を
`carryExplicitParameters` でその束へ受け渡す ── **渡さないと内側の窓が外側の明示を踏む。**

**まだ渡していない穴**: CLI の `--mode map` / `--mode common`(`Frame2Text.js` 側)はルートを
受け取っていない。

**どの値で動いたかは報告に出る**(`_internal.resolveProjectParameters` と
`Frame2Text._internal.resolvePullParameters`、文面は `_internal.describeProjectParameters`)。
CLI は `-v`、MCP は `t2f_project_info`、拡張は「プロジェクト全体を検査」。
**設定だけ残してプラグインを消した形**と**明示がゲームの設定と違う形**の2つは、`-v` なしでも言う。

**Text2Frame.js**
- `compile(text, { lineMap, gameRoot, background, windowPosition, commentOutChar })` → イベントコマンド配列(本文のみ。フロントマターは呼び出し側で除去。終端の `code:0` は付けない)。`lineMap: true` なら `{ commands, lineMap, blockSpans }` で、各コマンドが元テキストの何行目から来たか(`lineMap`)と、畳んだブロックが元テキストで占めていた範囲(`blockSpans: [{from, to}]`)も返す
- `applyTextFile(opts)` → 単一テキストを単一データ JSON へデプロイ。`opts={ textPath, strategy, kind, mapId, eventId, pageId, mapPath, commonEventId, commonEventPath, baseRoot, basePath, gameRoot, background, windowPosition, commentOutChar, englishTag, omitDefaults, isDebug }`(`gameRoot` の既定は `baseRoot`。意味は別物で、`baseRoot` は祖先の置き場所、`gameRoot` は設定の出どころ)(`englishTag` / `omitDefaults` は統合の**書き戻し**の書き方で、`buildPullText` と同じ名前・同じ意味。取り出しと同じ値を渡す ── 違うと保存のたびに書き方が往復する。未指定はそのゲームの Frame2Text の設定 → 出荷時の既定)(`overwrite` は**読まない**。`baseRoot` 未指定時は `process.cwd()`。cwd と別のプロジェクトを扱う組み込み側は必ず渡す)。戻り値 `{ ok, textPath, kind, target, dataPath, warnings, conflicts, writtenBack, writeBackPath, writeBackText, error, errorLine, errorLineText }`。throw せず結果を返す
- フォルダ一括反映は front matter 走査で行う: 各 `.txt` を `applyTextFile({ textPath, strategy })` で反映(CLI は `--mode batch --text-dir <dir>`、プラグインは `BATCH_IMPORT_MESSAGES_FROM_FOLDER`)
- `applyThreeWayMerge(base, ours, theirs, { keepOurs, keepTheirs })` → 3-way マージ(`{ commands, commandsOurs, commandsTheirs, conflicts, warnings }`)。`keepOurs`/`keepTheirs` を立てると、マーカーを入れない片側だけの結果も一緒に返る(反映はこれをゲームへ、テキストにはマーカー入りを書く)。祖先が無い場合は呼び出し側が現在のゲーム状態を祖先として渡す(TOFU)
- `applyMergePull({ gameCommands, textBody, baseBody, englishTag, omitDefaults })` → `{ text, gameCommands, conflicts, warnings }`。取り出し(ゲーム→テキスト)の 3-way 本体。push と対称(出力先がテキストなだけ)。内部で `Frame2Text.decompile` を lazy require
- `resolveStrategy(name)` → `{ strategy: 'add'|'merge'|'overwrite' }`(大小文字は無視。未指定は merge、未知値と空文字は null)。`統合`/`上書き`/`true`/`false` といった別名は**ここでは通らない**(プラグインコマンドと CLI の `--overwrite` の中だけの話)
- 祖先ヘルパ: `baseIdForTarget(textPath, root, target)`→`{ key }`(宛先から決める。こちらが主)、`deriveBaseId(textPath, root)`→`{ key }`(宛先が分からないときの代替)、`baseDirForTextDir(root, textDir)`、`readBaseText(root, key)`/`saveBaseText(root, key, text)`。置き場所を解く `baseSnapshotPathCore` は非公開

**Frame2Text.js**
- `decompile(list, englishTag, { pretty, translationOnly, omitDefaults, gameRoot, background, windowPosition, commentOutChar })` → テキスト。`englishTag` と `omitDefaults` は `undefined` が「指定なし」(そのゲームの `Frame2Text` の設定に従う)。`translationOnly` は会話系コード(101/401, 102/402/403/404, 105/405)のみ出力(不可逆。往復しない)。`omitDefaults` は既定値どおりの顔・背景・位置タグを省く
- `enumerateTargets(dataDir, { onlyFile, scope, index })` → data を走査し `{ kind, mapId/eventId/pageId | commonEventId, key, mapOrder, mapName, name }[]` を返す(一括取り出しの列挙)。`scope` は `all|nonempty|conversation|custom`(**省略時 `conversation`、未知値は例外**)。`custom` は `index` に載っている宛先だけを選ぶので `index` が必須
- `indexTexts(textDir)` → `{ paths, duplicates }`。各テキストの**先頭2048バイト**だけを読んで front matter で索引する(`*.translation.txt` / `*.conversation.txt` は除く)。同じ宛先を指すテキストが複数あると `duplicates` に入り、一括・同期はその宛先を**見送る**
- `outPathFor(textBase, index, target)` / `defaultFileName(target)` → 書き先の決定。既にテキストがあればその名前・その場所のまま。無ければ `defaultFileName`(`mapOrder` と階層つき `mapName` が要る。無ければ ID だけの名前に落ちる)
- `buildPullText(opts)` → `{ text, baseText, writeBack, conflicts, markers, skipped }`(`opts.gameRoot` と `background` / `windowPosition` / `commentOutChar` / `englishTag` / `omitDefaults` を受ける。後ろ2つは `undefined` が「指定なし」)。**ファイルを書かずに**取り出すテキストを組み立てる1か所。プラグイン・CLI・同期・VSCode 拡張が全部ここを通るので4つの振る舞いが揃う
- `pullTargetToText(opts)` → 1件をテキストへ取り出す(テキストと祖先を書く。**今と同じ中身のファイルは書かない** ── ツクールは保存のたびに `CommonEvents.json` を書くので、書き直すとゲーム内の同期が保存ごとに全件を書き換える。どれも書かなかったときは戻り値に `unchanged: true`)。`writeBackToGame(writeBack, target, paths)` は `buildPullText` の書き戻しをゲームへ当てる
- `renderFrontMatter(entry, kind)` → 書き出しテキスト先頭の front matter ブロック文字列
- `VERSION` → 書き出しフロントマターの `generator:` に埋める版番号

**列挙しない窓(公開 API を増やさずに貸すところ)。** `Object.keys` に出ないので
`test/test_examples.js` の一覧・`examples/` の2枚・`esm.d.ts` は動かない。

| 窓 | 中身 | なぜここ |
|---|---|---|
| `Text2Frame._internal` | `collectTextFiles` `useProjectParameters` `pluginParametersOf` `pluginReadOf` `resolveProjectParameters` `describeProjectParameters` `hasConflictMarkerInText` `missingPageReason` | CLI・MCP・拡張が借りる。付けるのは `_csv` と同じ所(共有 API を組み立てる所)── あの束は**プラグインコマンドが走るたびに作り直されてグローバルも差し替わる**ので、ファイルの下で一度付けるだけだと**最初のコマンドでグローバルから消え**、`Frame2Text` の読み口(`api._internal &&` の番人つき)が黙って noop に落ちる。だから**ゲームの中にも居る**が、`pluginReadOf` が最初の行で `PluginManager` を見て何もしないので死んだまま |
| `Text2Frame._csv` | `foldToRows` `mergeRows` `importCsv` `rowsToLines` `formatCsv` `parseCsv` `COLUMNS` | 入口は CLI だけだが、**`Frame2Text` が別ファイルから届く道がこれ1本**(`resolveText2Frame()._csv`)なので、共有 API を組み立てる所で付ける。つまり**ゲームの起動時に読み込まれる側**に居る。置くのは関数の参照だけで、`require` は関数の中で読む(ブラウザに `require` は無い)。`test/test_browser_load.js` が、`require` を置かない `vm` の中で起動することを毎回測る |
| `Frame2Text._internal` | `runBatchPull` `toFlag` `setDebug` `resolveText2Frame` `buildCsvRows` `resolvePullParameters` | こちらは `module.exports` に1度だけ付ける(**ゲームの中には無い**)。読むのは自分の CLI だけで、グローバル越しに引く者が居ないので上の差し替えが届かない。CSV の取り出しは CLI が `buildCsvRows` を通る(畳み方を決めるのは1か所) |

## CLI モード

```bash
# npm から入れた人が打つのは npx text2frame / npx frame2text / npx t2f-sync(bin は bin/*.js のラッパ)
# Text2Frame(取り込み/反映)。push は既定 merge
node Text2Frame.js -m map|common|compile|batch|csv [-f <text>] [-t text] [-d data] [--root dir] [-s merge|overwrite] [-b <base>] [--watch] [--poll] [--debounce ms] [--background <名前>] [--window-position <名前>] [--comment-out-char <文字>]
#   -s: 既定 merge(3-way 自動)。overwrite で全置換。legacy の --overwrite <true/false> だけが add に繋がる
#   -b <base>: 明示祖先(任意)。未指定なら .t2f-base を自動参照/保存   --watch でファイル監視→再デプロイ(chokidar)
#   --background / --window-position / --comment-out-char: 補う値を言い直す(既定なし=そのゲームの設定)。
#     短縮形は与えない。取り出し側(frame2text)にも同じ名前があり、**両方に同じ値を渡さないと往復がずれる**
# Frame2Text(書き出し/取り出し)。pull も既定 merge(翻訳を残す)
node Frame2Text.js -m map|common|decompile|batch|csv [-t text] [-d data] [--root dir] [-s merge|overwrite] [-w <true/false>] [--scope all|nonempty|conversation|custom] [--rows all|dialogue] [--omit-default-tags <true/false>] [-b <base>] [--background <名前>] [--window-position <名前>] [--comment-out-char <文字>]
#   -s: 既定 merge(翻訳保持+ゲーム変更流入)。overwrite で生の全取り直し
#   --scope: 既定 conversation   --rows: csv モードで出す行(既定 all)
#   -w と --omit-default-tags は**既定を宣言していない** ── 付けなければそのゲームの Frame2Text の設定に従う
#   翻訳用(会話のみ)は CLI には無く decompile の translationOnly / 拡張の exportConversationOnly
# 双方向同期コントローラ(npm run sync = start / sync_once = once)。引数なしは使い方を出すだけ
node t2f-sync.js start|once [--direction both|push|pull] [-t text] [-d data] [--root dir] [-s merge|overwrite] [-w <true/false>] [--scope ...] [--background <名前>] [--window-position <名前>] [--omit-default-tags <true/false>] [--debounce ms] [--poll]
#   -w と追加した3つは既定を宣言していない(付けなければそのゲームの設定に従う)。背景と位置は両方向に渡す
#   start = START_DATA_SYNC と同じ(一度そろえてから見張る)。once = 一度だけ   --scope の既定は custom(見出し情報付きテキストだけ)
#   1プロセスが両方向を持つのでループガードが確実。applyTextFile には baseRoot を渡して祖先を root 基準に揃える
# MCP サーバ。クライアント(Claude Code / VS Code)が起こし、標準入出力で話す。手で叩くものではない
node t2f-mcp.js [--root dir] [-t text] [-d data] [-s merge|overwrite] [--scope ...] [--read-only] [-v]
#   端末から起こしたときは使い方を出して終わる(パイプで繋がれたときだけサーバになる)
#   道具22個。読み取り: project_info / list / read / search / syntax / names / check / usages(逆引き)
#   書き込み(二段): write_plan → write_apply、name_plan → name_apply(スイッチと変数の名前だけ)
#   再生: play_start / stop / status / state / set / goto / input / break / step / load
#   usages(構造の層)と play_*(再生の層)は**拡張のビルド結果を借りる**ので、層が無い配り方では
#   tools/list から落ちる(`needsStructure` / `needsLive`)。筆記録は層あり/なしの両方を記録している
#   書き込みは二段。write_plan が写しに当てて差分と札(内容のハッシュ)を返し、write_apply が札で本当に書く
#   登録はゲームのフォルダ直下の .mcp.json(mcpServers)。Claude Code と VS Code の両方が読む
# 短縮形は3本で同じ意味にそろえる(-t テキスト / -d データ / -s 戦略 / -w 英語タグ / -f 単発テキスト / -v 詳細)。test/test_cli_usage.js が固定
#
# ★モードを1つ足すときは**1ファイルの3か所**を直す(1か所では動かない):
#     (1) commander の正規表現  (2) 配列の検め  (3) 使い方の文面
#   正規表現だけ漏らすと `options.mode` が未設定になり、配列の検めが「知らないモード」で
#   落ちるので、自分の配線を疑って時間を使うことになる。
#   **2つの一覧はわざと食い違っている**: `test` は配列だけにある(開発用。使い方には載せない)。
#   test/test_cli_usage.js が「`test` を除いて両方の一覧が一致する」ことを見張る。
```

## VSCode 拡張(`vscode-extension/`)

- 元は別リポジトリ `Text2Frame-vscode`。**モノレポのサブディレクトリ**として取り込み済み。
- 構成: `src/extension.ts`(activate), `src/deploy.ts`(デプロイ/プレビュー/データ変更ガード), `src/exportText.ts`(書き出し。`planPull`/`commitPull`), `src/batch.ts`(一括), `src/tree.ts`(TreeView), `src/compiler.ts`(共有: モジュール解決・フロントマター・ターゲット解決・mtimeガード), `src/review.ts`+`src/reviewApply.ts`(反映前に差分を見せて確かめる), `src/dryRun.ts`(一時コピーに当てる下書き), `src/historyView.ts`(編集履歴), `src/autoSync.ts`(自動同期の持ち主。切り替え・ステータスバー・テキストの保存・ツクールの保存の読み戻しを1か所で持つ。反映のしかたは `deploy.ts` から受け取る), `src/autoPull.ts`(読み戻すかどうかの判断。vscode に依らない。ゲームが祖先から変わっていなければ黙り、未保存・祖先なし・目印・ゲームへの書き込みが要るときは見送る。**自動ではゲームに書かない**), `src/gameDataWatch.ts`(data フォルダの見張り。フォルダごとに1本だけ張り、一覧・データベースはこれを聞く。data を見張る所を足すときもここを聞く ── 番人は `test/test_gameDataWatch.js`)。
- **`src/db/*` は vscode に依存しない純粋な層**(ゲームDBの読み・マップツリー・タグ参照・コマンド表示・編集履歴 `history.ts`・巻き戻しの見積り `restorePlan.ts`・ja/en の `lang.ts` など)。テストは `out/db/*.js` を素の node で読んで回す。vscode の API を使う層とここを混ぜない。
- 反映・取り出しの流れは **読む → 下書き(`planPull` / `dryRun.tryApply`) → 確かめる(`review`) → 当てる(`commitPull` / `applyTextFile`)** で、全体が `withHistory` に包まれて `.t2f-history` に前像が残る。
- **コンパイラの読込**: 生 `Text2Frame.js`/`Frame2Text.js` を `require`(ブラウザ向け `*.cjs.js` は Node builtin を解決できないため使わない)。解決順: 設定 `text2frame.modulePath` → 同梱 `lib/` → モノレポ兄弟 `../` → ワークスペース。フロントマターから解決した**絶対パス**を `applyTextFile` に渡す(拡張ホストでは `process.mainModule` が無いため、本体側も cwd フォールバック済み)。
- コマンドは60個(`contributes.commands`。ラベルは `package.nls.json` / `package.nls.ja.json` で ja/en 両対応)。中心は方向×範囲: `deployCurrentFile`「ゲームに反映(このファイル)」/ `deployAll`「(すべて)」/ `exportCurrentFile`「ゲームから取り出す(このファイル)」/ `exportAll`「(すべて)」/ `repullOverwrite`「全部取り直す(上書き)」/ `exportConversationOnly`「会話のみ書き出し」/ `showCompiledJson` / `toggleAutoSync`「テキストとツクールを自動で同期」(オンの間、テキストの保存でゲームへ反映し、ツクールの保存でテキストへ読み戻す) / `toggleReadBackNotice`「読み戻したときに知らせる」(既定オン。中身が変わったテキストがあったときだけ出す)。ほかに `history.*`(編集履歴の表示・差分・巻き戻し)、`testPlay`/`debug`/`showLiveValues`(テストプレイとデバッグ)、`db.*`(データベースの名前と使用箇所)、`tree.*`/`mapLinks.*`/`showMapGraph`(ツリーとマップのつながり)、`pick*`(素材選び)、`snippet.*`。反映・取り出しとも既定は merge(3-way 自動)。言語を選ぶ `seedLocale`/`locale` は**撤廃**(初回取り出し=空テキストへの全取り込みが seed を兼ね、言語はテキストの置き場所で分ける)。
- 設定(`text2frame.*`): `exportScope`(既定 `nonempty`) / `strategy`(既定 `merge`) / `reviewBeforeApply`(既定 true) / `englishTag` / `omitDefaultTags`(**どちらも既定を宣言していない** ── 未設定はそのゲームの `Frame2Text` の設定に従う。読むのは `optionalFlag`。`get()` だと VS Code の型既定で `false` になる) / `defaultBackground` / `defaultWindowPosition` / `commentOutChar`(空は未設定。`fillParamsFor` が反映・取り出し・プレビューへ渡す) / `history.keep`(既定 100) / `textBaseDir`(`text`) / `dataDir`(`data`) / `messageCheck` / `messageLineLength` / `showDatabaseNames` / `usageContextLines` / `testPlayPage` / `openRunningText` / `testPlayDisablePlugins` / `tryEvent.clearPlayerTransparency` / `modulePath`。`locale` / `sourceLocale` / `targetLocale` は**無い**。
- コンパイラは動的 `require`(拡張は TS、コアは JS。この境界のため `compiler.ts` の祖先ヘルパはコア `deriveBaseId` 等と同規約の別実装=意図的重複)。
- フロントマター付き `.txt` は開くと自動で `text2frame` 言語に切替(ハイライト/補完/診断が有効化)。

## コンパイラ内部構造(`Text2Frame.compile`)— ★AST化の前提

`compile(text)` のパイプライン:
1. `uniformNewLineCode` で改行を LF 化
2. `eraseCommentOutLines` で `%` 行を除去
3. `getBlockStatement` で `script` / `comment` / `scrolling` ブロックを抽出しプレースホルダ化(複数行→1行に畳むため、後段の行番号は元テキストとズレる)
4. 1 行ずつ `getEvents(text, previous_text, window_frame, previous_frame, block_stack, block_map)` を呼び、コマンド配列を直接生成
5. `completeLackedBottomEvent` → `autoIndent` で仕上げ

**`block_stack` が要注意**。入れ子(Choice 102 / If 111 / Battle 301)と、親子付け(MovementRoute 205 に 505 をぶら下げる)を**同じスタックで兼任**している(`getEvents` で push されるのはこの 4 種)。ループの入れ子は別途インデント処理側で扱う。

- `<When>`(402) 処理時、スタック最上位を「現在の選択肢(102)」とみなし、選択肢文字列を `parameters[0]`(配列)に push する。
- `<End>` は **404(選択肢終了)/ 412(条件分岐終了)など複数コードに多重対応**し、`current_block` を見て判別する(文脈依存)。

## 既知の設計上の落とし穴

- **終端トークンの無い構造をネストスタックに積むな**: 205(SetMovementRoute)は終了タグが無く、505 以外のフレームが来たら明示的に pop する必要がある(過去に「選択肢直前に SetMovementRoute があると `<When>` が 205 を選択肢と誤認して落ちる」バグが発生・修正済み)。新しい「子を持つが終端の無いコマンド」を足すときは同じ轍を踏まないこと。
- **不変条件をガードで明示する**: `<When>` では「最上位が 102 かつ `parameters[0]` が配列」を確認してから push する(`Array.isArray(parameters)` だけでは常に真で無意味)。
- **`<End>` の曖昧さ**: 選択肢/分岐/ループ等で同じ `<End>` を使うため、判別ロジックが壊れやすい。選択肢・分岐まわりは小さく AST 化(node が子と範囲を持つ)して曖昧さを構造的に解消する方針。
- 方針は **A(現状維持＋ピンポイント堅牢化)を基本に、選択肢/分岐だけ B(浅い AST)** へ寄せる。フルリライトはしない。
- **既定やコメント文字を読む処理は `gameRoot` を受ける**(上の「公開 API」の冒頭)。渡し忘れは
  出荷時の既定に落ちるだけなので、テストも往復検査も気づかない。いちばん踏む穴。
- **`trim()` は全角空白(U+3000)も食べる。** 「この行は空か」を空白で判断すると、
  `　　　　←男湯　　　女湯→` のようなレイアウトの行を空行と取り違えて幅を捨てる
  (実物の kindworld で1件落ちた)。本文かどうかは `compile` に聞く。
- **ページ・イベント・コモンイベントを新しく作らない。** `pages.push(getDefaultPage())` は
  **条件の無いページ**を足し、ツクールは最後のページから逆に探すので**既存のページが到達しなくなる**。
  断り方は `_internal.missingPageReason` が1か所で決める(CLI と MCP が共有)。

## ハード制約

- **往復変換の維持は絶対**: 変更後は `npm test`(test/test_*.js を全部。往復139件を含む)と `npm run lint` が全緑であること。加えて Frame2Text の出力を変えたら**実データ往復 2902/2902** も確認する(`sample/data` を `/tmp` にコピーして `node tools/verify-roundtrip.js ... --text=<リポジトリの外> --max=0`。**`--text` を渡さないと出力がリポジトリに落ちる** — 上の「開発コマンド」参照。sample/ が未追跡のため CI では不可、ローカル必須)。Frame2Text の本文系コード(101本文401/スクロール405/コメント408/スクリプト355,655/プラグインコマンド357,657)は**列0**のまま出力する(Text2Frame が行頭空白を本文として取り込むため)。
- ビルド成果物は直接編集しない(`npm run build` で再生成)。
- ESLint 警告 0 件(`--max-warnings=0`)。
- テキストソースは LF(`.gitattributes` で強制)。

## タグ文法(抜粋)

`<タグ名: 引数>` でイベントコマンドを記述。`<顔: >` `<背景: >` `<位置: >` `<名前: >` `<Switch: >` `<Set: >` `<If: >…<Else>…<End>` `<Loop>…<RepeatAbove>` `<comment>…</comment>`(小文字、大文字も受理) `<script>…</script>`、`%` 行頭でコメントアウト。日本語別名(`<顔>` `<選択肢>` `<分岐終了>` 等)あり。

## テスト追加の指針

- 入力 `.txt` と期待 `expected_*.json` をセットで `test/` に追加し、`test/test_cases.js` に登録。
- 取り込み系の振る舞いは `test_json_eq.js`、往復は `test_frame2text.js`、`applyTextFile` 系は `test_apply_text_file.js`。
- 実データ起因のバグは、最小再現の `.txt` をテスト化して回帰ガードにする。

## 文書が古くなる所(ここを疑ってから計画を立てる)

**この文書は検査に守られていない。** 実際に起きたこと: CSV の回の計画を立てるとき、
上の「公開 API」の options の一覧が古いまま(`gameRoot` が1度も出てこない)だったので、
**直したばかりの静かな壊れ方を計画に書き戻しかけた**。利用者が
「過去の対応内容について再度よく確認して」と言って初めて気づいた ── つまり文書の役を人が手でやった。

機械が守っている所と、人が手で書いている所はこう分かれる。

| 守られている(ずれたら鳴る) | 誰が鳴らすか |
|---|---|
| 公開している関数の**名前**の一覧 | `test/test_examples.js`(一覧＋`examples/` 2枚が全部使うこと) |
| `@param` の `@default` と実装 | `npm run check-params` |
| 書き出しの見た目 | `tools/snapshot-text.js --check` |
| MCP の道具の説明文と形 | `tools/snapshot-mcp.js --check`(層あり/なしの両方) |
| CSV の表の形 | `tools/snapshot-csv.js --check`(全部版とセリフだけ版) |
| CLI の短縮形・モードの2つの一覧 | `test/test_cli_usage.js` |
| ゲームの中で起動すること | `test/test_browser_load.js`(`require` の無い `vm`。`dist/` も) |
| 拡張のラベルの ja/en | `vscode-extension/test/test_l10n.js` |

| 守られていない(手で書いた。必ず疑う) | 直す場所 |
|---|---|
| 件数(suites・テスト・道具・`db/`・拡張のコマンド) | この文書だけ。**数が知りたければ数えるより、数を知っている1か所を名指しする** |
| **関数の options の一覧**(`gameRoot` など) | この文書だけ。関数の**名前**は守られているが**引数は守られていない**。最近の修正はほぼ全部ここに入った |
| CLI のモードの一覧・拡張の設定の一覧 | この文書だけ |
| ファイル構成の表 | この文書だけ |

**だから、オプションを1つ足したら(とくに既定の出どころ・パス・行の数え方に関わるものは)、
この文書の該当行も同じコミットで直す。** 守る検査が無いので、直し忘れは次に計画を立てる人の
時間で払うことになる ── 今回は3つの穴のうち2つがそれだった。

## 対応バージョン

RPG ツクール MV・MZ 両対応。MZ 専用: ネームボックス、ピクチャ移動(イージング)、変数操作(直前)、条件分岐(タッチ/マウス)、MZ プラグインコマンド。
