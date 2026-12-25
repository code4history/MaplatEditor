import { computed, ref, type Ref } from 'vue';
import {
    applyIiifCopy,
    applyIiifRecopy,
    copyIiifForMap,
    fetchIiifCopyReply,
    planIiifRecopy,
    type IiifRecopyPlanSuccess
} from '../../utils/iiifMetadataCopy';
import { isTranslationMode } from '../../utils/editorLanguageMode';
import { MAP_LANG_ATTRS } from '../../utils/langResource';
import type { LangCode } from '../../utils/editorLanguages';
// @ts-ignore
import type { IiifBindings } from '@maplat/core/src/iiif/manifest';

export interface MapEditMetaDeps {
    mapData: Ref<any>;
    documentEdited: () => void;
}

export function useMapEditMeta({ mapData, documentEdited }: MapEditMetaDeps) {
    const currentLang = ref<LangCode>('ja');
    const selectEditorLanguage = (language: LangCode) => {
        currentLang.value = language;
    };

    // const onOffAttr = ['license', 'dataLicense', 'reference', 'url'];
    const langAttr = [...MAP_LANG_ATTRS];

    // 言語別フィールドの内部表現は常にオブジェクト {lang: text} (多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まり)。
    // ロード/保存側(SqliteDataService)で正規化されるが、新規作成直後の初期値や
    // 旧形式データに備えてプレーン文字列(=デフォルト言語の値)も防御的に受容する
    const localedGet = (key: string, locale: string = currentLang.value) => {
        const lang = mapData.value.lang || 'ja';
        const val = mapData.value[key];
        if (typeof val !== 'object' || val === null) {
            return lang === locale ? (val || '') : '';
        }
        return val[locale] != null ? val[locale] : '';
    };

    const localedSet = (key: string, value: string) => {
        const lang = mapData.value.lang || 'ja';
        const locale = currentLang.value;
        const current = mapData.value[key];
        if (value == null) value = '';

        // プレーン文字列だった場合もオブジェクト形へ正規化してから編集する
        const val: any =
            typeof current === 'object' && current !== null
                ? current
                : current ? { [lang]: current } : {};
        // 値が変わらない呼び出し（同じ値の再入力）は編集ではない。形の正規化（旧プレーン文字列）は変更に数える
        const changed = val !== current || (value === '' ? locale in val : val[locale] !== value);
        if (value === '') {
            delete val[locale];
        } else {
            val[locale] = value;
        }
        mapData.value[key] = val;
        if (changed) documentEdited();
    };

    /** 言語別でない欄（ライセンス・出典）の書き込み口。 */
    function onMapFieldInput(key: 'license' | 'dataLicense' | 'reference', value: unknown): void {
        if (mapData.value[key] === value) return;
        mapData.value[key] = value;
        documentEdited();
    }
    const referenceEntry = computed<string>({
        get: () => mapData.value.reference,
        set: (value) => onMapFieldInput('reference', value),
    });

    const createLangComputed = (key: string) => computed({
        get: () => localedGet(key),
        set: (val: string) => localedSet(key, val)
    });

    // ローカライズフィールドの computed プロパティ
    const title = createLangComputed('title');
    const label = createLangComputed('label');
    const author = createLangComputed('author');
    const era = createLangComputed('era');
    const createdAt = createLangComputed('createdAt');
    const contributor = createLangComputed('contributor'); // テンプレートでは 'owner' として参照される
    const mapper = createLangComputed('mapper');
    const attr = createLangComputed('attr');
    const dataAttr = createLangComputed('dataAttr');
    const licenseNote = createLangComputed('licenseNote');
    const dataLicenseNote = createLangComputed('dataLicenseNote');
    const description = createLangComputed('description');

    // --- IIIF の書誌の写し（Manifest が結び付いている地図だけ） ---
    /**
     * 写しの結果（新しい地図データ）を、今の地図データへ鍵ごとに反映する。
     * 地図データそのものは差し替えない（文書の差し替えは setMapDocument だけが行う）。
     * 変わった鍵だけを書き、新しい側で消えた鍵（ライセンスの注記など）は消す。
     */
    const patchMapDataFrom = (next: Record<string, any>): void => {
        const current = mapData.value as Record<string, any>;
        let changed = false;
        for (const key of Object.keys(current)) {
            if (!(key in next)) { delete current[key]; changed = true; }
        }
        for (const [key, value] of Object.entries(next)) {
            if (current[key] !== value) { current[key] = value; changed = true; }
        }
        if (changed) documentEdited();
    };

    const iiifCopyError = ref<string | null>(null);

    /** 結び付けの変更は地図のデータを変えるだけ（保存は利用者の「保存」で行う）。 */
    const onIiifBindingsChange = (bindings: IiifBindings) => {
        mapData.value.iiif.bindings = bindings;
        documentEdited();
    };

    /** 写し・写し直しで理由として出せる語（これ以外は共通の文にする）。 */
    const IIIF_COPY_FAILURE_REASONS = [
        'fetch-failed',
        'timeout',
        'too-large',
        'not-https',
        'blocked-address',
        'bad-url',
        'not-json',
        'not-manifest',
        'unsupported-version',
        'canvas-not-found',
        'image-service-unavailable',
        'size-mismatch'
    ];

    /**
     * 写し・写し直しの失敗の理由を i18n の鍵にする。
     * 写しは配信ではないので、取り込みの判定の文（配信できません）は使わない。
     */
    const iiifCopyFailureKey = (reason: string): string =>
        'iiif_metadata.copy_failed.' + (IIIF_COPY_FAILURE_REASONS.includes(reason) ? reason : 'unknown');

    /**
     * Manifest を取り直し、選んだ結び付けで Core に解かせて地図の metadata へ写す。
     * 配信の地図は画像サービスの実画素数も確かめる（画像が差し替わると打った GCP が合わなくなるため）。
     * 写しただけでは保存しない。取得や解決が失敗したら何も変えず、理由を 1 行だけ出す。
     */
    const copyIiifFromManifest = async (): Promise<void> => {
        iiifCopyError.value = null;
        const lang = (mapData.value.lang || 'ja') as string;
        try {
            const result = await fetchIiifCopyReply(
                await window.iiifImport.recopy({ manifestUrl: mapData.value.iiif.manifest }),
                mapData.value,
                (args) => window.iiifImport.inspect(args),
            );
            const copied = copyIiifForMap(result, mapData.value);
            if (!copied.ok) {
                iiifCopyError.value = iiifCopyFailureKey(copied.reason);
                return;
            }
            // 写した値と写した時点の控えを、同じ 1 つの新しい地図データに入れる。
            patchMapDataFrom(applyIiifCopy(mapData.value, copied, lang));
        } catch (_error) {
            iiifCopyError.value = 'iiif_metadata.copy_failed.unknown';
        }
    };

    // --- IIIF の書誌の写し直し ---
    const iiifRecopyPlan = ref<IiifRecopyPlanSuccess | null>(null);

    /**
     * Manifest を取り直して、いまの値・写した時点の値・新しい値を比べる。
     * 比べるだけで地図は変えない。比べられなかったら理由を 1 行だけ出し、一覧は残さない。
     */
    const compareIiifWithManifest = async (): Promise<void> => {
        iiifCopyError.value = null;
        iiifRecopyPlan.value = null;
        try {
            const result = await fetchIiifCopyReply(
                await window.iiifImport.recopy({ manifestUrl: mapData.value.iiif.manifest }),
                mapData.value,
                (args) => window.iiifImport.inspect(args),
            );
            const plan = planIiifRecopy(result, mapData.value);
            if (!plan.ok) {
                iiifCopyError.value = iiifCopyFailureKey(plan.reason);
                return;
            }
            iiifRecopyPlan.value = plan;
        } catch (_error) {
            iiifCopyError.value = 'iiif_metadata.copy_failed.unknown';
        }
    };

    /** 利用者が選んだ行だけを上書きする（地図を変えるだけで、保存は利用者の「保存」で行う）。 */
    const applyIiifRecopied = (selected: Array<{ key: string; lang: string }>): void => {
        if (!iiifRecopyPlan.value) return;
        patchMapDataFrom(applyIiifRecopy(mapData.value, iiifRecopyPlan.value, selected));
        iiifRecopyPlan.value = null;
    };

    // テンプレート変数名とlangAttrキー名のマッピング
    // テンプレート: title, label, author, createAt(=createdAt), era, owner(=contributor), mapper
    // v-model="mapData.createAt" → langAttr の createdAt に対応
    // v-model="mapData.owner"    → langAttr の contributor に対応

    const translationMode = computed(
        () => isTranslationMode(currentLang.value, mapData.value.lang || 'ja'),
    );

    const setDocumentLanguage = (newLang: LangCode) => {
        const oldLang = (mapData.value.lang || 'ja') as LangCode;
        if (oldLang === newLang) return;
        // 旧プレーン文字列を旧既定言語の値として保全してから、文書既定言語だけを変更する。
        for (const attr of langAttr) {
            const value = mapData.value[attr];
            if (typeof value !== 'object' || value === null) {
                mapData.value[attr] = value ? { [oldLang]: value } : {};
            }
        }
        mapData.value.lang = newLang;
        documentEdited();
    };

    // slug(mapID欄) の live 入力。可用性確認・予約 lifecycle は SlugField 内蔵
    // (excludeUid=自 uid で自分の現 slug は「空き」判定 = 資産の正本の識別子は変わらない uid とし、slug は全種類で一意な利用者向けの名前とする決まりの継承)。履歴・draft は
    // documentEdited が積む。
    function onMapIDLiveInput(value: string): void {
        if (mapData.value.mapID === value) return;
        mapData.value.mapID = value;
        documentEdited();
    }

    return {
        currentLang, selectEditorLanguage, localedGet, onMapFieldInput, referenceEntry,
        title, label, author, era, createdAt, contributor, mapper, attr, dataAttr, licenseNote, dataLicenseNote, description,
        iiifCopyError, iiifRecopyPlan, onIiifBindingsChange, copyIiifFromManifest, compareIiifWithManifest, applyIiifRecopied,
        translationMode, setDocumentLanguage, onMapIDLiveInput,
    };
}
