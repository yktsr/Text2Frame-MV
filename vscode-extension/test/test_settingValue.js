const { expect } = require('chai')
const fs = require('fs')
const path = require('path')
const { userSetValue } = require('../out/settingValue')

/* 入/切の設定で「指定なし」を表せること。
 *
 * VS Code は `default` を宣言していない設定に**型から既定を入れる**ので、
 * `get<boolean>()` は未設定でも false を返す。false が届くと本体は
 * 「切を明示された」と読み、そのゲームの js/plugins.js を見る道が消える ──
 * プラグインを入れていないゲームでは、省くはずのタグが全部書かれる。
 * 例外は出ず、出てくるテキストだけが静かに変わるので検査で固める。 */
describe('telling "not set" apart from "off"', function () {
  it('says nothing when only the type-filled default is there', function () {
    // VS Code が boolean に入れる既定はこの形(人は何も書いていない)。
    expect(userSetValue({ key: 'text2frame.omitDefaultTags', defaultValue: false })).to.equal(undefined)
  })

  it('says off when the person actually turned it off', function () {
    expect(userSetValue({ defaultValue: false, globalValue: false })).to.equal(false)
    expect(userSetValue({ defaultValue: false, workspaceValue: false })).to.equal(false)
  })

  it('says on when the person turned it on', function () {
    expect(userSetValue({ defaultValue: false, globalValue: true })).to.equal(true)
  })

  /* 2つのゲームを1つの窓で開ける人が居るので、狭い所が勝つ。 */
  it('lets the narrower place win', function () {
    expect(userSetValue({
      defaultValue: false, globalValue: true, workspaceValue: false
    })).to.equal(false)
    expect(userSetValue({
      defaultValue: false, workspaceValue: false, workspaceFolderValue: true
    })).to.equal(true)
    expect(userSetValue({
      defaultValue: false, workspaceFolderValue: false, workspaceFolderLanguageValue: true
    })).to.equal(true)
  })

  it('says nothing when the setting is unknown', function () {
    expect(userSetValue(undefined)).to.equal(undefined)
  })
})

/* 読み口が get() に戻らないこと。戻った瞬間に未設定が false になるが、
 * 例外も警告も出ないので、文字として見張る。 */
describe('the flags are read through the one place that knows', function () {
  const src = function (name) {
    return fs.readFileSync(path.resolve(__dirname, '..', 'src', name), 'utf8')
  }

  it('does not read the two flags with get()', function () {
    const bad = []
    fs.readdirSync(path.resolve(__dirname, '..', 'src'))
      .filter(function (n) { return n.endsWith('.ts') })
      .forEach(function (name) {
        src(name).split('\n').forEach(function (line, i) {
          if (/get<boolean>\(\s*'(englishTag|omitDefaultTags)'/.test(line)) {
            bad.push(name + ':' + (i + 1) + ' ' + line.trim())
          }
        })
      })
    expect(bad, 'optionalFlag を使うこと(get() は未設定を false にする)').to.eql([])
  })

  it('reads them with the helper', function () {
    const text = src('exportText.ts')
    expect(text).to.contain("optionalFlag('englishTag')")
    expect(text).to.contain("optionalFlag('omitDefaultTags')")
  })

  /* 宣言に default を書くと、やはり未設定が消える(VS Code の型既定ではなく
   * こちらの宣言が入るだけで、どちらにしても undefined は来なくなる)。 */
  it('keeps the two settings without a declared default', function () {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'))
    const conf = manifest.contributes.configuration
    const props = (Array.isArray(conf) ? conf : [conf]).reduce(function (all, one) {
      return Object.assign(all, one.properties)
    }, {})
    expect(props['text2frame.englishTag']).to.not.have.property('default')
    expect(props['text2frame.omitDefaultTags']).to.not.have.property('default')
  })
})
