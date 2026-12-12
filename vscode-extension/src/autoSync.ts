import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import type { ApplyResult } from './deploy';
import { baseSnapshotPath, dataDirFor, fillParamsFor, gameRootFor, historyKeep, loadModule, pullFlags, textBaseDirFor } from './compiler';
import { commitPull, snapshotKeyOf, ExportTarget, PullTarget } from './exportText';
import { decideAutoPull, readTargetList, AutoPullModules, AutoPullSkip } from './autoPull';
import { isEventDataFile, onDidChangeGameData, watchGameData } from './gameDataWatch';
import { isWorking } from './reviewApply';
import { relLabel } from './db/files';
import { withHistory } from './db/history';
import { eachSlowly } from './db/slowly';
import { tr } from './db/lang';

/* テキストとツクールの自動同期。テキストを保存したらゲームへ反映し、ツクールで保存したら
 * テキストへ読み戻す。両方向を1か所が持つのは、どちらの書き込みも同じ切り替えで動き、
 * 自分の書き込みを相手方向が拾っても無害だと1か所で言えるようにするため
 * (反映は祖先も進めるので、読み戻しの判断は「ゲームは祖先から変わっていない」で黙る)。 */

const STATE_KEY = 'text2frame.autoSync';
let store: vscode.Memento | undefined;
const emitter = new vscode.EventEmitter<boolean>();
export const onDidChangeAutoSync = emitter.event;

/** 自動同期がオンか。 */
export function autoSync(): boolean {
    return !!store && store.get<boolean>(STATE_KEY, false) === true;
}

/* 読み戻したときに知らせるか。既定はオン ── 左下が少し変わるだけでは、テキストが
 * 書き換わったことに気づかない。ツクールで何度も保存する人は「操作」パネルで止められる。 */
const NOTICE_KEY = 'text2frame.readBackNotice';
const noticeEmitter = new vscode.EventEmitter<boolean>();
export const onDidChangeReadBackNotice = noticeEmitter.event;

/** 読み戻したときに知らせるか。 */
export function readBackNotice(): boolean {
    return !store || store.get<boolean>(NOTICE_KEY, true) !== false;
}

let statusBar: vscode.StatusBarItem | undefined;
let revertTimer: NodeJS.Timeout | undefined;

function renderStatus(): void {
    if (!statusBar) return;
    if (autoSync()) {
        statusBar.text = '$(sync) T2F: sync';
        statusBar.tooltip = tr('テキストとツクールを自動で同期: オン (クリックで切り替え)', 'Sync the text and RPG Maker automatically: on (click to switch)');
    } else {
        statusBar.text = '$(circle-outline) T2F: off';
        statusBar.tooltip = tr('テキストとツクールを自動で同期: オフ (クリックで切り替え)', 'Sync the text and RPG Maker automatically: off (click to switch)');
    }
    statusBar.show();
}

/** 反映の結果を画面左下に少しのあいだ出す。手で押した反映もここを通る。 */
export function showApplyResult(result: ApplyResult | undefined): void {
    if (!result || !statusBar) return;
    if (revertTimer) clearTimeout(revertTimer);
    const time = new Date().toLocaleTimeString();
    if (result.ok) {
        const w = result.warnings.length ? ` (${result.warnings.length} warn)` : '';
        statusBar.text = `$(check) T2F ok${w}`;
        statusBar.tooltip = `${time} ${result.dataPath ? path.basename(result.dataPath) : ''}` +
            (result.warnings.length ? '\n' + result.warnings.join('\n') : '');
    } else {
        statusBar.text = '$(error) T2F fail';
        statusBar.tooltip = `${time} ${result.error || ''}`;
    }
    statusBar.show();
    revertTimer = setTimeout(renderStatus, 5000);
}

let output: vscode.OutputChannel | undefined;
function log(line: string): void {
    if (!output) output = vscode.window.createOutputChannel('Text2Frame Sync');
    output.appendLine(`[${new Date().toLocaleTimeString()}] ${line}`);
}

/** ゲームのデータがあるワークスペースのフォルダ。読み戻しはこの単位で動く。 */
function gameFolders(): string[] {
    return (vscode.workspace.workspaceFolders || [])
        .map((f) => f.uri.fsPath)
        .filter((root) => fs.existsSync(path.join(dataDirFor(root), 'System.json')));
}

function watchAll(): void {
    gameFolders().forEach((root) => watchGameData(dataDirFor(root)));
}

/* ---------- ツクールの保存 → テキスト ---------- */

