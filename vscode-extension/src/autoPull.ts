import * as fs from 'fs';
import * as path from 'path';

/* ツクールで保存したものをテキストへ読み戻すかどうか、の判断。
 *
 * vscode に依らない(検査で本物の Text2Frame.js / Frame2Text.js を当てるため)。見張り・
 * 書き込み・知らせは autoSync.ts が持つ。ここは「この宛先をどうするか」を決めるだけで、
 * 何も書かない。
 *
 * 自動の読み戻しは、利用者が見ていない所で動く。だから手動の「ゲームから取り出す」より
 * 臆病にする: **テキストを失いうる宛先と、ゲームへ書く必要がある宛先は、触らずに見送る。**
 * 見送ったものは手動の取り出しで解く(そちらはゲームにも書き、差分の画面も通る)。 */

/** 1つの宛先(マップのイベントのページ、またはコモンイベント)。 */
export interface AutoPullTarget {
    kind: 'event' | 'common';
    mapId?: string;
    eventId?: string;
    pageId?: string;
    commonEventId?: string;
}

/** 本体から借りるもの。拡張は loadModule で読んだものを、検査は require したものを渡す。 */
export interface AutoPullModules {
    compile: (text: string, opts?: { [k: string]: unknown }) => unknown[];
    commandsEqual: (a: unknown[], b: unknown[]) => boolean;
    parseFrontMatter: (text: string) => { body: string };
    buildPullText: (opts: { [k: string]: unknown }) => {
        text: string;
        baseText?: string;
        writeBack?: { commands: unknown[] } | null;
        skipped?: 'game' | 'text';
    };
}

export interface AutoPullInput {
    /** 今のゲームの命令列。 */
    list: unknown[];
    /** 今のテキスト(ディスクの中身)。 */
    text: string;
    /** 今の祖先(.t2f-base)。無ければ空文字。 */
    baseText: string;
    /** テキストがエディタで未保存か。 */
    dirty: boolean;
    /** そのゲームのフォルダ。補う既定と取り出しの書き方をそのゲームの設定にする。 */
    gameRoot: string | undefined;
    /** 設定で言い直した値(fillParamsFor と pullFlags)。手動の取り出しと同じものを渡す。 */
    params?: { [k: string]: unknown };
}

/** 見送った理由。知らせは種類ごとにまとめる。 */
export type AutoPullSkip =
    /** テキストがエディタで未保存。保存すれば自動反映の 3-way がゲーム側を取り込む。 */
    | 'dirty'
    /** 祖先が無い(または空)。統合できず、テキストをゲームで上書きすることになる。 */
    | 'noBase'
    /** 衝突の目印が残っている。目印ごと統合すると二重になる。 */
    | 'markers'
    /** テキストに未反映の変更がある。取り出すにはゲームへも書く必要がある。 */
    | 'needsWrite'
    /** 読めなかった・変換できなかった。 */
    | 'error';

export type AutoPullDecision =
    /** ゲームは前回そろえた時点から変わっていない。何もしない。 */
    | { action: 'none' }
    | { action: 'skip'; reason: AutoPullSkip; error?: string }
    /** テキストと祖先だけを書く(ゲームには書かない)。 */
    | { action: 'pull'; text: string; baseText: string };

/** 終わりの印(code 0)を除いて、命令が1つでもあるか。 */
const hasCommands = (list: unknown[]): boolean =>
    (list || []).some((c) => !!c && (c as { code?: number }).code !== 0);

/**
 * 1つの宛先をどうするか。**順番に意味がある** ── 前の規則ほど、取り違えたときに失うものが大きい。
 */
export function decideAutoPull(mods: AutoPullModules, input: AutoPullInput): AutoPullDecision {
    // 1. 未保存のテキストの下でファイルを入れ替えない。
    if (input.dirty) return { action: 'skip', reason: 'dirty' };
    // 2. 祖先が無いと、取り出しはテキストをゲームで上書きする(書いた分が黙って消える)。
    if (!input.baseText) return { action: 'skip', reason: 'noBase' };
    const params = input.params;
    let baseList: unknown[];
    try {
        // そのゲームの設定で読む。読まないと、既定を透明にしているゲームで全部「違う」になる。
        baseList = mods.compile(mods.parseFrontMatter(input.baseText).body, { gameRoot: input.gameRoot, ...(params || {}) });
        // 空のページから作った祖先は、本体も「無い」と扱う(取り出しが上書きになる)。
        if (!hasCommands(baseList) && hasCommands(mods.compile(mods.parseFrontMatter(input.text).body, { gameRoot: input.gameRoot, ...(params || {}) }))) {
            return { action: 'skip', reason: 'noBase' };
        }
    } catch (e) {
        return { action: 'skip', reason: 'error', error: e instanceof Error ? e.message : String(e) };
    }
    // 3. ゲームが祖先から変わっていなければ、何もしない。自分の反映・取り出し、
    //    中身を変えずに書き直された CommonEvents.json はここで消える。
    if (mods.commandsEqual(input.list, baseList)) return { action: 'none' };
    let built: ReturnType<AutoPullModules['buildPullText']>;
    try {
        built = mods.buildPullText({
            list: input.list,
            gameRoot: input.gameRoot,
            ...(params || {}),
            strategy: 'merge',
            existingText: input.text,
            baseText: input.baseText
        });
    } catch (e) {
        return { action: 'skip', reason: 'error', error: e instanceof Error ? e.message : String(e) };
    }
    // 4. 目印が残っている。
    if (built.skipped) return { action: 'skip', reason: 'markers' };
    // 5. ゲームへ書く必要がある(テキストに未反映の変更・衝突)。ツクールで保存した直後は
    //    エディタが開いているので、そこへ書くとツクールの次の保存が戻すかもしれない。
    if (built.writeBack) return { action: 'skip', reason: 'needsWrite' };
    // 6. 取り出す。祖先はゲーム側(buildPullText が決める)。
    return { action: 'pull', text: built.text, baseText: built.baseText ?? '' };
}

/** 宛先のファイル名(data フォルダの中)。 */
export function dataFileOf(target: AutoPullTarget): string {
    return target.kind === 'common'
        ? 'CommonEvents.json'
        : 'Map' + String(target.mapId).padStart(3, '0') + '.json';
}

/**
 * 宛先の命令列を読む。投げない。
 * `partial` は JSON として読めなかったとき ── ツクールが書いている途中のことがあるので、
 * 呼び手は少し待って1回だけ読み直す。
 */
export function readTargetList(dataDir: string, target: AutoPullTarget): { list: unknown[] } | { error: string; partial: boolean } {
    const file = path.join(dataDir, dataFileOf(target));
    let raw: string;
    try {
        raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
        return { error: e instanceof Error ? e.message : String(e), partial: false };
    }
    let data: unknown;
    try {
        data = JSON.parse(raw);
    } catch (e) {
        return { error: path.basename(file) + ': ' + (e instanceof Error ? e.message : String(e)), partial: true };
    }
    if (target.kind === 'common') {
        const entry = Array.isArray(data) ? (data[Number(target.commonEventId)] as { list?: unknown[] } | null) : null;
        return entry ? { list: entry.list || [] } : { error: 'common event ' + target.commonEventId + ' not found', partial: false };
    }
    const events = (data as { events?: Array<{ pages?: Array<{ list?: unknown[] }> } | null> }).events;
    const event = events && events[Number(target.eventId)];
    const page = event && event.pages && event.pages[Number(target.pageId || '1') - 1];
    return page ? { list: page.list || [] } : { error: 'event ' + target.eventId + ' page ' + target.pageId + ' not found', partial: false };
}
