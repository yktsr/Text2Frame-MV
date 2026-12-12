const { expect } = require('chai')
const fs = require('fs')
const path = require('path')

/* ゲームの data フォルダの見張りは gameDataWatch.ts の1本だけ。
 *
 * 一覧・データベース・読み戻しがそれぞれ見張りを張ると、同じ変更をばらばらの規則で拾う。
 * 一覧はかつて `**` + `/data/...` の glob で張っていて、設定 text2frame.dataDir で
 * 動かしたフォルダを見ず、.t2f-history の写しにも当たりえた。新しい見張りを足すときは
 * gameDataWatch を聞く。画像の見張り(顔・アイコン)は data ではないので対象外。 */
const srcDir = path.resolve(__dirname, '..', 'src')

const sources = function () {
    const out = []
    const walk = function (dir) {
        fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (entry.name.endsWith('.ts')) out.push(full)
        })
    }
    walk(srcDir)
    return out
}

describe('one watcher for the game data folder', function () {
    it('watches data only in gameDataWatch.ts', function () {
        const bad = []
        sources().forEach(function (file) {
            if (path.basename(file) === 'gameDataWatch.ts') return
            fs.readFileSync(file, 'utf8').split('\n').forEach(function (line, i) {
                if (!/createFileSystemWatcher/.test(line)) return
                // 画像のフォルダ(img/faces・img/system)は data ではない
                if (/facesDir|'img'/.test(line)) return
                bad.push(path.relative(srcDir, file) + ':' + (i + 1) + '  ' + line.trim())
            })
        })

        expect(bad, 'data を見張るなら gameDataWatch を聞いてください:\n  ' + bad.join('\n  ')).to.eql([])
    })

    it('does not watch data with a glob that ignores the data folder setting', function () {
        const bad = []
        sources().forEach(function (file) {
            fs.readFileSync(file, 'utf8').split('\n').forEach(function (line, i) {
                if (/['"`]\*\*\/data\//.test(line)) bad.push(path.relative(srcDir, file) + ':' + (i + 1) + '  ' + line.trim())
            })
        })

        expect(bad).to.eql([])
    })

    it('anchors its one watcher at the data folder', function () {
        const src = fs.readFileSync(path.join(srcDir, 'gameDataWatch.ts'), 'utf8')

        expect(src.match(/createFileSystemWatcher/g)).to.have.lengthOf(1)
        expect(src).to.match(/new vscode\.RelativePattern\(vscode\.Uri\.file\(dataDir\), '\*\.json'\)/)
    })

    /* 見つけ方が壊れていたら、何も見ずに緑になる。数えて確かめる。 */
    it('actually finds the watchers it is looking at', function () {
        let found = 0
        sources().forEach(function (file) {
            found += (fs.readFileSync(file, 'utf8').match(/createFileSystemWatcher/g) || []).length
        })

        // gameDataWatch の1本と、データベースの画像の見張り2本
        expect(found).to.be.at.least(3)
    })
})