interface Frame2TextForSync {
    buildPullText: AutoPullModules['buildPullText'];
    indexTexts: (textDir: string) => { paths: { [key: string]: string }; duplicates: { [key: string]: string[] } };
    enumerateTargets: (dataDir: string, options: { onlyFile: string; scope: string; index: { paths: { [key: string]: string } } }) => PullTarget[];
}

/** 種類ごとの知らせ。同じ顔ぶれのまま保存が続いても、2回目からは出さない。 */
const lastNotice = new Map<string, string>();

function notice(root: string, reason: AutoPullSkip, files: string[]): void {
    const seen = reason + '\u0000' + files.join('\u0000');
    if (lastNotice.get(root + reason) === seen) return;
    lastNotice.set(root + reason, seen);
    const first = relLabel(root, files[0]) + (files.length > 1 ? tr(` ほか ${files.length - 1} 件`, ` and ${files.length - 1} more`) : '');
    if (reason === 'dirty') {
        vscode.window.showInformationMessage(tr(
            `Text2Frame: ツクールでの変更を、未保存のテキストには読み戻していません: ${first}。保存すると反映がゲーム側の変更を取り込みます。`,
            `Text2Frame: Changes made in RPG Maker were not read back into unsaved texts: ${first}. Saving applies them and brings the game's changes in.`));
        return;
    }
    if (reason === 'error') {
        vscode.window.showWarningMessage(tr(`Text2Frame: ツクールでの変更を読み戻せませんでした: ${first}(詳細は出力 "Text2Frame Sync")。`, `Text2Frame: Could not read back changes made in RPG Maker: ${first} (see the "Text2Frame Sync" output).`));
        return;
    }
    const why = reason === 'needsWrite'
        ? tr('テキストにまだ反映していない変更があり、読み戻すとゲームにも書く必要があります', 'the text has changes not applied yet, so reading back would also write to the game')
        : reason === 'markers'
            ? tr('テキストに衝突の目印が残っています', 'the text still has conflict markers')
            : tr('前回そろえた時点の記録(祖先)が無く、読み戻すとテキストがゲームで上書きされます', 'there is no record of when they last matched, so reading back would overwrite the text with the game');
    const pull = tr('ゲームから取り出す', 'Pull from the game');
    vscode.window.showWarningMessage(tr(`Text2Frame: ツクールでの変更を自動では読み戻しませんでした: ${first}。${why}。`, `Text2Frame: Changes made in RPG Maker were not read back automatically: ${first}. ${why}.`), pull)
        .then(async (answer) => {
            if (answer !== pull) return;
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(files[0]));
            await vscode.commands.executeCommand('text2frame.exportCurrentFile');
        });
}

