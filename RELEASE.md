# リリース手順

このリポジトリは **3つの別々の成果物**を出しています。バージョンも配布先も独立しているので、
どれを出すのかを最初に決めてください。

| 成果物 | 中身 | 配布先 | バージョン |
| --- | --- | --- | --- |
| ツクール用プラグイン | `Text2Frame.js` / `Frame2Text.js` の生ファイル | GitHub Releases | `package.json` の `version`（例 `2.3.0`）|
| npm パッケージ | CLI（`text2frame` / `frame2text` / `t2f-sync` / `t2f-mcp`）とライブラリ | npm `@yktsr/text2frame-mv` | 同上 |
| VS Code 拡張 | `vscode-extension/` | VS Code Marketplace | `vscode-extension/package.json` の `version`（例 `0.1.3`）|

プラグインと npm パッケージは同じ `package.json` の版番号を共有します。**npm パッケージ＝
プラグインファイルではありません**（利用者にとっては別チャネルです）。

---

## まとめて作る

3つ全部を作るなら [tools/pack-all.sh](tools/pack-all.sh) が一度でやります。**公開はしません**。
`release/` に成果物を並べ、中身の検証結果を出すところまでです。

```bash
npm run pack:all
```

```
release/
  Text2Frame.js                              ← GitHub Releases に添付する(刻印付き)
  Frame2Text.js
  yktsr-text2frame-mv-2.3.0.tgz              ← npm publish するもの / ローカル検証にも使う
  text2frame-language-support-0.1.3.vsix     ← vsce publish するもの
  MANIFEST.txt                               ← 一覧(版・コミット・SHA256・検証結果)
```

やること:

- lint とテスト（コア＋拡張）を通す
- ルートの cjs/es/umd バンドルを作り直す（B-1 の忘れやすいやつ）。差分が出たらコミットを促す
- `npm pack` と `vsce package`
- **同梱コンパイラがリポジトリの `Text2Frame.js` / `Frame2Text.js` と一致するか**を `.vsix` を
  開いて突き合わせる（ここがずれると、本体を直したのに拡張だけ古い挙動になる）
- 拡張の pre-release / 安定版はマイナー版の偶奇から判定（`--stable` / `--pre-release` で上書き）

```bash
npm run pack:all -- --skip-tests     # 検査を飛ばす(中身だけ見たいとき)
npm run pack:all -- --stable         # 拡張を安定版として作る
npm run pack:all -- --out /tmp/rel   # 出力先を変える
```

一覧は `release/MANIFEST.txt` に残ります。版番号・コミット・各ファイルの
サイズと SHA256・検証結果が入っているので、配布物の取り違えはこれで照合できます。

```
Text2Frame-MV release artifacts
generated : 2026-08-02T09:46:16Z
commit    : 9613dab1e939f4d8b43907c9df6451ce884d060e
plugin/npm: 2.3.0
vscode ext: 0.1.3 (pre)

     BYTES  SHA256                                    FILE
    182887  71b44846df69bc...                         Frame2Text.js
    ...
checks
  vsix bundled compiler == repo : OK
  cjs/es/umd in tarball         : OK (3 files, built this run)
```

## CI から取る

[.github/workflows/nodejs.yml](.github/workflows/nodejs.yml) の `package` ジョブが
**同じ `tools/pack-all.sh`** を呼び、`release/` をまるごと artifact
（`release-<run番号>`）に上げます。手元で作ったものと CI のものが同じ手順・同じ検証を
通っていることになります。

- `core` と `extension` ジョブの後に走ります（検査は済んでいるので `--skip-tests`）
- `MANIFEST.txt` はジョブの Summary にも出るので、ダウンロードしなくても一覧を見られます
- push（master）と PR の両方で走ります
- **成果物のアップロードはこのジョブだけ**です。以前は `core` が `dist/*` を、
  `extension` が `.vsix` を別々に上げていましたが、`extension` の `.vsix` には
  `--pre-release` が付かず、pre-release のつもりの版を安定版として出せてしまうため
  一本化しました

タグを打つ前に中身を確かめたいときは、CI の artifact を取ってきて
`shasum -a 256` を MANIFEST と突き合わせてください。

以下は、個別にやる場合と背景の説明です。

## 0. 共通の事前チェック

