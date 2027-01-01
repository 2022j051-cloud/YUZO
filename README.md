# 遊蔵（Yūzō）— 再発進版 v1.1

遊蔵は、家庭用ゲームソフトの所蔵品を登録・検索・管理するPWAです。GitHub Pagesで公開し、IndexedDBを主な保存先として使用します。

## 基本方針

- 辞書CSVをハード別設定の唯一の編集元にする。
- JavaScriptはハード名による個別分岐を持たず、CSVの `lookupConfig` を共通エンジンで処理する。
- CSVから任意のJavaScriptは実行しない。取得手順は定義済み命令で構成する。
- ハード固有の変数は、そのハードの `lookupConfig.variables` と処理手順の中だけで扱う。
- 地域コードは地域辞書の `name`、画像用コードは `coverRegionCode` を使う。

## 辞書CSVの列

| 列 | 用途 |
|---|---|
| `category` | 辞書の種類 |
| `entryId` | 辞書項目の一意ID |
| `name` | 項目名。地域では地域コード（JPN / USA / EUR） |
| `aliases` | 別名。地域では使用しない |
| `coverUrlTemplate` | 画像URLテンプレート |
| `lookupConfig` | ハード固有の入力変数と取得手順 |
| `coverRegionCode` | 地域の画像取得用コード |
| `makerCode` | メーカーコード |
| `parentEntryId` | 親シリーズの `entryId`。シリーズ以外では空欄 |

`parentName` は使いません。親子関係は `parentEntryId` で参照します。

## 入力変数の最小仕様

`lookupConfig.variables` のキーが変数名です。入力欄の表示名も変数名を使います。設定するのは `pattern` のみです。

- `pattern`：入力値全体に適用する正規表現。小文字を許可しない場合は `[A-Z]` を使う。
- `label`、`placeholder`、`characterSet`、`minLength`、`maxLength`、`transform`、`required`、`default` は使わない。
- 入力値は自動変換しない。大文字・小文字の扱いは `pattern` で明示する。

## Wiiの画像取得

WiiはタイトルDBやGameID照合を行いません。4文字の大文字英数字コードとURLテンプレートだけを使います。

`lookupConfig`:

```json
{
  "codeTemplate": "${code}",
  "variables": {
    "code": {
      "pattern": "[A-Z0-9]{4}"
    }
  }
}
```

`coverUrlTemplate`:

```text
https://art.gametdb.com/wii/cover/${coverRegion}/${code}.png
```

## 画像取得時のデバッグ

ジャケット取得ボタンを押すと、生成URLを画像確認より先にURL入力欄へ表示します。画像が見つからない、タイムアウトする、または配信元が拒否した場合も、生成済みURLをURL入力欄に残します。URL生成より前の処理で失敗した場合は、古いURLを残さず空欄にします。

拡張子はURLテンプレートに直接記述します。`${extension}` や拡張子の総当たりはありません。

## 取得手順の命令

既存の取得処理で使う命令は `extract`、`fetch`、`parseDat`、`lookup`、`assign`、`resolveGameId`、`set` です。必要なハードだけが `lookupConfig.steps` に記述します。Wiiには取得手順を設定しません。

