#!/usr/bin/env node
/*
 * t2f-sync — テキストとゲームデータを双方向に同期するコントローラ。
 *
 * Text2Frame.js / Frame2Text.js は「ライブラリ」として使い、ここが双方向を所有する。
 * 1プロセスが双方向を持つので「自分が書いたファイル」を確実に識別でき、
 * text -> game -> text の無限ループを防げる(内容ハッシュで自分の書き込みを無視)。
 *
 * 注意: RPGツクールはプロジェクト保存時に data/*.json を丸ごと書き戻すため、
 * エディタを開いたまま push した内容は保存操作で失われることがある。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const T2F = require('./Text2Frame.js')
const F2T = require('./Frame2Text.js')

const sha1 = function (s) { return crypto.createHash('sha1').update(String(s)).digest('hex') }
const pad3 = function (n) { return ('000' + String(n)).slice(-3) }
const mapFileName = function (mapId) { return 'Map' + pad3(mapId) + '.json' }

const readIfExists = function (p) {
  try { return fs.readFileSync(p, 'utf8') } catch (e) { return null }
}

/* 自分が書いたファイルを内容ハッシュで覚えておき、その変更イベントは無視する。 */
function createEchoGuard () {
  const own = new Map()
  return {
    record: function (absPath, content) { own.set(path.resolve(absPath), sha1(content)) },
    recordFile: function (absPath) {
      const c = readIfExists(absPath)
      if (c !== null) own.set(path.resolve(absPath), sha1(c))
    },
    // 自分の書き込みが原因のイベントなら true(記録は消費する)
    isEcho: function (absPath) {
      const key = path.resolve(absPath)
      if (!own.has(key)) return false
      const cur = readIfExists(key)
      if (cur !== null && own.get(key) === sha1(cur)) { own.delete(key); return true }
      own.delete(key)
      return false
    }
  }
}

/* ---------- push: text -> game ---------- */

function pushFile (textPath, opts) {
  const o = opts || {}
  const root = o.root || process.cwd()
  const dataDir = path.resolve(root, o.dataDir || 'data')
  const raw = readIfExists(textPath)
  if (raw === null) return { ok: false, textPath, error: 'text not readable' }
  const parsed = T2F.parseFrontMatter(raw)
  if (!parsed.meta || !parsed.meta.kind) return null // front matter 無しは対象外
  const meta = parsed.meta
  const kind = String(meta.kind).toLowerCase()

  // applyTextFile はモジュール位置基準でデータを探すため、明示的に渡す。
  const applyOpts = {
    textPath: path.resolve(textPath),
    strategy: o.strategy || 'merge',
    baseRoot: root,
    background: o.background,
    windowPosition: o.windowPosition,
    /* 統合の書き戻しは取り出しと同じ書き方にする。違うと、ツクールで保存するたびに
     * 取り出しが書き方を直し、次の反映が戻す、を繰り返す。 */
    englishTag: o.englishTag,
    omitDefaults: o.omitDefaults,
    isDebug: !!o.verbose
  }
  if (kind === 'common') applyOpts.commonEventPath = path.join(dataDir, 'CommonEvents.json')
  else if (meta.mapId) applyOpts.mapPath = path.join(dataDir, mapFileName(meta.mapId))

  const res = T2F.applyTextFile(applyOpts)
  if (res.ok && res.dataPath && o.guard) o.guard.recordFile(res.dataPath)
  // 統合の結果はテキストにも書き戻る。記録しないと 反映 -> 書き戻し -> 反映 と回る。
  if (res.ok && res.writtenBack && res.writeBackPath && o.guard) o.guard.record(res.writeBackPath, res.writeBackText)
  return res
}

/* ---------- pull: game -> text ---------- */