リポジトリルートで:

```bash
npm ci
npm run lint
npm test
npm run test_frame2text
npm run audit:prod
```

拡張も出すなら:

```bash
cd vscode-extension && npm ci && npm run compile && npm run lint && npm test
```

CI（[.github/workflows/nodejs.yml](.github/workflows/nodejs.yml)）が push / PR で同じことを
回しています。ローカルで落ちるものは CI でも落ちます。

---

## 手元のファイルがどの版か調べる

プラグインは `.js` を1枚だけ配るので、`package.json` のような外側のメタデータが
ありません。そのぶんファイルの先頭に刻印を入れています。**利用者から
「動かない」と言われたら、まずこの1行を見せてもらってください。**

```
/* Text2Frame-MV | version: 2.3.0 | built: 2026-08-02T09:58:26Z | commit: b72a9dcef194 */
```

- `version` … `package.json` の版
- `built` … ビルド時刻（UTC）
- `commit` … そのビルドのコミット。手元ビルドで未コミットの変更があると `+dirty` が付く

刻印は [tools/stamp-build-meta.js](tools/stamp-build-meta.js) が `npm run build:dist` の
中で入れます。**刻印が付くのは `dist/Text2Frame.js` と `dist/Frame2Text.js` だけ**で、
リポジトリルートの生ファイルには付きません。配布するのは刻印付きのほうです。

cjs/es/umd バンドルには入れていません。npm 経由でしか渡らず版と公開日時はレジストリが
持っているうえ、リポジトリにコミットする成果物なので、時刻が入ると毎ビルド差分が出て
「古いかどうか」の判定が効かなくなるためです。

## A. ツクール用プラグイン（GitHub Releases）

利用者は `js/plugins/` に置く `.js` を1枚ダウンロードします。添付するのは
**`npm run pack:all` が出す刻印付きの `release/Text2Frame.js` / `release/Frame2Text.js`**
です（リポジトリルートの生ファイルではありません。刻印が無く、手元の1枚を見ても
いつのものか分からないためです）。

1. `Text2Frame.js` / `Frame2Text.js` の `@help` 内 Version 節と、ファイル冒頭の
   `// Version` コメントに変更履歴を追記する。
2. `package.json` の `version` を上げる（刻印の `version` はここを読みます）。
3. [README.md](README.md) のダウンロードバッジ（先頭付近）のリンク先バージョンを差し替える。
   `https://github.com/yktsr/Text2Frame-MV/releases/download/<version>/Text2Frame.js`
4. コミットしてタグを打つ。既存のタグはバージョンそのまま（`2.2.4` など）:
   ```bash
   git tag 2.3.0
   git push origin 2.3.0
   ```
5. GitHub Releases を作成し、`Text2Frame.js` と `Frame2Text.js` を添付する。
   バッジのリンクはこの添付ファイルを指しています。

> 注意: バッジのリンク先タグと実際のタグがずれると、README の Download が 404 になります。
> リリースのたびに README のバッジが指すタグを確かめてください。

---

## B. npm パッケージ

### B-1. バンドル（手では何もしない）

`npm run build`（rollup）は **`dist/` に出力します**が、公開されるのは `package.json` の
`files` に並んだ**ルートの** `Text2Frame.cjs.js` / `Text2Frame.es.mjs` / `Text2Frame.umd.js`
です。この3つは**コミットしていません**（生成物なので `.gitignore` 済み）。

手で作り直す必要はありません。`prepack` が `npm pack` と `npm publish` の両方で
`build:dist` を走らせ、`tools/pack-all.sh` がルートへ写してから tarball を作ります。
入っていることは `pack:all` が数えて確かめ、`release/MANIFEST.txt` の `checks` に出ます。

```
checks
  cjs/es/umd in tarball         : OK (3 files, built this run)
  db/ in tarball                : OK (15 files, built this run)
```

`main` は生の `Text2Frame.js` なので `require('@yktsr/text2frame-mv')` はこの3つに依りません。

### B-1b. `db/`（同じ仕掛け、別の元）

ルートの `db/` も**コミットしていない生成物**で、元は `vscode-extension/out/db/`（TypeScript の
コンパイル結果）です。MCP の逆引き `t2f_usages` が借りている純粋な層で、`.vsix` には
`out/db/` として既に入っていますが、npm の tarball には写さないと入りません。

