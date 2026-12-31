# 遊蔵（Yūzō）— 再発進版 v1.0

遊蔵は、家庭用ゲームソフトの所蔵品を登録・検索・管理するPWAです。GitHub Pagesで公開し、IndexedDBを主な保存先として使用します。IndexedDBが使えない場合はlocalStorageへフォールバックします。

## 今回の再設計方針

- 辞書CSVをハード別設定の唯一の編集元にする。
- HTMLにはハード別の取得条件を持たせない。
- JavaScriptにはWii・GBA・PlayStationなどのハード名による取得分岐を持たせない。
- JavaScriptはCSVの `lookupConfig` を読み、共通の処理エンジンで実行する。
- CSV内の設定はJSONと定義済み処理命令で記述する。CSVから任意のJavaScriptを評価・実行しない。
- 地域コードは地域辞書の `name` に統一し、画像用コードだけ `coverRegionCode` に設定する。

## 辞書CSVの列

| 列 | 用途 |
|---|---|
| `category` | 辞書の種類（地域、メーカー、ハードなど） |
| `name` | 項目名。地域ではJPN / USA / EURそのもの |
| `aliases` | 通常の辞書項目の別名。地域では空欄 |
| `coverUrlTemplate` | 最終的なカバー画像URLテンプレート |
| `lookupConfig` | ハード別の型番テンプレート、変数定義、取得手順 |
| `coverRegionCode` | 地域辞書で使う画像取得用コード |
| `makerCode` | メーカー辞書で使うメーカーコード |
| `parentName` | シリーズの親項目 |

廃止列：`categoryId`、`entryId`、`regionCode`、`lookupType`、`titleDataUrls`、`codeConfig`。

`entryId` はCSVから削除しました。アプリ内部の辞書IDは、シリーズ親子関係や辞書編集・削除の参照に必要なため維持します。

旧CSVの読み込みでは、旧 `lookupType` / `titleDataUrls` / `codeConfig` の一部を新しい `lookupConfig` に変換する互換処理があります。新規設定・CSV出力には旧列を使用しません。

## lookupConfig の構造

```json
{
  "codeTemplate": "AGB-${gameCode}",
  "variables": {
    "gameCode": {
      "label": "4文字ゲームコード",
      "minLength": 4,
      "maxLength": 4,
      "characterSet": "alphanumeric",
      "transform": "upper",
      "required": true
    }
  },
  "steps": [
    { "op": "extract", "from": "input.code", "pattern": "(?:AGB[- ]?)?([A-Z0-9]{4})", "groups": { "gameCode": 1 } },
    { "op": "fetch", "url": "https://example.org/titles.json", "response": "json", "as": "database" },
    { "op": "lookup", "from": "database", "key": "${gameCode}", "as": "record" },
    { "op": "assign", "target": "title", "paths": ["record.title", "record.name"] }
  ],
  "extensions": ["png", "jpg"]
}
```

### 変数定義

`variables` のキーが変数名です。名前はハードごとに自由に決められます。

- `label`：登録画面に表示する名前
- `placeholder`：入力欄のプレースホルダー
- `minLength` / `maxLength`：最小・最大文字数
- `characterSet`：`alphanumeric` / `digits` / `letters`
- `pattern`：入力値全体に適用する正規表現
- `transform`：`upper` / `lower`
- `required`：必須かどうか（既定値はtrue）
- `source`：アプリの入力情報を変数に渡す場合の参照先（例：`input.title`、`input.platform`、`input.makerCode`）
- `default`：初期値

共通で予約しているテンプレート変数は地域由来の `${region}` と `${coverRegion}` のみです。その他は `lookupConfig.variables` で定義します。画像拡張子は候補ごとにエンジンが `${extension}` へ渡します。

### 現在の初期CSVで使う変数の棚卸し

