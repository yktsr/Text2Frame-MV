import * as vscode from 'vscode';
import * as path from 'path';

/* ゲームの data フォルダの見張りは、ここに1か所だけ置く。
 *
 * 一覧・データベース・読み戻しがそれぞれ自分の見張りを張ると、同じ変更を
 * ばらばらの規則で拾う(一覧は `**\/data/...` の glob で、設定 text2frame.dataDir で動かした
 * フォルダを見ていなかった)。見張りは data フォルダごとに1本で、聞きたい側は
 * onDidChangeGameData を聞いてファイル名で絞る。 */

export interface GameDataChange {
    /** 変わったファイルのある data フォルダ(dataDirFor の値)。 */
    dataDir: string;
    /** ファイル名だけ(例: Map001.json)。 */
    file: string;
    kind: 'change' | 'create' | 'delete';
}

const emitter = new vscode.EventEmitter<GameDataChange>();
const watchers = new Map<string, vscode.Disposable>();

/** どこかの data フォルダで JSON が変わった。 */
export const onDidChangeGameData = emitter.event;

/** マップとコモンイベント ── テキストになるもの。 */
export function isEventDataFile(file: string): boolean {
    return /^(Map\d+|CommonEvents)\.json$/i.test(file);
}

/** その data フォルダを見張る。2回目からは何もしない(1フォルダ1本)。 */
export function watchGameData(dataDir: string): void {
    if (watchers.has(dataDir)) return;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dataDir), '*.json'));
    const fire = (kind: GameDataChange['kind']) => (uri: vscode.Uri) =>
        emitter.fire({ dataDir, file: path.basename(uri.fsPath), kind });
    watchers.set(dataDir, vscode.Disposable.from(
        watcher,
        watcher.onDidChange(fire('change')),
        watcher.onDidCreate(fire('create')),
        watcher.onDidDelete(fire('delete'))
    ));
}

/** 拡張を止めるときに見張りを全部外す。 */
export function disposeGameDataWatchers(): void {
    for (const d of watchers.values()) d.dispose();
    watchers.clear();
}
