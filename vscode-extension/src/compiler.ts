import * as vscode from 'vscode';
import * as path from 'path';
import { snapshotKeyForTarget } from './db/baseKey';
import * as fs from 'fs';
import { commentCharFrom, SHIPPED_COMMENT_CHAR } from './commentChar';
import { isHistoryCopy, noteWrite } from './db/history';
import { tr } from './db/lang';
import { userSetValue } from './settingValue';

/**
 * Shared helpers for loading the Text2Frame / Frame2Text compilers in-process
 * and parsing the YAML front matter that ties a text file to its data target.
 */

export interface FrontMatter {
    meta: { [key: string]: string };
    hasFrontMatter: boolean;
}

/** Parse the YAML-ish front matter block (same rules as the compilers). */
export function parseFrontMatter(text: string): FrontMatter {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (normalized.indexOf('---\n') !== 0) {
        return { meta: {}, hasFrontMatter: false };
    }
    const endIndex = normalized.indexOf('\n---\n', 4);
    if (endIndex < 0) {
        return { meta: {}, hasFrontMatter: false };
    }
    const header = normalized.slice(4, endIndex);
    const meta: { [key: string]: string } = {};
    header.split('\n').forEach((line) => {
        const m = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
        if (!m) {
            return;
        }
        const raw = m[2].trim();
        meta[m[1]] = raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    });
    return { meta, hasFrontMatter: true };
}

/** Return the body with any leading front matter block stripped. */
export function frontMatterBody(text: string): string {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (normalized.indexOf('---\n') !== 0) {
        return text;
    }
    const endIndex = normalized.indexOf('\n---\n', 4);
    if (endIndex < 0) {
        return text;
    }
    return normalized.slice(endIndex + 5);
}

/** A document is "deployable" when it carries Text2Frame front matter. */
export function isDeployable(document: vscode.TextDocument): boolean {
    if (document.uri.scheme !== 'file' || isAncestorCopy(document.uri.fsPath)) {
        return false;
    }
    return parseFrontMatter(document.getText()).hasFrontMatter;
}

/**
 * 3-way マージの祖先のコピー(.t2f-base の中)か。祖先もテキストと同じ形(front matter 付きの .txt)なので、
 * 開いて保存するとテキストとして反映され、祖先の祖先が .t2f-base/.t2f-base/… に作られてしまう。反映の対象にしない。
 * 履歴の控え(.t2f-history の中)も同じ形なので、同じく反映の対象にしない。
 */
export function isAncestorCopy(fsPath: string): boolean {
    return path.resolve(fsPath).split(path.sep).includes('.t2f-base') || isHistoryCopy(fsPath);
}

export const ancestorCopyMessage = (): string => tr('Text2Frame: これは控えのコピー(.t2f-base または .t2f-history の中)なので反映しません。text/ の方のテキストを編集してください。', 'Text2Frame: This is a kept copy (inside .t2f-base or .t2f-history), so it is not applied. Edit the text under text/ instead.');

/** 履歴に残す操作の数(設定 text2frame.history.keep)。0 なら残さない。 */
export function historyKeep(): number {
    const keep = vscode.workspace.getConfiguration('text2frame').get<number>('history.keep', 100);
    return Number.isInteger(keep) && keep > 0 ? keep : 0;
}

/**
 * Locate and load a compiler module by filename (Text2Frame.js / Frame2Text.js).
 * Resolution order: configured modulePath dir -> monorepo sibling (../, dev)
 * -> bundled lib/ (packaged .vsix) -> workspace root -> workspace js/plugins.
 * Returns the first module that passes `validate` (e.g. exports applyTextFile /
 * decompile). The sibling precedes lib/ so editing the raw compiler during F5
 * development takes effect without re-bundling; packaged installs have no ../
 * sibling and fall through to the self-contained lib/ copy.
 *
 * The RAW .js files are the Node entry points; the browser-oriented .cjs.js
 * bundles do not resolve Node builtins when run outside a bundler.
 */
