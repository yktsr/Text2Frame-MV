const chai = require('chai')
const expect = chai.expect
const { bottom, msg, texts } = require('./helpers')
const fs = require('fs')
const os = require('os')
const path = require('path')

// PluginManager は定義しない(非プラグイン分岐)。
require('../Text2Frame.js')
const frame2text = require('../Frame2Text.js')

/* 取り出しは、今と同じ中身のファイルを書き直さない。
 *
 * ツクールは保存のたびに CommonEvents.json を書くので、ゲーム内の同期はそのたびに
 * 全コモンイベントを取り出す。中身が同じでも書き直すと、保存のたびに全部のテキストと
 * 祖先の更新時刻が動き、エディタや VS Code の見張りを起こしていた。 */
describe('pulling what is already in the text', function () {
  let tmp
  let dataDir
  let mapPath
  let textDir
  let cwd

  const target = function () { return frame2text.enumerateTargets(dataDir)[0] }
  const textPath = function () { return path.join(textDir, target().key + '.txt') }
  const basePath = function () {
    return path.join(frame2text.baseDirForTextDir(tmp, textDir), target().key + '.txt')
  }
  const writeMap = function (list) {
    fs.writeFileSync(mapPath, JSON.stringify({
      events: [null, { id: 1, name: 'EV001', pages: [{ list: list.concat([bottom]) }] }]
    }))
  }
  const pull = function (strategy) {
    return frame2text.pullTargetToText({
      dataDir,
      target: target(),
      outPath: textPath(),
      baseDir: frame2text.baseDirForTextDir(tmp, textDir),
      englishTag: true,
      strategy: strategy || 'merge'
    })
  }
  // 書いたかどうかは更新時刻で見る。同じ時刻に収まらないよう過去へずらしておく。
  const age = function (file) {
    const past = new Date(Date.now() - 60 * 1000)
    fs.utimesSync(file, past, past)
    return fs.statSync(file).mtimeMs
  }

  beforeEach(function () {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2f-unchanged-'))
    // 祖先(.t2f-base)の置き場所は cwd 基準。リポジトリを汚さないよう移しておく。
    cwd = process.cwd()
    process.chdir(tmp)
    dataDir = path.join(tmp, 'data')
    textDir = path.join(tmp, 'text')
    fs.mkdirSync(dataDir)
    fs.mkdirSync(textDir)
    mapPath = path.join(dataDir, 'Map001.json')
    writeMap(msg('ゲームの版'))
    fs.writeFileSync(path.join(dataDir, 'CommonEvents.json'), JSON.stringify([null]))
    expect(pull().ok).to.equal(true)
  })
  afterEach(function () {
    process.chdir(cwd)
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('writes neither the text nor the ancestor when nothing changed', function () {
    const textTime = age(textPath())
    const baseTime = age(basePath())

    const r = pull()

    expect(r.ok, r.error).to.equal(true)
    expect(r.unchanged).to.equal(true)
    expect(fs.statSync(textPath()).mtimeMs).to.equal(textTime)
    expect(fs.statSync(basePath()).mtimeMs).to.equal(baseTime)
  })

  it('writes nothing when the game file is saved again with the same content', function () {
    const before = fs.readFileSync(textPath(), 'utf8')
    // ツクールの保存: 中身はそのままで、ファイルだけ書き直される
    fs.writeFileSync(mapPath, JSON.stringify(JSON.parse(fs.readFileSync(mapPath, 'utf8')), null, 1))

    const r = pull()

    expect(r.unchanged).to.equal(true)
    expect(fs.readFileSync(textPath(), 'utf8')).to.equal(before)
  })

  it('writes both when the game changed', function () {
    writeMap(msg('ツクールで直した版'))

    const r = pull()

    expect(r.ok, r.error).to.equal(true)
    expect(r.unchanged).to.equal(false)
    expect(fs.readFileSync(textPath(), 'utf8')).to.contain('ツクールで直した版')
    expect(fs.readFileSync(basePath(), 'utf8')).to.contain('ツクールで直した版')
  })

  it('still writes the ancestor when only the ancestor is missing', function () {
    fs.unlinkSync(basePath())
    const textTime = age(textPath())

    const r = pull('overwrite')

    expect(r.unchanged).to.equal(false)
    expect(fs.existsSync(basePath())).to.equal(true)
    // テキストは同じなので書き直さない
    expect(fs.statSync(textPath()).mtimeMs).to.equal(textTime)
  })

  it('still writes the text when it is missing', function () {
    const outPath = textPath()
    fs.unlinkSync(outPath)

    const r = pull()

    expect(r.ok, r.error).to.equal(true)
    expect(r.unchanged).to.equal(false)
    expect(fs.readFileSync(outPath, 'utf8')).to.contain('ゲームの版')
  })

  it('still writes the game back, and says it changed, when the text has unapplied edits', function () {
    // テキストだけ直す(反映はしていない)。取り出しは統合でゲームにも入れる。
    fs.writeFileSync(textPath(), fs.readFileSync(textPath(), 'utf8').replace('ゲームの版', 'テキストで直した版'))

    const r = pull()

    expect(r.ok, r.error).to.equal(true)
    expect(r.wroteGame).to.equal(true)
    expect(r.unchanged).to.equal(false)
    expect(texts(JSON.parse(fs.readFileSync(mapPath, 'utf8')).events[1].pages[0].list)).to.eql(['テキストで直した版'])
  })
})