/** ひと束のファイル(400ms のあいだに変わったもの)を読み戻す。 */
async function readBack(context: vscode.ExtensionContext, root: string, files: string[]): Promise<void> {
    const t2f = loadModule<AutoPullModules>(context, root, 'Text2Frame.js',
        (m) => !!m && typeof (m as AutoPullModules).commandsEqual === 'function').mod;
    const f2t = loadModule<Frame2TextForSync>(context, root, 'Frame2Text.js',
        (m) => !!m && typeof (m as Frame2TextForSync).enumerateTargets === 'function').mod;
    if (!t2f || !f2t) {
        log(tr('Text2Frame.js / Frame2Text.js を読み込めないため、読み戻しを見送りました。', 'Skipped reading back: Text2Frame.js / Frame2Text.js could not be loaded.'));
        return;
    }
    const mods: AutoPullModules = { compile: t2f.compile, commandsEqual: t2f.commandsEqual, parseFrontMatter: t2f.parseFrontMatter, buildPullText: f2t.buildPullText };
    const dataDir = dataDirFor(root);
    const textDir = textBaseDirFor(root);
    const gameRoot = gameRootFor(root);
    // 手動の取り出しと同じ値で書く(違うと、読み戻すたびに書き方が変わる)。
    const params = { ...fillParamsFor(root), ...pullFlags() };
    const index = f2t.indexTexts(textDir);
    // テキストがある宛先だけ(scope: custom)。読み戻しで新しいテキストは作らない。
    const targets = files.flatMap((file) => f2t.enumerateTargets(dataDir, { onlyFile: file, scope: 'custom', index }))
        .filter((t) => index.paths[t.key] && !index.duplicates[t.key]);
    if (!targets.length) return;

    const skipped = new Map<AutoPullSkip, string[]>();
    const label = tr('ツクールの保存を読み戻す', 'Read back a save in RPG Maker');
    let pulled = 0;
    // 中身が実際に変わったテキスト。知らせはこれだけを言う(同じ中身なら書いてもいない)。
    const changed: string[] = [];
    await withHistory(root, 'autoPull', label, { keep: historyKeep(), mergeKey: 'autopull:' + root }, () =>
        eachSlowly(targets, (t) => {
            const textPath = index.paths[t.key];
            const target: ExportTarget = { kind: t.kind, mapId: t.mapId, eventId: t.eventId, pageId: t.pageId, commonEventId: t.commonEventId, textPath };
            const read = readTargetList(dataDir, t);
            if (!('list' in read)) {
                log(relLabel(root, textPath) + ': ' + read.error);
                (skipped.get('error') || skipped.set('error', []).get('error') as string[]).push(textPath);
                return;
            }
            const basePath = baseSnapshotPath(root, snapshotKeyOf(root, target));
            let text: string;
            try {
                text = fs.readFileSync(textPath, 'utf8');
            } catch (e) {
                return;
            }
            const decision = decideAutoPull(mods, {
                list: read.list,
                text,
                baseText: fs.existsSync(basePath) ? fs.readFileSync(basePath, 'utf8') : '',
                dirty: vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.fsPath === textPath),
                gameRoot,
                params
            });
            if (decision.action === 'none') return;
            if (decision.action === 'skip') {
                if (decision.error) log(relLabel(root, textPath) + ': ' + decision.error);
                (skipped.get(decision.reason) || skipped.set(decision.reason, []).get(decision.reason) as string[]).push(textPath);
                return;
            }
            const result = commitPull(context, root, { target, ok: true, text: decision.text, baseText: decision.baseText, writeBack: null, inputs: [] });
            if (result.ok) {
                pulled++;
                if (decision.text !== text) changed.push(textPath);
                log(tr('読み戻した: ', 'Read back: ') + relLabel(root, textPath));
            } else {
                log(relLabel(root, textPath) + ': ' + (result.error || ''));
                (skipped.get('error') || skipped.set('error', []).get('error') as string[]).push(textPath);
            }
        })
    );
    if (pulled) showReadBack(pulled);
    if (changed.length && readBackNotice()) announceReadBack(root, changed);
    skipped.forEach((list, reason) => {
        list.forEach((file) => log(tr('見送り(', 'Skipped (') + reason + '): ' + relLabel(root, file)));
        notice(root, reason, list);
    });
}

/** 読み戻したテキストを知らせる。「開く」で、1件ならそれを、何件かなら選んで開く。 */
function announceReadBack(root: string, files: string[]): void {
    const open = tr('開く', 'Open');
    const first = relLabel(root, files[0]);
    const message = files.length === 1
        ? tr(`Text2Frame: ツクールでの変更をテキストに読み戻しました: ${first}`, `Text2Frame: Read back changes made in RPG Maker into ${first}`)
        : tr(`Text2Frame: ツクールでの変更をテキスト ${files.length} 件に読み戻しました(${first} ほか)`, `Text2Frame: Read back changes made in RPG Maker into ${files.length} texts (${first} and more)`);
    vscode.window.showInformationMessage(message, open).then(async (answer) => {
        if (answer !== open) return;
        const file = files.length === 1
            ? files[0]
            : (await vscode.window.showQuickPick(files.map((f) => ({ label: relLabel(root, f), file: f })), {
                placeHolder: tr('開くテキストを選んでください', 'Choose a text to open')
            }))?.file;
        if (file) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
    });
}

function showReadBack(count: number): void {
    if (!statusBar) return;
    if (revertTimer) clearTimeout(revertTimer);
    statusBar.text = `$(arrow-down) T2F ${count}`;
    statusBar.tooltip = tr(`${new Date().toLocaleTimeString()} ツクールでの変更をテキスト ${count} 件に読み戻しました`, `${new Date().toLocaleTimeString()} Read back changes made in RPG Maker into ${count} text(s)`);
    statusBar.show();
    revertTimer = setTimeout(renderStatus, 5000);
}

/**
 * 切り替え・ステータスバー・テキストの保存・ゲームのデータの見張りを登録する。
 * `applyOnSave` は反映のしかた(deploy.ts)。ここは「いつ動かすか」だけを決める。
 */
