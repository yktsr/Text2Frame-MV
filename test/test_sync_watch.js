const chai = require('chai')
const expect = chai.expect
const fs = require('fs')
const path = require('path')
const os = require('os')

// 偽のツクールは本体を読み込む前に置く(読み込み時にパラメータを読むため)。
const { bottom, installEngine, msg } = require('./helpers')
const { shown } = installEngine({ EnglishTag: 'false' })
require('../Text2Frame.js')
require('../Frame2Text.js')

/* 監視は実際の fs.watch とタイマーで動くので、ここだけは本物のファイルを使う。
 * デバウンス(250ms)ぶん待つ必要があるため、待ち時間は余裕をみて取る。 */
describe('START_DATA_SYNC / STOP_DATA_SYNC', function () {
  this.timeout(10000)
  const SETTLE = 900
  // 起きるはずのことを待つ上限。決め打ちの SETTLE より長くしてよい(待つのは起きるまで)。
  const PATIENCE = 5000
  const ARM = 300

  let tmp
  let cwd
  let mainModule

  const mapPath = function () { return path.join(tmp, 'data', 'Map001.json') }
  const textPath = function (key) { return path.join(tmp, 'text', key + '.txt') }
  const ev1 = 'map001_event001_page1'
  const readIf = function (p) { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }
  const texts = function () {
    return JSON.parse(readIf(mapPath())).events[1].pages[0].list
      .filter(function (c) { return c.code === 401 }).map(function (c) { return c.parameters[0] })
  }
  const wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
  /* 見張りが反応するのを待つ。起きるはずのことが起きたらすぐ進み、起きなければ上限まで粘る。
   * 決め打ちで待つより速く、遅い機械では逆に長く待つので取りこぼしにくい。
   * 「起きないこと」を見るときは待ち切るしかないので、そこは wait(SETTLE) のまま。 */
  const until = async function (test) {
    const limit = Date.now() + PATIENCE
    for (;;) {
      let ok = false
      try { ok = !!test() } catch (e) { ok = false }
      if (ok) return true
      if (Date.now() > limit) return false
      await wait(25)
    }
  }

  /* 同期は単独のコマンド。引数は [Direction, TextFolder, Strategy]。
   * データフォルダは data 固定で引数から外した。初回に一括で揃えてから見張りに入る。 */
  const start = function (strategy, direction) {
    shown.length = 0
    Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC',
      [direction || 'both', path.join(tmp, 'text'), strategy || 'merge'])
    return shown.slice()
  }
  /* fs.watch(macOS の FSEvents)は張った直後の変更を取りこぼす。
   * 監視が効き始めるまで少し待ってから変更を起こす。 */
  const startArmed = async function (strategy, direction) {
    const out = start(strategy, direction)
    await wait(ARM)
    return out
  }
  const stop = function () {
    shown.length = 0
    Game_Interpreter.prototype.pluginCommandText2Frame('STOP_DATA_SYNC', [])
    return shown.slice()
  }
  /* 画面幅(半角55)を超えるメッセージは addMessage が自動で折り返すので、
   * 1つの文章が複数行にまたがる。行ごとではなく通しの文字列から探す。 */
  const line = function (out, needle) {
    const all = out.join('')
    return all.indexOf(needle) === -1 ? undefined : all
  }

  beforeEach(function () {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2f-watch-'))
    fs.mkdirSync(path.join(tmp, 'data'))
    fs.writeFileSync(path.join(tmp, 'data', 'Map001.json'), JSON.stringify({
      events: [null, { id: 1, pages: [{ list: msg('こんにちは').concat([bottom]) }] }]
    }), 'utf8')
    fs.writeFileSync(path.join(tmp, 'data', 'Map002.json'), JSON.stringify({
      events: [null, { id: 1, pages: [{ list: msg('やあ').concat([bottom]) }] }]
    }), 'utf8')
    fs.writeFileSync(path.join(tmp, 'data', 'Map003.json'), JSON.stringify({
      events: [null, { id: 1, pages: [{ list: msg('どうも').concat([bottom]) }] }]
    }), 'utf8')
    fs.writeFileSync(path.join(tmp, 'data', 'Map004.json'), JSON.stringify({
      events: [null, { id: 1, pages: [{ list: msg('また').concat([bottom]) }] }]
    }), 'utf8')
    fs.writeFileSync(path.join(tmp, 'data', 'CommonEvents.json'),
      JSON.stringify([null, { id: 1, list: [bottom] }]), 'utf8')
    // .t2f-base は cwd 基準、データは BASE_PATH 基準で解決される。両方 tmp に向ける。
    cwd = process.cwd()
    process.chdir(tmp)
    mainModule = process.mainModule
    process.mainModule = { filename: path.join(tmp, 'game.js') }
    // 監視の前に一度取り出して、見出し付きテキストと祖先をそろえておく(実際の使い方と同じ)。
    Game_Interpreter.prototype.pluginCommandFrame2Text('BATCH_EXPORT_MESSAGES_TO_FOLDER',
      [path.join(tmp, 'text'), 'merge'])
  })

  afterEach(function () {
    try { Game_Interpreter.prototype.pluginCommandText2Frame('STOP_DATA_SYNC', []) } catch (e) { /* ignore */ }
    process.mainModule = mainModule
    process.chdir(cwd)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('reports what it is watching and leaves the watcher running', function () {
    const out = start()

    expect(line(out, '同期を開始しました')).to.contain('both')
    expect(line(out, '監視中')).to.contain('text')
    expect(line(out, '監視中')).to.contain('data')
  })

  // 二重に監視すると同じ変更を2回処理する。開始は冪等にする。
  it('does not start a second watcher while one is running', function () {
    expect(line(start(), '同期を開始しました')).to.be.a('string')

    const out = start()

    expect(line(out, 'すでに動いています')).to.be.a('string')
    expect(line(out, '同期を開始しました')).to.equal(undefined)
    // 1回止めれば止まる(2つ動いていたら1回目の停止で終わらない)。
    expect(line(stop(), '停止しました')).to.be.a('string')
    expect(line(stop(), '動いていません')).to.be.a('string')
  })

  it('stops, and says so when nothing is running', function () {
    start()
    expect(line(stop(), '停止しました')).to.be.a('string')

    expect(line(stop(), '動いていません')).to.be.a('string')
  })

  /* 同期の開始で一括取り出しはしない。始めただけで、頼んでいないテキストが大量にできないようにする。
   * 見張り中も、見出し情報付きテキストだけを更新する。 */
  it('does not pull at start, and says so', function () {
    // テキストのフォルダは残したまま、中身だけ消す(フォルダごと無いと同期は始まらない)。
    fs.readdirSync(path.join(tmp, 'text')).forEach(function (f) { fs.rmSync(path.join(tmp, 'text', f)) })

    const out = start()

    expect(fs.readdirSync(path.join(tmp, 'text'))).to.eql([])
    expect(line(out, 'テキストがまだ無いイベント')).to.be.a('string')
  })

  it('does not make a text for an event that has none', async function () {
    fs.rmSync(textPath('map002_event001_page1'))
    await startArmed()

    // ツクール側でそのマップを直す
    const p = path.join(tmp, 'data', 'Map002.json')
    const map = JSON.parse(readIf(p))
    map.events[1].pages[0].list = msg('ツクールで直した').concat([bottom])
    fs.writeFileSync(p, JSON.stringify(map), 'utf8')
    await wait(SETTLE)

    expect(fs.existsSync(textPath('map002_event001_page1'))).to.equal(false)
  })

  it('applies a text edit to the game', async function () {
    await startArmed()

    fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', 'テキストで直した'), 'utf8')
    await until(function () { return texts()[0] === 'テキストで直した' })

    expect(texts()).to.eql(['テキストで直した'])
  })

  it('pulls a game edit into the text', async function () {
    await startArmed()

    const map = JSON.parse(readIf(mapPath()))
    map.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = 'ツクールで直した'
    fs.writeFileSync(mapPath(), JSON.stringify(map), 'utf8')
    await until(function () { return readIf(textPath(ev1)).indexOf('ツクールで直した') !== -1 })

    expect(readIf(textPath(ev1))).to.contain('ツクールで直した')
  })

  // 反映は data を書き、取り出しは text を書く。エコーガードが無いと
  // 反映 -> data 変更 -> 取り出し -> text 変更 -> 反映 ... と回り続ける。
  it('does not bounce its own writes back and forth', async function () {
    await startArmed()

    fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', '一度だけ'), 'utf8')
    await until(function () { return texts()[0] === '一度だけ' })
    const textAfterPush = readIf(textPath(ev1))
    const dataAfterPush = readIf(mapPath())

    // 反映が書いた data を取り出しが拾って text を書き直す、ということが起きていない。
    await wait(SETTLE)
    expect(readIf(textPath(ev1))).to.equal(textAfterPush)
    expect(readIf(mapPath())).to.equal(dataAfterPush)
    expect(texts()).to.eql(['一度だけ'])
  })

  // ツクールは保存のたびに CommonEvents.json を書く。中身が同じなら、テキストも祖先も
  // 書き直さず、知らせも出さない(出すと保存のたびに全コモンイベントぶん並ぶ)。
  it('writes and reports nothing when the game is saved again with the same content', async function () {
    await startArmed()
    const before = readIf(textPath(ev1))
    const past = new Date(Date.now() - 60 * 1000)
    fs.utimesSync(textPath(ev1), past, past)
    const textTime = fs.statSync(textPath(ev1)).mtimeMs
    const logged = []
    const realLog = console.log
    console.log = function (m) { logged.push(String(m)) }
    try {
      // 中身はそのままで書き直す(ツクールの保存と同じ)
      fs.writeFileSync(mapPath(), JSON.stringify(JSON.parse(readIf(mapPath())), null, 1), 'utf8')
      await wait(SETTLE)
    } finally {
      console.log = realLog
    }

    expect(logged.join('\n')).to.not.contain('[sync] 取り出し')
    expect(readIf(textPath(ev1))).to.equal(before)
    expect(fs.statSync(textPath(ev1)).mtimeMs).to.equal(textTime)
  })

  // ツクールの「プロジェクトの保存」は data/*.json を丸ごと書き戻す。1件ずつ取り出すと
  // 全マップぶん走ってゲームが数秒止まるので、まとまった変更は見送る。
  it('skips the pull when many data files change at once (project save)', async function () {
    await startArmed()
    const warned = []
    const realWarn = console.warn
    console.warn = function (m) { warned.push(String(m)) }
    try {
      ['Map001.json', 'Map002.json', 'Map003.json', 'Map004.json'].forEach(function (f) {
        const p = path.join(tmp, 'data', f)
        const d = JSON.parse(readIf(p))
        d.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = '保存で書き戻った'
        fs.writeFileSync(p, JSON.stringify(d), 'utf8')
      })
      await until(function () { return warned.join('\n').indexOf('プロジェクト保存とみなして') !== -1 })
    } finally {
      console.warn = realWarn
    }

    expect(warned.join('\n')).to.contain('プロジェクト保存とみなして')
    // テキストは書き換わっていない。
    expect(readIf(textPath(ev1))).to.contain('こんにちは')
  })

  // 非同期コールバックから $gameMessage.add を呼ぶと、メッセージ表示中でないタイミングで
  // 積まれて出る場所が読めない。進行状況はコンソールにだけ出す。
  it('reports progress to the console only, never to $gameMessage', async function () {
    await startArmed()
    shown.length = 0

    fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', '静かに反映'), 'utf8')
    await until(function () { return texts()[0] === '静かに反映' })

    expect(texts()).to.eql(['静かに反映'])
    expect(shown).to.eql([])
  })

  // 監視を張る直前に書かれたファイルの変更イベントは、張った後から遅れて届く。
  // 一括取り出しの直後に監視を始めると必ず起きるので、中身が変わっていなければ処理しない。
  // (大きなプロジェクトだと、開始直後に全ファイルの反映が走ってゲームが固まる)
  it('ignores the settling events from files written just before it started', async function () {
    // 一括反映が書いたばかりのファイルがある状態で監視が始まる(必ずこの順になる)。
    // その書き込みを監視が拾い直すと、開始直後に全ファイルぶんの処理が走ってゲームが固まる。
    await startArmed()
    const before = readIf(path.join(tmp, 'data', 'CommonEvents.json'))
    await wait(SETTLE)

    expect(readIf(path.join(tmp, 'data', 'CommonEvents.json'))).to.equal(before)
    expect(texts()).to.eql(['こんにちは'])
  })

  it('honours direction=push: a game edit is not pulled', async function () {
    await startArmed('merge', 'push')

    const map = JSON.parse(readIf(mapPath()))
    map.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = 'ゲームだけの変更'
    fs.writeFileSync(mapPath(), JSON.stringify(map), 'utf8')
    await wait(SETTLE)

    expect(readIf(textPath(ev1))).to.contain('こんにちは')
    expect(readIf(textPath(ev1))).to.not.contain('ゲームだけの変更')
  })

  it('rejects an unknown direction or strategy instead of silently picking one', function () {
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC', ['sideways'])
    }).to.throw(/Unknown direction/)
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC', ['both', 'text', 'rebase'])
    }).to.throw(/Unknown strategy/)
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('BATCH_IMPORT_MESSAGES_FROM_FOLDER', ['text', 'rebase'])
    }).to.throw(/Unknown strategy/)
  })

  /* add は冪等でないので、見張りながら繰り返すと内容が増え続ける。
   * 既定は merge なので、引数に書かない限りここには来ない。
   * add は既知の値なので「知らない値」ではなく「同期では使えない値」だと伝える。 */
  it('refuses add, which would grow the event on every pass', function () {
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC', ['both', 'text', 'add'])
    }).to.throw(/同期の反映方法に add\(末尾に追記\)は使えません/)
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC', ['both', 'text', '末尾に追記'])
    }).to.throw(/同期の反映方法に add\(末尾に追記\)は使えません/)
  })

  // MVのプラグインコマンドは手書きなので、向きも反映方法も日本語で書ける。
  it('takes the direction and the strategy in Japanese', async function () {
    const out = start('統合', '双方向')
    expect(line(out, '同期を開始しました')).to.contain('both')
    stop()

    expect(line(start('統合', 'テキスト→ゲームだけ'), '同期を開始しました')).to.contain('push')
    stop()
    expect(line(start('統合', 'ゲーム→テキストだけ'), '同期を開始しました')).to.contain('pull')
  })

  it('names both spellings when it refuses a direction', function () {
    expect(function () {
      Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC', ['sideways'])
    }).to.throw(/both\(双方向\).*push\(テキスト→ゲームだけ\).*pull\(ゲーム→テキストだけ\)/)
  })

  /* 同期はプラグインパラメータを一切見ない。引数を省くと MZ の @arg と同じ既定になる。
   * 書き戻しはパラメータが off でも always になり、衝突の目印はテキスト側に出る。
   * パラメータを見ていたら目印はゲーム側に入るので、そこで見分けられる。 */
  it('defaults the write-back to always, not to the plugin parameter', function () {
    // 祖先=こんにちは の状態から、テキストとゲームを別々に変えて衝突を作る。
    fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', 'テキストの版'), 'utf8')
    const map = JSON.parse(readIf(mapPath()))
    map.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = 'ゲームの版'
    fs.writeFileSync(mapPath(), JSON.stringify(map), 'utf8')

    // 書き戻しの引数は省く(第4引数なし)。
    Game_Interpreter.prototype.pluginCommandText2Frame('START_DATA_SYNC',
      ['push', path.join(tmp, 'text'), 'merge'])

    const MARKER = '=== どちらかを残し'
    expect(readIf(textPath(ev1)), 'テキストに目印が入る').to.contain(MARKER)
    expect(readIf(mapPath()), 'ゲームには目印が入らない').to.not.contain('どちらかを残し')
  })

  /* 一括反映は見張らない。既定が add(冪等でない)になったので、一括のオプションとして
   * 見張ると同じテキストを繰り返し積み上げてしまう。だから同期は別コマンドにしてある。 */
  it('is not started by the batch import', function () {
    shown.length = 0
    Game_Interpreter.prototype.pluginCommandText2Frame('BATCH_IMPORT_MESSAGES_FROM_FOLDER',
      [path.join(tmp, 'text'), 'merge'])

    expect(line(shown.slice(), '同期を開始しました')).to.equal(undefined)
    expect(line(stop(), '動いていません')).to.be.a('string')
  })

  /* 監視は開始後の変更しか拾わない(seedSettled)。一括の続きとして始めることで、
   * 開始前からある食い違いが必ず先に解消される。これが単独コマンドを畳んだ理由。 */
  it('applies the divergence that existed before it started', async function () {
    fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', '先に直してあった'), 'utf8')

    await startArmed()

    expect(texts()).to.eql(['先に直してあった'])
  })

  // ゲーム→テキストだけの向きでも、同じコマンドで始めて同じコマンドで止まる。
  it('honours direction=pull, and the same stop command stops it', async function () {
    const out = start('merge', 'pull')
    expect(line(out, '同期を開始しました')).to.contain('pull')
    await wait(ARM)

    const map = JSON.parse(readIf(mapPath()))
    map.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = 'ツクールで直した'
    fs.writeFileSync(mapPath(), JSON.stringify(map), 'utf8')
    await until(function () { return readIf(textPath(ev1)).indexOf('ツクールで直した') !== -1 })

    expect(readIf(textPath(ev1))).to.contain('ツクールで直した')
    expect(line(stop(), '停止しました')).to.be.a('string')
  })

  /* 監視中の反映も一括反映と同じ書き戻し設定に従う。目印はテキストだけに入り、
   * ゲームには自分の版だけが書かれる(ツクールで開いてもそのまま遊べる)。 */
  describe('write-back while watching', function () {
    // 祖先=「こんにちは」の状態から、テキストとゲームの同じ場所を別々に変える。
    const diverge = function () {
      const map = JSON.parse(readIf(mapPath()))
      map.events[1].pages[0].list.find(function (c) { return c.code === 401 }).parameters[0] = 'ゲームの変更'
      fs.writeFileSync(mapPath(), JSON.stringify(map), 'utf8')
      fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', 'テキストの変更'), 'utf8')
    }

    it('puts the conflict markers in the text, not in the game', async function () {
      // 監視を張る前に食い違わせ、監視は push だけ(取り出しに拾わせない)。
      diverge()
      await startArmed('merge', 'push')
      fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)) + '\n')
      await until(function () { return readIf(textPath(ev1)).indexOf('=== ゲームの変更 / from game ===') !== -1 })

      expect(readIf(textPath(ev1))).to.contain('=== ゲームの変更 / from game ===')
      expect(texts().join('\n')).to.not.contain('=== ')
    })

    // 書き戻したテキストを自分の書き込みとして記録しないと、監視が拾って反映が再走する。
    it('does not re-run the import on the text it just wrote back', async function () {
      await startArmed('merge', 'both')

      fs.writeFileSync(textPath(ev1), readIf(textPath(ev1)).replace('こんにちは', '一度だけ'), 'utf8')
      await until(function () { return texts()[0] === '一度だけ' })
      const textAfter = readIf(textPath(ev1))
      const dataAfter = readIf(mapPath())

      await wait(SETTLE)
      expect(readIf(textPath(ev1))).to.equal(textAfter)
      expect(readIf(mapPath())).to.equal(dataAfter)
      expect(texts()).to.eql(['一度だけ'])
    })
  })

  // ヘルプに書く名前は必ず case に入れる(一括コマンドで案内と実装がずれた前例がある)。
  it('works under the Japanese command aliases', function () {
    shown.length = 0
    Game_Interpreter.prototype.pluginCommandText2Frame('テキストとゲームの同期を開始',
      ['both', path.join(tmp, 'text'), 'merge'])
    expect(line(shown.slice(), '同期を開始しました')).to.be.a('string')

    shown.length = 0
    Game_Interpreter.prototype.pluginCommandText2Frame('テキストとゲームの同期を停止', [])
    expect(line(shown.slice(), '停止しました')).to.be.a('string')
  })
})
