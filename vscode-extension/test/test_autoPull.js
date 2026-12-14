const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')
const T2F = require('../../Text2Frame.js')
const F2T = require('../../Frame2Text.js')
const { decideAutoPull, readTargetList } = require('../out/autoPull')

/* ツクールで保存したものを読み戻すかどうか。
 *
 * 試すゲームは、日本語タグ・既定の背景が「透明」にしてある。過去に「反映と取り出しで書き方が
 * 違う」「そのゲームの設定を読まずに補う」の2つで静かに壊れた形なので、どの検査もここを通す。 */
const mods = {
  compile: T2F.compile,
  commandsEqual: T2F.commandsEqual,
  parseFrontMatter: T2F.parseFrontMatter,
  buildPullText: F2T.buildPullText
}
const bottom = { code: 0, indent: 0, parameters: [] }
const message = (lines) => [{ code: 101, indent: 0, parameters: ['', 0, 2, 2, ''] }]
  .concat(lines.map((l) => ({ code: 401, indent: 0, parameters: [l] })))
const target = { kind: 'event', mapId: '1', eventId: '1', pageId: '1' }

describe('reading a save in RPG Maker back into the text', function () {
  let root
  let dataDir
  let mapPath
  let textPath
  let basePath
  let cwd

  const writeMap = (list) => fs.writeFileSync(mapPath, JSON.stringify({
    events: [null, { id: 1, name: 'EV001', pages: [{ list: list.concat([bottom]) }] }]
  }))
  const mapList = () => JSON.parse(fs.readFileSync(mapPath, 'utf8')).events[1].pages[0].list
  const editGame = (from, to) => {
    const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
    map.events[1].pages[0].list.forEach((c) => { if (c.code === 401 && c.parameters[0] === from) c.parameters[0] = to })
    fs.writeFileSync(mapPath, JSON.stringify(map))
  }
  const editText = (from, to) => fs.writeFileSync(textPath, fs.readFileSync(textPath, 'utf8').replace(from, to))
  const apply = () => {
    const r = T2F.applyTextFile({ textPath, mapPath, baseRoot: root, gameRoot: root, strategy: 'merge' })
    expect(r.ok, r.error).to.equal(true)
    return r
  }
  const decide = (extra) => {
    const read = readTargetList(dataDir, target)
    expect(read.list, read.error).to.be.an('array')
    return decideAutoPull(mods, Object.assign({
      list: read.list,
      text: fs.readFileSync(textPath, 'utf8'),
      baseText: fs.existsSync(basePath) ? fs.readFileSync(basePath, 'utf8') : '',
      dirty: false,
      gameRoot: root
    }, extra || {}))
  }
  // 取り出す、と決めたときに拡張が書くもの(テキストと祖先だけ)。
  const commit = (d) => {
    fs.writeFileSync(textPath, d.text)
    fs.writeFileSync(basePath, d.baseText)
  }

  beforeEach(function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2f-autopull-'))
    cwd = process.cwd()
    process.chdir(root)
    dataDir = path.join(root, 'data')
    fs.mkdirSync(dataDir)
    fs.mkdirSync(path.join(root, 'js', 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(root, 'js', 'plugins', 'Text2Frame.js'), '')
    fs.writeFileSync(path.join(root, 'js', 'plugins', 'Frame2Text.js'), '')
    fs.writeFileSync(path.join(root, 'js', 'plugins.js'), '$plugins = ' + JSON.stringify([
      { name: 'Text2Frame', status: true, parameters: { 'Default Background': '透明', 'Default Window Position': '下', 'Comment Out Char': '%' } },
      { name: 'Frame2Text', status: true, parameters: { EnglishTag: 'false' } }
    ]) + ';')
    mapPath = path.join(dataDir, 'Map001.json')
    writeMap(message(['はじめの文', 'つぎの文']).concat([{ code: 121, indent: 0, parameters: [1, 1, 0] }]).concat(message(['おわりの文'])))
    fs.writeFileSync(path.join(dataDir, 'CommonEvents.json'), JSON.stringify([null]))
    textPath = path.join(root, 'text', 'map001_event001_page1.txt')
    const pulled = F2T.pullTargetToText({
      dataDir,
      target: F2T.enumerateTargets(dataDir)[0],
      outPath: textPath,
      baseDir: F2T.baseDirForTextDir(root, path.join(root, 'text')),
      strategy: 'merge'
    })
    expect(pulled.ok, pulled.error).to.equal(true)
    basePath = path.join(F2T.baseDirForTextDir(root, path.join(root, 'text')), 'map001_event001_page1.txt')
    expect(fs.existsSync(basePath)).to.equal(true)
  })
  afterEach(function () {
    process.chdir(cwd)
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('does nothing right after an apply from the text', function () {
    editText('つぎの文', 'テキストで直した文')
    apply()

    expect(decide()).to.eql({ action: 'none' })
  })

  it('does nothing when the game file is saved again with the same content', function () {
    fs.writeFileSync(mapPath, JSON.stringify(JSON.parse(fs.readFileSync(mapPath, 'utf8')), null, 1))

    expect(decide()).to.eql({ action: 'none' })
  })

  it('brings an edit made in RPG Maker into the text without writing the game', function () {
    editGame('つぎの文', 'ツクールで直した文')
    const gameBefore = fs.readFileSync(mapPath)

    const d = decide()

    expect(d.action).to.equal('pull')
    expect(d.text).to.contain('ツクールで直した文')
    // 日本語タグのゲームなので、取り出しも日本語で書く
    expect(d.text).to.contain('<スイッチ:')
    // 既定が透明のゲームなので、透明の窓に背景のタグは付かない
    expect(d.text).to.not.match(/<背景|<Background/)
    expect(fs.readFileSync(mapPath).equals(gameBefore)).to.equal(true)
    // そろえたあとは静かになる
    commit(d)
    expect(decide()).to.eql({ action: 'none' })
  })

  it('keeps an edit written in the text and not yet applied, while the game is the same', function () {
    editText('つぎの文', 'まだ反映していない文')

    expect(decide()).to.eql({ action: 'none' })
  })

  it('waits for a manual pull when the text has unapplied edits and the game changed too', function () {
    editText('はじめの文', 'まだ反映していない文')
    editGame('おわりの文', 'ツクールで直した文')
    const gameBefore = fs.readFileSync(mapPath)

    expect(decide()).to.eql({ action: 'skip', reason: 'needsWrite' })
    expect(fs.readFileSync(mapPath).equals(gameBefore)).to.equal(true)
  })

  it('waits when there is no ancestor, instead of overwriting the text with the game', function () {
    fs.unlinkSync(basePath)
    editGame('つぎの文', 'ツクールで直した文')

    expect(decide()).to.eql({ action: 'skip', reason: 'noBase' })
  })

  it('waits when the ancestor is empty but the text is not', function () {
    fs.writeFileSync(basePath, fs.readFileSync(basePath, 'utf8').split('---\n').slice(0, 2).join('---\n') + '---\n')
    editGame('つぎの文', 'ツクールで直した文')

    expect(decide()).to.eql({ action: 'skip', reason: 'noBase' })
  })

  it('waits when the text still has conflict markers', function () {
    // テキストとゲームで同じ所を直して反映 -> 目印がテキストに入る
    editText('つぎの文', 'テキストの版')
    editGame('つぎの文', 'ゲームの版')
    expect(apply().conflicts).to.be.greaterThan(0)
    // そのあとツクールで別の所を直して保存
    editGame('おわりの文', 'ツクールで直した文')

    expect(decide()).to.eql({ action: 'skip', reason: 'markers' })
  })

  it('waits while the text has unsaved edits in the editor', function () {
    editGame('つぎの文', 'ツクールで直した文')

    expect(decide({ dirty: true })).to.eql({ action: 'skip', reason: 'dirty' })
  })

  it('says a half-written file can be read again, instead of throwing', function () {
    fs.writeFileSync(mapPath, fs.readFileSync(mapPath, 'utf8').slice(0, 40))

    const read = readTargetList(dataDir, target)

    expect(read.partial).to.equal(true)
    expect(read.error).to.contain('Map001.json')
  })

  it('reads a common event', function () {
    fs.writeFileSync(path.join(dataDir, 'CommonEvents.json'), JSON.stringify([null, { id: 1, list: message(['共通の文']).concat([bottom]) }]))

    const read = readTargetList(dataDir, { kind: 'common', commonEventId: '1' })

    expect(read.list[1].parameters[0]).to.equal('共通の文')
  })

  it('reads the list of the page it was asked for', function () {
    expect(readTargetList(dataDir, target).list).to.eql(mapList())
  })
})
