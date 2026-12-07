/* 「指定なし」を表せるようにする。
 *
 * VS Code は `default` を宣言していない設定に、**型から既定を入れる**
 * (configurationRegistry の updatePropertyDefaultValue → getDefaultValue。
 *  boolean なら false、number なら 0、string なら '')。だから
 * `getConfiguration().get<boolean>(鍵)` は**未設定でも false を返し、undefined には
 * 決してならない**。
 *
 * 本体の優先順位は 明示 > そのゲームの js/plugins.js > 出荷時の既定で、
 * 「指定なし」が消えると**ゲームの設定に従う道ごと消える**。入/切の設定は
 * get ではなく inspect を見て、**人が入れた値があるかどうか**で決める。 */

/** inspect() の戻りのうち、人が入れた値の置き場所だけ。 */
export interface SettingSources<T> {
    globalValue?: T;
    workspaceValue?: T;
    workspaceFolderValue?: T;
    globalLanguageValue?: T;
    workspaceLanguageValue?: T;
    workspaceFolderLanguageValue?: T;
}

/* 狭い所が勝つ(VS Code が get() で解決する順と同じ)。defaultValue は見ない ──
 * あれは VS Code が型から入れたものなので、人の指定ではない。 */
const ORDER: (keyof SettingSources<unknown>)[] = [
    'workspaceFolderLanguageValue',
    'workspaceFolderValue',
    'workspaceLanguageValue',
    'workspaceValue',
    'globalLanguageValue',
    'globalValue'
];

/**
 * 人が入れた値。どこにも無ければ `undefined`(= 指定なし)。
 *
 * 人が切にしているときは `false` を返す ── そこは「指定なし」と区別しなければならない。
 */
export function userSetValue<T>(inspected: SettingSources<T> | undefined): T | undefined {
    if (!inspected) return undefined;
    for (const key of ORDER) {
        const value = (inspected as SettingSources<T>)[key as keyof SettingSources<T>];
        if (value !== undefined) return value;
    }
    return undefined;
}