function pullTarget (target, opts) {
  const o = opts || {}
  const root = o.root || process.cwd()
  const dataDir = path.resolve(root, o.dataDir || 'data')
  /* 畳み方は Frame2Text 側の1か所(toFlag)に任せる。ここで真偽値にすると、文字列の
   * 'false' を渡されたとき truthy のまま通ってしまう(CLI は 303 で畳んでから渡す)。 */
  const englishTag = o.englishTag
  const strategy = o.strategy || 'merge'
  /* 書き先は「同じ行き先のテキストが既にあればその場所」。利用者が付けた名前のまま書き続ける。
   * 索引は呼び出し側(pullDataFile / syncOnce)が1回だけ作って渡す。 */
  const textDir = path.resolve(root, o.textDir || 'text')
  const index = o.index || F2T.indexTexts(textDir)
  if (index.duplicates && index.duplicates[target.key]) {
    return { ok: false, textPath: index.duplicates[target.key][0], error: '行き先が同じテキストが複数あります: ' + index.duplicates[target.key].join(' / ') }
  }
  const textPath = F2T.outPathFor(textDir, index, target)

  let list = []
  if (target.kind === 'event') {
    const map = JSON.parse(fs.readFileSync(path.join(dataDir, mapFileName(target.mapId)), 'utf8'))
    const ev = map.events[Number(target.eventId)]
    const page = ev && ev.pages && ev.pages[Number(target.pageId) - 1]
    if (!page) return { ok: false, textPath, error: 'event/page not found' }
    list = page.list || []
  } else {
    const ce = JSON.parse(fs.readFileSync(path.join(dataDir, 'CommonEvents.json'), 'utf8'))
    if (!ce[Number(target.commonEventId)]) return { ok: false, textPath, error: 'common event not found' }
    list = ce[Number(target.commonEventId)].list || []
  }

  // 本文の組み立ては Frame2Text の buildPullText に一本化する(プラグイン/CLI と同じ挙動)。
  const existing = readIfExists(textPath)
  // 祖先の鍵は宛先で決まる(テキストの名前を変えても同じ祖先を使う)。
  const id = T2F.baseIdForTarget(textPath, root, target)
  const entryStrategy = String(strategy).toLowerCase() === 'overwrite' ? 'overwrite' : 'merge'
  const built = F2T.buildPullText({
    gameRoot: path.dirname(dataDir),
    background: o.background,
    windowPosition: o.windowPosition,
    omitDefaults: o.omitDefaults,
    list,
    englishTag,
    strategy: entryStrategy,
    existingText: existing || '',
    baseText: (entryStrategy === 'merge' && T2F.readBaseText(root, id.key)) || '',
    fallbackHeader: F2T.renderFrontMatter(target, target.kind)
  })
  // 目印をまたいだ統合はできない(目印ごと再マージして二重化するため)。上書きなら取り出せる。
  if (built.skipped) {
    console.warn('[pull] skipped: cannot merge across unresolved conflict markers in the ' + built.skipped + '. ' +
      (built.skipped === 'game'
        ? 'Resolve them in the editor, or pull with --strategy overwrite and resolve in the text: '
        : 'Resolve them in the text, then push: ') + textPath)
    return { ok: true, textPath, skipped: built.skipped }
  }
  const conflicts = built.conflicts || 0
  const markers = !!built.markers

  /* 先にゲームへ書く。書けなければテキストも祖先も触らない。
   * 書いたものは自分の書き込みとして記録する(見張りが拾って回り続けないように)。 */
  const wrote = F2T.writeBackToGame(built.writeBack, target, {
    mapPath: target.kind === 'event' ? path.join(dataDir, mapFileName(target.mapId)) : undefined,
    commonEventPath: target.kind === 'common' ? path.join(dataDir, 'CommonEvents.json') : undefined
  })
  if (!wrote.ok) return { ok: false, textPath, error: wrote.error }
  if (wrote.dataPath && o.guard) o.guard.recordFile(wrote.dataPath)

  const written = built.text
  // ゲームへ書いたときは、テキストが同じでも祖先を進める(下まで通す)。
  if (existing === written && !wrote.dataPath) return { ok: true, textPath, unchanged: true, conflicts, markers }

  const dir = path.dirname(textPath)
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(textPath, written, 'utf8')
  if (o.guard) o.guard.record(textPath, written)
  if (conflicts) {
    console.warn('[pull] ' + conflicts + ' conflict(s) written into the game ' +
      '(resolve the markers in the editor, then pull again): ' + textPath)
  }
  // コメント行(%)は元の位置へ戻すが、周りが大きく変わると位置があやしくなる。消えてはいない。
  if (built.approximate) {
    console.warn('[pull] ' + built.approximate + ' comment line(s) may have moved (nothing lost): ' + textPath)
  }
  const pullWarnings = built.warnings || []
  pullWarnings.forEach(function (w) { console.warn('[pull] ' + w + ': ' + textPath) })
  // 祖先に目印が入ると次回の 3-way がそれを再マージするので、そのときだけ進めない。
  // 衝突しただけなら進める(目印はゲームのみ)。据え置くと、ツクールで解決したあとの
  // 取り出しで同じ衝突が再発する。
  if (markers) {
    console.warn('[pull] exported with unresolved markers; .t2f-base not updated ' +
      '(resolve the markers in the text, then push with --strategy overwrite): ' + textPath)
  } else {
    try {
      // 祖先は buildPullText が決めた側(書き戻したならテキストに書いた内容、でなければゲーム)。
      T2F.saveBaseText(root, id.key, built.baseText)
    } catch (e) { /* best effort */ }
  }
  return { ok: true, textPath, conflicts, markers }
}