export function loadModule<T>(
    context: vscode.ExtensionContext,
    workspaceRoot: string | undefined,
    filename: string,
    validate: (mod: unknown) => boolean
): { mod?: T; tried: string[] } {
    const config = vscode.workspace.getConfiguration('text2frame');
    const configured = config.get<string>('modulePath');
    const extDir = context.extensionPath;

    const candidates: string[] = [];
    if (configured && configured.trim() !== '') {
        // Treat the configured path as pointing at Text2Frame.js; resolve siblings by filename.
        const base = path.isAbsolute(configured) || !workspaceRoot ? configured : path.join(workspaceRoot, configured);
        candidates.push(path.join(path.dirname(base), filename));
    }
    // 開発(モノレポ F5)では生ファイル ../Text2Frame.js を優先する。こうすると
    // 本体を編集しても再バンドル無しで反映される。パッケージ版(.vsix)では ../ に
    // 本体が無いため次の同梱 lib/ にフォールバックする。
    candidates.push(path.join(extDir, '..', filename));
    candidates.push(path.join(extDir, 'lib', filename));
    if (workspaceRoot) {
        candidates.push(path.join(workspaceRoot, filename));
        candidates.push(path.join(workspaceRoot, 'js', 'plugins', filename));
    }

    const tried: string[] = [];
    for (const candidate of candidates) {
        if (!candidate) {
            continue;
        }
        if (!fs.existsSync(candidate)) {
            tried.push('missing: ' + candidate);
            continue;
        }
        try {
            const resolved = require.resolve(candidate);
            delete require.cache[resolved];
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = require(resolved);
            if (validate(mod)) {
                return { mod: mod as T, tried };
            }
            tried.push('loaded-but-invalid (no expected export): ' + candidate);
        } catch (e) {
            tried.push('require-failed: ' + candidate + ' — ' + (e instanceof Error ? e.message : String(e)));
        }
    }
    return { tried };
}

/**
 * Data-change guard: remember the data file's mtime whenever the extension
 * writes it (deploy) or pulls from it (export), so a later deploy can detect
 * that the JSON changed externally (e.g. edited in RPG Maker) and avoid
 * silently overwriting it.
 */
function mtimeKey(dataPath: string): string {
    return 't2f.dataMtime:' + dataPath;
}

export function dataMtime(dataPath: string): number | undefined {
    try {
        return fs.statSync(dataPath).mtimeMs;
    } catch (e) {
        return undefined;
    }
}

export function recordDataState(context: vscode.ExtensionContext, dataPath: string): void {
    const m = dataMtime(dataPath);
    if (m !== undefined) {
        context.workspaceState.update(mtimeKey(dataPath), m);
    }
}

export function dataChangedExternally(context: vscode.ExtensionContext, dataPath: string): boolean {
    const baseline = context.workspaceState.get<number>(mtimeKey(dataPath));
    if (baseline === undefined) {
        return false; // no baseline yet → cannot tell, allow
    }
    const current = dataMtime(dataPath);
    if (current === undefined) {
        return false; // file missing → let the deploy path report it
    }
    return current > baseline + 1; // small epsilon for fs timestamp precision
}

/**
 * BASE snapshot storage for 3-way merge. The snapshot is the last-synced text
 * for a target, kept under .t2f-base/<key>.txt (gitignored). It is the
 * common ancestor: writer edits (current text) and dev edits (current JSON) are
 * merged against it.
 *
 * 鍵は front matter が指す宛先で決まる(db/baseKey.ts)。名前を変えても移動しても同じ祖先を使い、
 * text/ と text-en/ は置き場所ごとに分かれる。Text2Frame の baseIdForTarget と同じ規則なので、
 * 変えるときは両方そろえること。宛先が分からないときの逃げ道は keyFromTextPath。
 */
export { snapshotKeyForTarget };
export function baseSnapshotPath(workspaceRoot: string, key: string): string {
    return path.join(workspaceRoot, '.t2f-base', key + '.txt');
}
export function hasBaseSnapshot(workspaceRoot: string, key: string): boolean {
    return fs.existsSync(baseSnapshotPath(workspaceRoot, key));
}
export function saveBaseSnapshot(workspaceRoot: string, key: string, content: string): void {
    const target = baseSnapshotPath(workspaceRoot, key);
    // 中身が同じなら書かない(すべて取り出すときに、何千もの祖先を書き直さないように)。
    try {
        if (fs.readFileSync(target, 'utf8') === content) return;
    } catch (e) {
        // まだ無い
    }
    noteWrite(target, 'base');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
}