**だから公開には拡張の依存が必要です。** ルートの `npm ci` は入れません（ロックファイルが別）。

```bash
cd vscode-extension && npm ci
```

これを忘れると `prepack` の `build:db` が止まり、同じ指示を出します。何ファイル写すかを知っているのは
`tools/copy-db.js` だけで（`pack:all` はそれが言った数と tarball を突き合わせます）、あちらは
**`db/` の外を読む require が無いこと**も機械で確かめます。これが無いと、拡張側で import を
1つ足した日に、リポジトリも `.vsix` も緑のまま npm の利用者だけが道具を1つ失います。

### B-2. 中身を確認する

```bash
npm publish --dry-run
```

30ファイル・展開後 約4.3MB が出れば想定どおりです（db/ の15を含みます）。`files` に無いものは入りません
（`test/`、`tools/`、`vscode-extension/`、`dist/` は対象外）。

### B-3. 公開

```bash
npm publish        # publishConfig.access = public 済み
```

---

## C. VS Code 拡張

すべて **`vscode-extension/` で**実行します。Node は **v20 系**（`vsce` 3.x が Node >= 20 必須）。

```bash
cd vscode-extension
```

### C-0. 前提（初回のみ）

- Marketplace の publisher を作成済み: https://marketplace.visualstudio.com/manage
- Azure DevOps の Personal Access Token（scope = **Marketplace > Manage**）
- `package.json` の `publisher` が登録済み publisher ID と一致していること
- （任意）Open VSX で出すならそのアカウントとトークン

### C-1. バージョンと種別

VS Code の慣例で **奇数マイナーが pre-release、偶数マイナーが安定版**です。

| 種別 | 例 | フラグ |
| --- | --- | --- |
| pre-release | `0.1.0`, `0.1.1` | `--pre-release` |
| 安定版 | `0.2.0` | （なし） |

`package.json` の `version` を上げ、[CHANGELOG.md](vscode-extension/CHANGELOG.md) に追記します。

### C-2. パッケージング

`vsce package` が `vscode:prepublish`（`npm run compile`）を自動で回し、**そのときのルートの
`Text2Frame.js` / `Frame2Text.js` / `t2f-mcp.js` ほかを `lib/` に取り込みます**（`compile` が
`bundle-compiler` まで含みます）。拡張はこの同梱コピーで動くので、**プラグイン本体を直したら
拡張も出し直す必要があります**。

```bash
npx @vscode/vsce package --pre-release --baseImagesUrl https://github.com/yktsr/Text2Frame-MV/raw/HEAD/vscode-extension
# 安定版は --pre-release を付けない
# → text2frame-language-support-<version>.vsix
```

README の画像（`docs/images`）は `.vsix` に入れず、Marketplace では GitHub から読みます。
`--baseImagesUrl` を付けないと、画像の URL がリポジトリの直下を指して表示されません。
`HEAD` は既定のブランチ（`master`）なので、**画像を `master` に入れてから公開します**。

同梱コンパイラが最新か:

```bash
unzip -p text2frame-language-support-*.vsix extension/lib/Frame2Text.js | grep -c buildPullText
```

### C-3. 公開

```bash
# 生成済みの .vsix をそのまま出す(pre-release フラグは .vsix に内包済み)
npx @vscode/vsce publish --packagePath text2frame-language-support-<version>.vsix -p <PAT>

# 対話ログインしておく場合
npx @vscode/vsce login <publisher>
npx @vscode/vsce publish --pre-release --baseImagesUrl https://github.com/yktsr/Text2Frame-MV/raw/HEAD/vscode-extension

# Open VSX(任意)
npx ovsx publish text2frame-language-support-<version>.vsix -p <OPENVSX_TOKEN>
```

`.vsix` は成果物なのでコミット不要です。`package.json` と `CHANGELOG.md` をコミットして
タグを打ちます（プラグイン側のタグと混ざらないよう接頭辞を付けます）:

```bash
git commit -m "chore(vscode): release v<version> (pre-release)"
git tag vscode-v<version>
```

---

## D. ローカルでの動作確認（npx）

公開前に、**利用者と同じ入り口**で触るための手順です。3通りあります。

### D-1. tarball を作って別プロジェクトへ入れる（本番に一番近い）