function pullDataFile (dataFile, opts) {
  const o = opts || {}
  const root = o.root || process.cwd()
  const dataDir = path.resolve(root, o.dataDir || 'data')
  // 索引はこのファイルぶんで1回だけ作る(1件ごとに走査し直さない)。
  const withIndex = Object.assign({}, o, { index: o.index || F2T.indexTexts(path.resolve(root, o.textDir || 'text')) })
  /* 範囲の既定は custom(見出し情報付きテキストだけ)。ツクールでイベントを足すたびに
   * テキストが増えないようにするため。--scope で変えられる。 */
  const targets = F2T.enumerateTargets(dataDir, { onlyFile: dataFile, scope: withIndex.scope || 'custom', index: withIndex.index })
  return targets.map(function (t) { return pullTarget(t, withIndex) })
}

/* ---------- one-shot ---------- */

function walkTextFiles (dir) {
  const out = []
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let st
    try { st = fs.statSync(cur) } catch (e) { continue }
    if (st.isDirectory()) fs.readdirSync(cur).forEach(function (n) { stack.push(path.join(cur, n)) })
    else if (st.isFile() && /\.txt$/i.test(cur)) out.push(cur)
  }
  return out.sort()
}

function syncOnce (opts) {
  const o = opts || {}
  const root = o.root || process.cwd()
  const dir = o.direction || 'both'
  const dataDir = path.resolve(root, o.dataDir || 'data')
  const textRoot = path.resolve(root, o.textDir || 'text')
  const results = { pulled: [], pushed: [] }

  if (dir === 'pull' || dir === 'both') {
    let files = []
    try { files = fs.readdirSync(dataDir).filter(function (f) { return /^(Map\d+|CommonEvents)\.json$/i.test(f) }) } catch (e) { files = [] }
    // 索引は一度きりの同期で1回だけ作る。
    const withIndex = Object.assign({}, o, { index: F2T.indexTexts(textRoot) })
    files.sort().forEach(function (f) {
      pullDataFile(path.join(dataDir, f), withIndex).forEach(function (r) { results.pulled.push(r) })
    })
  }
  if (dir === 'push' || dir === 'both') {
    walkTextFiles(textRoot).forEach(function (f) {
      const r = pushFile(f, o)
      if (r) results.pushed.push(r)
    })
  }
  return results
}

module.exports = { pushFile, pullTarget, pullDataFile, syncOnce, createEchoGuard }

/* ---------- CLI ---------- */