export function registerAutoSync(
    context: vscode.ExtensionContext,
    applyOnSave: (document: vscode.TextDocument) => Promise<ApplyResult | undefined> | undefined
): void {
    store = context.workspaceState;
    statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusBar.command = 'text2frame.toggleAutoSync';
    renderStatus();
    if (autoSync()) watchAll();

    // テキストの保存 → ゲーム。同じファイルの保存が続いたら最後の1回だけ。
    const saveTimers = new Map<string, NodeJS.Timeout>();
    const onSave = (document: vscode.TextDocument): void => {
        if (!autoSync()) return;
        const key = document.uri.toString();
        const existing = saveTimers.get(key);
        if (existing) clearTimeout(existing);
        saveTimers.set(key, setTimeout(() => {
            saveTimers.delete(key);
            const running = applyOnSave(document);
            if (running) running.then(showApplyResult);
        }, 250));
    };

    /* ツクールの保存 → テキスト。ツクールは保存のたびに何ファイルも書くので 400ms で束ね、
     * 書きかけで読めなかったら 500ms 後に1回だけ読み直す。差分の画面などを動かしている
     * あいだは、終わるまで束を持ち越す。 */
    const pending = new Map<string, Set<string>>();
    let flushTimer: NodeJS.Timeout | undefined;
    let flushing = false;
    const schedule = (ms: number): void => {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(flush, ms);
    };
    const flush = async (): Promise<void> => {
        flushTimer = undefined;
        if (!autoSync()) {
            pending.clear();
            return;
        }
        if (flushing || isWorking()) {
            schedule(1000);
            return;
        }
        const batch = Array.from(pending.entries());
        pending.clear();
        flushing = true;
        try {
            for (const [dataDir, names] of batch) {
                const root = gameFolders().find((r) => path.resolve(dataDirFor(r)) === path.resolve(dataDir));
                if (!root) continue;
                const files = Array.from(names);
                const unreadable = files.filter((f) => {
                    try { JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); return false; } catch (e) { return fs.existsSync(path.join(dataDir, f)); }
                });
                if (unreadable.length) await new Promise((r) => setTimeout(r, 500));
                try {
                    await readBack(context, root, files.filter((f) => fs.existsSync(path.join(dataDir, f))));
                } catch (e) {
                    log(e instanceof Error ? e.message : String(e));
                }
            }
        } finally {
            flushing = false;
        }
    };

    context.subscriptions.push(
        statusBar,
        emitter,
        noticeEmitter,
        { dispose: () => { if (flushTimer) clearTimeout(flushTimer); saveTimers.forEach((t) => clearTimeout(t)); } },
        vscode.commands.registerCommand('text2frame.toggleAutoSync', () => {
            const next = !autoSync();
            context.workspaceState.update(STATE_KEY, next);
            if (next) watchAll();
            emitter.fire(next);
            renderStatus();
            vscode.window.showInformationMessage(next
                ? tr('Text2Frame: テキストとツクールの自動同期をオンにしました。テキストを保存するとゲームへ、ツクールで保存するとテキストへ反映します。', 'Text2Frame: Turned automatic sync on. Saving a text applies it to the game; saving in RPG Maker brings the change into the text.')
                : tr('Text2Frame: テキストとツクールの自動同期をオフにしました。', 'Text2Frame: Turned automatic sync off.'));
        }),
        vscode.commands.registerCommand('text2frame.toggleReadBackNotice', () => {
            const next = !readBackNotice();
            context.workspaceState.update(NOTICE_KEY, next);
            noticeEmitter.fire(next);
            vscode.window.showInformationMessage(next
                ? tr('Text2Frame: ツクールでの変更を読み戻したときに知らせます。', 'Text2Frame: You will be told when changes made in RPG Maker are read back.')
                : tr('Text2Frame: ツクールでの変更を読み戻しても知らせません(画面左下と出力 "Text2Frame Sync" には出ます)。', 'Text2Frame: Reading back changes made in RPG Maker will no longer show a notice (it still shows at the bottom left and in the "Text2Frame Sync" output).'));
        }),
        vscode.workspace.onDidSaveTextDocument(onSave),
        vscode.workspace.onDidChangeWorkspaceFolders(() => { if (autoSync()) watchAll(); }),
        onDidChangeGameData((change) => {
            if (!autoSync() || change.kind === 'delete' || !isEventDataFile(change.file)) return;
            const names = pending.get(change.dataDir) || new Set<string>();
            names.add(change.file);
            pending.set(change.dataDir, names);
            schedule(400);
        })
    );
}