| 変数 | どこで作るか | 使用先 |
|---|---|---|
| `region` | 地域辞書の `name` | 型番テンプレート・取得手順 |
| `coverRegion` | 地域辞書の `coverRegionCode` | 画像URL |
| `extension` | `lookupConfig.extensions` の候補 | 画像URL |
| `code` | Wii / GameCubeの入力欄 | ゲームID照合の正規表現 |
| `alpha` / `number` | PlayStation / PS2の入力欄 | 型番の組み立て |
| `serial` | PSPの入力欄、またはPS1 / PS2の処理手順 | 画像URL |
| `serialPrefix` | PSP / PS1 / PS2の抽出処理 | PSP画像URL、シリアル再構成 |
| `serialDigits` | PSPの抽出処理 | PSP画像URLの階層 |
| `serialNumber` / `serialSuffix` | 品番抽出処理の中間値 | `serial` の再構成 |
| `gameCode` | GBAの入力欄・抽出処理 | GameDB-GBAの検索キー |
| `gameId` | Wii / GameCubeの照合結果 | GameTDB画像URL |
| `title` | GBAのタイトルDBから抽出 | 必要に応じて表示・別処理へ利用 |
| `imageKey` | GBAのタイトルDBから抽出 | Libretro画像URL |

`input.title`、`input.platform`、`input.code`、`input.codes`、`input.region`、`input.makerCode` は処理エンジンが各画面から受け取る入力データです。これらはそのまま `${...}` で使う予約変数ではありません。URLテンプレートで使いたい値は `variables` に名前を定義し、`source` で入力データから割り当てます。旧実装の `prefix`、`digits`、`gameId` などを全ハード共通の固定変数として持つ方式は廃止しました。`gameId` などは必要なハードの処理手順が生成します。

### 共通処理命令

| op | 機能 |
|---|---|
| `extract` | 入力・前段データから正規表現で値を取り出す |
| `fetch` | URLテンプレートからJSONまたはテキストを取得する。複数URLにも対応 |
| `lookup` | JSONオブジェクトからキーでレコードを取得する。地域別オブジェクトにも対応 |
| `assign` | 前段の結果からタイトル・画像キーなどの値を変数へ割り当てる |
| `parseDat` | DAT形式のゲームID・タイトル一覧を共通形式に変換する |
| `resolveGameId` | タイトル・品番接頭辞・メーカーコード・地域を使い一意のゲームIDを特定する |
| `set` | 既存変数を組み合わせて別の変数を作る |

未対応の命令は実行せずエラーにします。任意のJavaScriptをCSVから実行する仕組みは設けません。

## 初期ハード設定

- Wii / GameCube：DATデータを取得し、ゲームIDを特定してGameTDBの画像URLを生成。
- PlayStation / PlayStation 2：品番から画像URLを生成。
- PSP：品番の英字部分・数字部分を分離して画像URLを生成。
- Game Boy Advance：4文字ゲームコードでGameDB-GBAのタイトルデータを照合し、Libretroの画像名を生成。

画像ファイルの存在、HTTP取得、ブラウザーでの表示は別の検証段階です。外部配信元のCORS、ホットリンク制限、ファイル名表記、地域収録状況によって取得できない場合があります。

## 地域・メーカー

地域辞書は `name` に地域コード、`coverRegionCode` に画像配信用コードを保存します。

| name | coverRegionCode |
|---|---|
| JPN | JA |
| USA | US |
| EUR | EN |

地域にはaliasesや独立したregionCodeを持たせません。メーカー辞書は必要な場合のみ `makerCode` を設定します。

## 既存機能

ゲーム登録・編集・削除・検索、辞書管理、シリーズ親子管理、ゲームCSV、辞書CSV、完全バックアップ（`.yuzo` / `.json`）、復元、IndexedDB / localStorage、画像手動URL指定、タイトル＋ハードでの画像検索、PWAキャッシュを維持する方針です。

バックアップ形式 `retro-shelf-complete-backup-v6` は変更していません。内部辞書IDも維持します。

## 導入

1. 初回起動時に `yuzo_dictionary_cover_settings.csv` を自動で読み込み、辞書設定として保存します。
2. CSV設定を更新した場合は、設定 → 辞書CSV読み込みから新しいCSVを取り込みます。
3. 必要に応じて既存データを `.yuzo` でバックアップします。
4. GitHub Pagesへフォルダー内のファイルを配置します。
5. ブラウザーで再読み込みし、登録・編集・画像取得・バックアップ復元を確認します。

## 検証上の注意

構文・CSV形式・ZIP整合性の検証だけでは、外部データベースや実機PWAでの画像取得成功を保証しません。実タイトルによるGBA、Wii、GameCube、Sony系の取得試験が必要です。