if (require.main === module) {
  const { Command } = require('commander')

  const help_text = `
===== Manual =====
    NAME
       t2f-sync - テキストとゲームのデータを双方向にそろえる
    SYNOPSIS
        npx t2f-sync start [options]
        npx t2f-sync once [options]
    DESCRIPTION
        npx t2f-sync start
          テキストとゲームの同期を始めます(プラグインコマンドの START_DATA_SYNC と同じです)。
          最初にゲームからの取り出しとゲームへの反映を一度ずつ行って両方をそろえ、
          そのあとは両方を見張り、変わった側からもう一方へ自動で写します。Ctrl-C で止まります。
          例1: $ npx t2f-sync start

          --direction で向きを選べます。(既定は both)
            both … 両方向
            push … テキスト -> ゲームだけ
            pull … ゲーム -> テキストだけ
          例2: $ npx t2f-sync start --direction push

          ネットワーク上のフォルダや WSL で変更を拾えないときは --poll を付けてください。
          例3: $ npx t2f-sync start --poll

        npx t2f-sync once
          一度だけそろえて終わります。見張りはしません。
          例1: $ npx t2f-sync once
          例2: $ npx t2f-sync once --direction pull --text-dir text-en

        start と once で共通の指定
          テキストの場所は --text-dir、データの場所は --data-dir で変更できます。(既定は text / data)
          プロジェクトの外から実行するときは --root でプロジェクトの場所を指定してください。
          テキスト・データ・統合用の情報(.t2f-base)は、すべてこの場所を基準に決まります。
          (既定は実行時のカレントディレクトリ)
          例: $ npx t2f-sync start --root /path/to/project

          --background と --window-position で会話の背景と位置の既定値を指定できます。
          取り出しと反映の両方に使います。省略するとゲームの設定に従います。
          --omit-default-tags true/false で、取り出し時に既定と同じタグを省くか指定できます。
          例: $ npx t2f-sync start --background Transparent --window-position Top --omit-default-tags true

          -s / --strategy でそろえ方を選べます。(既定は merge)
            merge     … 「統合」。両方の編集を残して合わせます。同じ所を両方で変えていたときは、
                        写す元の側に両方の版と衝突の目印を入れます。
            overwrite … 「上書き」。写す先の内容を、写す元の内容で置き換えます。

          注意: RPGツクールでプロジェクトを保存すると data/*.json が丸ごと書き直され、
          反映した内容が失われます。同期している間、ツクールのエディタは閉じてください。
`

  const common = function (cmd) {
    return cmd
      .option('--direction <both|push|pull>', 'sync direction', /^(both|push|pull)$/i, 'both')
      .option('-t, --text-dir <dir>', 'text base directory', 'text')
      .option('-d, --data-dir <dir>', 'game data directory', 'data')
      .option('--root <dir>', 'project root for data/, text/ and .t2f-base (default: current directory)')
      .option('-s, --strategy <merge|overwrite>', 'sync strategy', /^(merge|overwrite)$/i, 'merge')
      /* 既定を置かない。置くと「指定なし」が言えなくなり、そのゲームの
       * Frame2Text の設定に従う道が消える。 */
      .option('-w, --english_tag <true/false>', 'english tag on pull (default: ask the game)')
      .option('--background <name>', 'default message background on pull and push (default: ask the game)')
      .option('--window-position <name>', 'default message position on pull and push (default: ask the game)')
      .option('--omit-default-tags <true/false>', 'omit default tags on pull (default: ask the game)')
      .option('--scope <all|nonempty|conversation|custom>', 'which events to pull (default: custom = only texts with front matter)', /^(all|nonempty|conversation|custom)$/i, 'custom')
      .option('-v, --verbose', 'debug mode', false)
  }

  const run = function (options, watch) {
    /* テキスト・データ・祖先(.t2f-base)はすべてここから決まる。既定は cwd なので、
     * プロジェクト直下で流す通常の使い方は今までと同じ。Text2Frame.js の --root と同じ意味。 */
    const root = options.root ? path.resolve(options.root) : process.cwd()
    const guard = createEchoGuard()
    const opts = {
      root,
      dataDir: options.dataDir,
      textDir: options.textDir,
      strategy: String(options.strategy).toLowerCase(),
      scope: String(options.scope || 'custom').toLowerCase(),
      englishTag: options.english_tag === undefined ? undefined : String(options.english_tag) !== 'false',
      background: options.background,
      windowPosition: options.windowPosition,
      omitDefaults: options.omitDefaultTags,
      direction: String(options.direction).toLowerCase(),
      verbose: options.verbose,
      guard
    }
    // 対象が無くても明示された値を検証し、同期の途中で失敗しないようにする。
    T2F.compile('', { gameRoot: root, background: opts.background, windowPosition: opts.windowPosition })

    /* 根の外にあるテキストやデータは、祖先だけが根の側に取り残される。さらに根の外の
     * テキストは祖先の鍵が「フォルダ名/ファイル名」に丸められ、別プロジェクトと取り合う。
     * どちらも黙って起きるため入口で知らせる(Text2Frame.js の CLI と同じ扱い)。 */
    const outsideRoot = [];
    [['text', options.textDir], ['data', options.dataDir]].forEach(function (pair) {
      const abs = path.resolve(root, pair[1])
      const r = path.relative(root, abs)
      if (r && (path.isAbsolute(r) || r.split(path.sep)[0] === '..')) outsideRoot.push(pair[0] + ': ' + abs)
    })
    if (outsideRoot.length > 0) {
      console.warn('[warn] 次のパスが --root の外にあります / outside the project root (root: ' + root + ')')
      outsideRoot.forEach(function (line) { console.warn('       ' + line) })
      console.warn('  祖先(.t2f-base)は root 側に作られます。次の反映が祖先なし(テキストが正)に落ち、' +
        'テキストに書いていないゲーム側の変更が消えることがあります。--root でプロジェクトの場所を指定してください。' +
        ' / pass --root <project dir>')
    }

    const stamp = function () {
      const d = new Date()
      const p = function (n) { return ('0' + n).slice(-2) }
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
    }
    const rel = function (p) { return path.relative(root, p) || p }

    const reportPull = function (r) {
      if (!r.ok) { console.log('[' + stamp() + '] PULL  ' + rel(r.textPath) + '  FAIL  ' + r.error); return }
      if (r.unchanged) return
      console.log('[' + stamp() + '] PULL  ' + rel(r.textPath) + '  OK' +
        (r.conflicts ? '  (' + r.conflicts + ' conflict(s) written into the game; resolve them in the editor)' : ''))
    }
    const reportPush = function (r) {
      if (!r.ok) { console.log('[' + stamp() + '] PUSH  ' + rel(r.textPath) + '  FAIL  ' + r.error); return }
      const w = r.warnings && r.warnings.length ? '  (' + r.warnings.length + ' warnings)' : ''
      console.log('[' + stamp() + '] PUSH  ' + rel(r.textPath) + ' -> ' + rel(r.dataPath || '?') + '  OK' + w +
        (r.conflicts ? '  (' + r.conflicts + ' conflict(s) written into the text; resolve them there)' : ''))
      if (r.warnings) r.warnings.forEach(function (x) { console.log('[' + stamp() + ']   warn: ' + x) })
    }

    const initial = syncOnce(opts)
    initial.pulled.forEach(reportPull)
    initial.pushed.forEach(reportPush)
    const failed = initial.pulled.concat(initial.pushed).filter(function (r) { return !r.ok }).length
    console.log('[' + stamp() + '] initial sync: ' + initial.pulled.length + ' pulled, ' +
      initial.pushed.length + ' pushed, ' + failed + ' failed (direction=' + opts.direction + ', strategy=' + opts.strategy + ')')
    if (failed > 0 && !watch) process.exitCode = 1

    if (watch) {
      let chokidar
      try { chokidar = require('chokidar') } catch (e) {
        throw new Error('chokidar is required for start. Run: npm install')
      }
      const textRoot = path.resolve(root, opts.textDir)
      const dataDir = path.resolve(root, opts.dataDir)
      const usePolling = !!options.poll || /wsl\.localhost|[/\\]mnt[/\\]/.test(root)
      const debounceMs = parseInt(options.debounce, 10) || 250
      const timers = {}
      const schedule = function (key, fn) {
        if (timers[key]) clearTimeout(timers[key])
        timers[key] = setTimeout(function () { delete timers[key]; fn() }, debounceMs)
      }

      const watched = []
      if (opts.direction === 'push' || opts.direction === 'both') watched.push(textRoot)
      if (opts.direction === 'pull' || opts.direction === 'both') watched.push(dataDir)

      const watcher = chokidar.watch(watched, {
        usePolling,
        interval: 300,
        awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
        ignoreInitial: true
      })

      watcher.on('all', function (event, file) {
        if (event !== 'add' && event !== 'change') return
        const abs = path.resolve(file)
        const inText = abs.indexOf(textRoot + path.sep) === 0
        const inData = abs.indexOf(dataDir + path.sep) === 0
        if (inText && !/\.txt$/i.test(abs)) return
        if (inData && !/^(Map\d+|CommonEvents)\.json$/i.test(path.basename(abs))) return
        if (guard.isEcho(abs)) return // 自分の書き込みが原因 -> ループさせない
        schedule(abs, function () {
          if (guard.isEcho(abs)) return
          if (inText) { const r = pushFile(abs, opts); if (r) reportPush(r) } else if (inData) { pullDataFile(abs, opts).forEach(reportPull) }
        })
      })

      console.log('[watch] ' + watched.map(rel).join(' + ') + ' を監視中 (direction=' + opts.direction +
        ', strategy=' + opts.strategy + (usePolling ? ', polling' : '') + ')  Ctrl-C で終了')
      if (opts.direction !== 'pull') {
        console.log('[watch] 注意: RPGツクールでプロジェクトを保存すると data/*.json が丸ごと書き戻され、反映済みの内容が失われることがあります。')
      }
      process.on('SIGINT', function () {
        console.log('\n[watch] stopping...')
        watcher.close().then(function () { process.exit(0) })
      })
    }
  }

  const program = new Command()
  program
    .name('t2f-sync')
    .description('テキストとゲームデータを双方向に同期する (Text2Frame / Frame2Text のコントローラ)')
    .usage('<start|once> [options]')
  common(program.command('start')
    .description('sync once, then keep watching both sides (same as START_DATA_SYNC)'))
    .option('--debounce <ms>', 'debounce window for watching', '250')
    .option('--poll', 'force polling (network/WSL paths)', false)
    .action(function (options) { run(options, true) })
  common(program.command('once')
    .description('sync once and exit'))
    .action(function (options) { run(options, false) })
  program.addHelpText('after', help_text)
  // 引数なしで同期を始めない。text2frame / frame2text と同じく使い方を出す。
  if (process.argv.length <= 2) program.help()
  program.parse()
}
