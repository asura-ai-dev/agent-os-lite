# MEMORY.md（記憶の目次）

不要な記憶を毎回読ませないための目次。今の話題に合うファイルだけを開く。

| 話題 | 開くファイル |
|---|---|
| YouTube の運営・企画・メンバーシップ | [youtube.jsonl](../memory/youtube.jsonl) |
| 開発・ツール・エラー対処 | [dev.jsonl](../memory/dev.jsonl) |
| 過去の決定と理由 | [decisions.jsonl](../memory/decisions.jsonl) |
| 予定・生活・プライベート | `memory/private.local.jsonl`（各自作成・git 管理外） |

## 書式とルール

1行に1つの記憶を書く。

```json
{"id":"dev-001","date":"YYYY-MM-DD","status":"active","text":"覚えることを1文で"}
```

- 追記：合うファイルの末尾に1行足す。`id` は重ねない
- 更新：古い行の `status` を `old` に変え、新しい行を足す。使うのは `active` の行だけ
- 決定は、理由も `text` に入れる
- 私的なことは `private.local.jsonl` だけに書く。パスワードや API キーはどこにも書かない