`files` の絞り込みまで含めて本番と同じものを検証できます。**公開前はこれを推奨**します。

```bash
# リポジトリルートで tarball を作る
npm pack --pack-destination /tmp/t2f-check
# → yktsr-text2frame-mv-<version>.tgz

# 使う側のプロジェクトを用意して入れる
mkdir -p /tmp/t2f-check/proj && cd /tmp/t2f-check/proj
npm init -y
npm install ../yktsr-text2frame-mv-<version>.tgz
```

`node_modules/.bin/` に `text2frame` / `frame2text` / `t2f-sync` / `t2f-mcp` の4つが並べば成功です。
あとは `data/Map001.json` と `data/CommonEvents.json` のあるプロジェクトで:

```bash
npx frame2text --mode batch --data-dir data --text-dir text   # 取り出し
npx text2frame --mode batch --text-dir text                               # 反映
npx t2f-sync --help                                                       # 双方向同期
npx t2f-mcp --help                                                        # MCP サーバ(使い方が出るだけ。サーバは始まらない)
```

`frame2text` / `text2frame` は結果を JSON で標準出力に出します。`"failed": 0` と、
`text/ja/` にファイルが出ていることを確認してください。

### D-2. インストールせずに tarball から直接動かす（手早い確認）

CLI のヘルプや1コマンドだけ見たいときはこれで十分です。

```bash
npx -y -p /tmp/t2f-check/yktsr-text2frame-mv-<version>.tgz frame2text --help
```

### D-3. 作業ツリーへ symlink する（開発中のループ）

`npm link` は作業ツリーへの symlink なので、**ソースを直すとそのまま反映されます**。
`npm pack` をやり直す必要がありません。ただし `files` の絞り込みは効かないので、
「公開物に入っているか」の確認には使えません。

```bash
cd /tmp/t2f-check/proj
npm link /path/to/Text2Frame-MV
npx t2f-sync --help
```

### D-4. VS Code 拡張

`.vsix` を実 VS Code に入れて確認します（`code` コマンドが必要）。

```bash
code --install-extension text2frame-language-support-<version>.vsix
```

見るところ:

- 翻訳セット作成 → 編集 → 翻訳デプロイ
- 反映の差分警告が「Block changed / Block removed」を出し分けている
- 取り出し（統合）で、目印が残っているときに見送りの案内が出る
- 衝突が残っているあいだ `.t2f-base` が進んでいない
- シンタックスハイライトと補完

### D-5. ゲーム内（プラグインとして）

CLI では通らない経路（NW.js、`$gameMessage` への出力、プラグインコマンドの引数順）は
実プロジェクトでしか確認できません。`js/plugins/` に `Text2Frame.js` / `Frame2Text.js` を
置いて、少なくとも次を通してください。

- `BATCH_EXPORT_MESSAGES_TO_FOLDER`（第1引数が取り出しのしかた）
- `BATCH_IMPORT_MESSAGES_FROM_FOLDER`（第1引数が反映のしかた）
- 反映後に「セーブせずに開き直してください」が**1回だけ**出ること

---

## チェックリスト

共通:

- [ ] `npm run lint` / `npm test` / `npm run test_frame2text` / `npm run audit:prod` がクリーン
- [ ] 変更履歴を追記した（プラグインは `@help` の Version 節、拡張は `CHANGELOG.md`）

プラグイン:

- [ ] `package.json` の `version` を更新
- [ ] README のダウンロードバッジのバージョンを更新
- [ ] タグを打ち、Release に `Text2Frame.js` / `Frame2Text.js` を添付

npm:

- [ ] `release/MANIFEST.txt` の `cjs/es/umd in tarball` が OK（`prepack` が作るので手では触らない）
- [ ] `npm publish --dry-run` の中身を確認
- [ ] tarball を別プロジェクトへ入れて4つの CLI を実行（D-1）

VS Code 拡張:

- [ ] `version` を更新（pre-release は奇数マイナー）
- [ ] `publisher` が登録済み ID と一致
- [ ] `icon.png`（128x128）がある
- [ ] `engines.vscode` の範囲が妥当
- [ ] 同梱 `lib/` が最新のプラグイン本体になっている
- [ ] ローカル `.vsix` で動作確認済み（D-4）