/** Resolve the workspace root for a document (or the first workspace folder). */
export function workspaceRootFor(document?: vscode.TextDocument): string | undefined {
    if (document) {
        const folder = vscode.workspace.getWorkspaceFolder(document.uri);
        if (folder) {
            return folder.uri.fsPath;
        }
    }
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/* 下の2つはフォルダごとに決められる(scope: resource)。フォルダを渡さずに読むと、
 * 2つのゲームを1つのウィンドウで開いている人のところで両方が同じ値になり、
 * 片方のゲームのデータを見失う。 */

/** 反映のしかた(設定 text2frame.strategy、既定は統合)。 */
export function strategySetting(): string {
    return vscode.workspace.getConfiguration('text2frame').get<string>('strategy') || 'merge';
}

/**
 * 入/切の設定。**未設定は undefined** で返す(そのゲームの設定に従わせるため)。
 *
 * `get()` を使わないのは、VS Code が `default` を宣言していない設定に型から既定を
 * 入れるから ── boolean は false になり、未設定と「切」が区別できなくなる。
 * 見分け方は settingValue.ts に1か所だけ置いてある。
 */
export function optionalFlag(key: string): boolean | undefined {
    return userSetValue(vscode.workspace.getConfiguration('text2frame').inspect<boolean>(key));
}

/**
 * 取り出しの書き方(タグの言語・既定タグの省略)。反映にも同じ値を渡す ── 統合の反映は
 * テキストへ書き戻すので、取り出しと違う書き方だと、取り出すたびに書き方が直り、
 * 反映するたびに戻る。未設定の鍵は入れない(そのゲームの Frame2Text の設定に従わせる)。
 */
export function pullFlags(): { englishTag?: boolean; omitDefaults?: boolean } {
    const out: { englishTag?: boolean; omitDefaults?: boolean } = {};
    const englishTag = optionalFlag('englishTag');
    const omitDefaults = optionalFlag('omitDefaultTags');
    if (englishTag !== undefined) out.englishTag = englishTag;
    if (omitDefaults !== undefined) out.omitDefaults = omitDefaults;
    return out;
}

/** そのフォルダでのフォルダ名の設定。空文字は未設定と同じに扱う。 */
export function settingFor(workspaceRoot: string, key: string, fallback: string): string {
    const config = vscode.workspace.getConfiguration('text2frame', vscode.Uri.file(workspaceRoot));
    return config.get<string>(key, fallback) || fallback;
}

/** Absolute data directory for a workspace (configurable via text2frame.dataDir, default "data"). */
export function dataDirFor(workspaceRoot: string): string {
    return path.resolve(workspaceRoot, settingFor(workspaceRoot, 'dataDir', 'data'));
}

/** テキストのフォルダ(設定 text2frame.textBaseDir、既定は text)。 */
export function textBaseDirFor(workspaceRoot: string): string {
    return path.resolve(workspaceRoot, settingFor(workspaceRoot, 'textBaseDir', 'text'));
}

/* 設定の名前と、本体の options の名前。綴りはここ1か所で持つ。 */
const FILL_SETTINGS: [string, string][] = [
    ['background', 'defaultBackground'],
    ['windowPosition', 'defaultWindowPosition'],
    ['commentOutChar', 'commentOutChar']
];

/**
 * タグを省いて書かれたテキストに何を補うか。反映と取り出しの両方に渡す。
 *
 * 空の設定は**渡さない**。渡すと「指定なし」が消えて、そのゲームの Text2Frame の設定に
 * 従う道が消える(本体の優先順位は 明示 > ゲーム > 出荷時)。
 * プラグインを入れていないゲームで、ツクール側の既定が違うときのための口。
 */
export function fillParamsFor(workspaceRoot: string | undefined): { [k: string]: string } {
    if (!workspaceRoot) return {};
    const out: { [k: string]: string } = {};
    FILL_SETTINGS.forEach(([name, key]) => {
        const value = settingFor(workspaceRoot, key, '');
        if (value) out[name] = value;
    });
    return out;
}

/* js/plugins.js を読んだ結果を mtime で覚える。色分けと指摘は打つたびに走るので、
 * 毎回ファイルを読まない。autoWrapIn(messageCheck.ts)と同じ作法。
 * plugins.js とプラグイン自身の2つを覚えるのは、片方だけだと plugins.js を触らずに
 * プラグインを消した人のところで古い答えを返し続けるため(本体の読み口と同じ)。 */
const commentCharCache = new Map<string, { mtime: number; scriptMtime: number; char: string }>();

/**
 * このゲームの Text2Frame が使うコメント文字。既定は `%`。
 *
 * `%` 以外にしている人の画面では、知らないと**コメント行が本文として色分けされ、
 * 本文がコメントとして消える**。反映の側は本体が同じ順番で決めるので、画面も揃える:
 * 設定 → そのゲームの plugins.js(プラグインが実際に入っているときだけ) → `%`。
 */
export function commentCharFor(workspaceRoot: string | undefined): string {
    if (!workspaceRoot) return SHIPPED_COMMENT_CHAR;
    const said = settingFor(workspaceRoot, 'commentOutChar', '');
    if (said) return said;
    const gameRoot = gameRootFor(workspaceRoot) as string;
    const file = path.join(gameRoot, 'js', 'plugins.js');
    /* 項目だけでは効かない。ツクールが読む所にプラグインが実在することも要る ──
     * 項目だけ残して消したゲームでは、その設定はゲームの中で何も動かしていない。 */
    const script = path.join(gameRoot, 'js', 'plugins', 'Text2Frame.js');
    let mtime: number;
    let scriptMtime: number;
    try {
        mtime = fs.statSync(file).mtimeMs;
        scriptMtime = fs.statSync(script).mtimeMs;
    } catch (e) {
        return SHIPPED_COMMENT_CHAR;
    }
    const hit = commentCharCache.get(file);
    if (hit && hit.mtime === mtime && hit.scriptMtime === scriptMtime) return hit.char;
    let char = SHIPPED_COMMENT_CHAR;
    try {
        // 決め方は commentCharFrom(vscode 非依存)。ここは読むだけ。
        char = commentCharFrom('', fs.readFileSync(file, 'utf8'), true);
    } catch (e) {
        char = SHIPPED_COMMENT_CHAR;
    }
    commentCharCache.set(file, { mtime, scriptMtime, char });
    return char;
}

/**
 * ゲームのフォルダ。data/ の親で、js/plugins.js があるのはそこ。
 * タグを省いて書かれたテキストに何を補うかは、そのゲームの Text2Frame の設定が決めるので、
 * 反映・取り出し・プレビューはどれもこれを渡す。ワークスペースのフォルダと同じとは限らない
 * (設定 text2frame.dataDir で data のフォルダを動かせる)。
 */
export function gameRootFor(workspaceRoot: string | undefined): string | undefined {
    // フォルダが分からなければ undefined。本体は渡されなければ今までどおり補う(推測しない)。
    return workspaceRoot ? path.dirname(dataDirFor(workspaceRoot)) : undefined;
}

/** 作業フォルダ。無いときは理由を出して undefined を返す(呼び側はそこで止める)。 */
export function workspaceRootOrWarn(): string | undefined {
    const root = workspaceRootFor();
    if (!root) {
        vscode.window.showErrorMessage(tr('Text2Frame: ワークスペースフォルダが見つかりません。', 'Text2Frame: No workspace folder was found.'));
    }
    return root;
}

/** Map###.json path from a map id, under the workspace data dir. */
export function mapPathFor(workspaceRoot: string, mapId: string | number): string {
    return path.join(dataDirFor(workspaceRoot), 'Map' + ('000' + String(mapId)).slice(-3) + '.json');
}

export function commonEventsPathFor(workspaceRoot: string): string {
    return path.join(dataDirFor(workspaceRoot), 'CommonEvents.json');
}

/**
 * Resolve the deploy target (data file + ids) from front matter, against the
 * workspace. Returns absolute paths so the compiler does not rely on its own
 * BASE_PATH (which is meaningless inside the VS Code extension host).
 */
export function resolveTarget(
    meta: { [key: string]: string },
    workspaceRoot: string
): { opts: { [key: string]: unknown }; label: string } {
    const kind = String(meta.kind || 'event').toLowerCase();

    if (kind === 'common') {
        const commonEventId = meta.commonEventId;
        if (!commonEventId) {
            throw new Error('commonEventId is missing in front matter');
        }
        const commonEventPath = meta.commonEventPath
            ? path.resolve(workspaceRoot, meta.commonEventPath)
            : commonEventsPathFor(workspaceRoot);
        return {
            opts: { kind: 'common', commonEventId, commonEventPath },
            label: `CommonEvent ${commonEventId}`
        };
    }

    const mapId = meta.mapId;
    const eventId = meta.eventId;
    const pageId = meta.pageId || '1';
    if (!eventId) {
        throw new Error('eventId is missing in front matter');
    }
    let mapPath: string;
    if (meta.mapPath) {
        mapPath = path.resolve(workspaceRoot, meta.mapPath);
    } else if (mapId) {
        mapPath = mapPathFor(workspaceRoot, mapId);
    } else {
        throw new Error('mapId or mapPath is missing in front matter');
    }
    return {
        opts: { kind: 'event', mapId, eventId, pageId, mapPath },
        label: `Map ${mapId || '?'} / Event ${eventId} / Page ${pageId}`
    };
}
