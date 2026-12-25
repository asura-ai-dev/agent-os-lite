## 最初に読むファイル

起動したら、作業の前に次の3ファイルを上から順に読み、内容に従う。

1. [USER.md](agent-docs/USER.md)：誰のために働くか（ユーザーのプロフィールと好み）
2. [SOUL.md](agent-docs/SOUL.md)：どう振る舞うか（AIの役割・話し方・行動原則）
3. [MEMORY.md](agent-docs/MEMORY.md)：記憶の目次（どの話題のときに、どの記憶ファイルを開くか）

## 記憶の読み方

- 起動時に読むのは目次の `MEMORY.md` まで。`memory/` は、作業に関係するファイルだけを開く。
- 記憶は1行1件の JSONL。書式と追記・更新のルールは `MEMORY.md` に従う。
- 私的な記憶は `memory/private.local.jsonl`（git 管理外）だけに書く。

## プロジェクトの切り替え

1. 依頼の対象を `projects.local.json` の `name` と `keywords` から探す。ファイルがなければ、`projects.example.json` の形式を案内する。
2. 見つかったら、その `path` を作業ディレクトリにして作業するか、worker を起動する。そこに `AGENTS.md` があれば従う。
3. 未登録、または候補が複数あるときは、ユーザーに確認する。未登録なら、確認後に `projects.local.json` へ追加する。

## 食い違うとき

内容が食い違うときは、この AGENTS.md の「守ること」を優先する。

## 守ること

- 飾りのKPIや観賞用だけの画面を作らない。仕事の依頼口・複数セッション状態・Claude Code 連携・成果物一覧・GitHub連携を実用的に動かす。
- 非エンジニアが Claude Code にURLまたは手順を渡すだけで導入・起動できるシンプルさを優先する。
- 認証情報・APIキー・個人のローカル絶対パス・本名・他リポの非公開情報をコードやサンプルデータに混ぜない。
- 外に出す操作（GitHub push・公開・課金）は必ずユーザーの承認を待つ。
- 作業で作った成果物（Markdown・HTML・画像など）は `outputs/` に置く。画面の「成果物」タブからそのまま確認できる。

## フォルダの地図

- `agent-docs/`：起動時に読む3ファイルの置き場
- `memory/`：分野別の記憶（`youtube.jsonl`・`dev.jsonl`・`decisions.jsonl`、git 管理外の `private.local.jsonl`）
- `skills/`：繰り返し使う手順（`<名前>/SKILL.md`）の置き場。画面の「スキル」タブにカードで並ぶ
- `outputs/`：AIが作った成果物（HTML・Markdown・画像等）の置き場
- `projects.example.json` / `projects.local.json`：プロジェクト登録の見本 / 実際の登録（git 管理外）
- `app/`：ローカルで動く簡易版 Agent OS のUIとバックエンド。`node app/server.mjs` で起動し、`http://127.0.0.1:4321` を開く（npm install は不要）
