# Agent OS Lite

非エンジニアでも自分の PC で動かせる、簡易版 Agent OS のスターターです。
Claude Code にこのフォルダを渡せば、画面も機能も自分好みに改造できます。

## はじめ方

必要なのは Node.js 20 以上だけです。`npm install` は要りません（macOS・Linux 対応。Windows は WSL を使います）。

```sh
git clone https://github.com/asura-ai-dev/agent-os-lite.git
cd agent-os-lite
node app/server.mjs
```

ブラウザで `http://127.0.0.1:4321` を開きます。終わるときは Ctrl + C です。

**現在つながっている AI は Claude Code（`claude`）のみです。** 仕事を頼む前に、入れてログインしておきます。
他の AI につなぎたいときは、`app/lib/providers.mjs` を編集するか、Claude Code に「この AI につながるように組み替えて」と頼むと拡張できます。

## 主な機能

- **メインエージェント**：右の「メイン」から仕事を頼む。Claude Code は初回に `claude -p`、2回目から `--resume` で動き、サーバーを再起動しても同じ会話を続けられる
- **Claude Code の設定**：入力欄の左の `+` で、モード・モデル・エフォートを選ぶ。今の設定は入力欄の上に出る
- **オンデマンド記憶**：AI は最初に目次の `MEMORY.md` だけを読み、依頼に合う記憶（JSONL）だけを開く。「記憶」タブでつながりを見て、追記もできる
- **スキル**：`skills/<名前>/SKILL.md` に書いた手順が、「スキル」タブにカードで並ぶ。カードにマウスを重ねると「編集」と「実行」が出る
- **プロジェクト登録**：左の「プロジェクト」の横の `+` から、自分のフォルダを登録する。プロジェクトごとにセッションを分けて動かせる
- **成果物**：`outputs/` に置いた Markdown・HTML・画像を、右の「成果物」タブで見る
- **GitHub**：登録したプロジェクトのコミット・push・PR 作成を、確認画面で承認してから実行する（PR 作成には GitHub CLI の `gh` が必要）
- **定期実行**：「自動」タブに「毎朝8時」「平日9時30分」のように書くと、その時刻に AI が動く（サーバーの起動中のみ）
- **完了通知**：右上のベルを ON にすると、セッションの完了とエラーを音と OS の通知で知らせる（OS の通知はブラウザの許可が必要）

最初のモードは、読み取り中心の `plan` です。ファイルを書き換える仕事を頼むときは、`+` から `acceptEdits` などに切り替えます。

最初はプロジェクトが0件で、「スキル」タブには付属のスキルが並びます。スキルの「実行」には、プロジェクトの登録が必要です。登録すると「スキル」タブはそのプロジェクトの `skills/` に切り替わります。このフォルダ自体を登録すれば、付属のスキルも実行できます。

## 自分用に書き換える

次の3つは見本です。自分の内容に書き換えてください。

| ファイル | 書くこと |
|---|---|
| `agent-docs/USER.md` | 自分のプロフィールと好み |
| `agent-docs/SOUL.md` | AI の役割・話し方・行動原則 |
| `memory/youtube.jsonl` | 覚えておいてほしいこと（1行に1つ） |

このフォルダで Claude Code を開き、次のように頼んでも作り変えられます。

```text
USER.md と SOUL.md と memory/youtube.jsonl は見本です。
私に質問しながら、私用に書き換えてください。
記憶の分野を変えるときは、MEMORY.md の目次も合わせてください。
```

## フォルダ構成

```text
agent-os-lite/
├── AGENTS.md                 # AI が最初に読む作業ルール
├── README.md
├── projects.example.json     # プロジェクト登録の書き方の見本（画面には出ない）
├── agent-docs/               # AI が起動時に読むファイル
│   ├── USER.md               # 誰のために働くか（見本）
│   ├── SOUL.md               # どう振る舞うか（見本）
│   └── MEMORY.md             # 記憶の目次
├── memory/                   # 分野別の記憶（JSONL）
│   ├── youtube.jsonl         # YouTube の運営・企画（見本）
│   ├── dev.jsonl             # 開発・ツール・エラー対処（空）
│   └── decisions.jsonl       # 決めたことと理由（空）
├── skills/                   # 繰り返し使う手順
│   ├── orchestration/SKILL.md  # 別の AI や別リポに仕事を任せる
│   └── memory-update/
│       └── SKILL.md          # 記憶の追記と整理
├── outputs/                  # AI が作った成果物の置き場（空）
└── app/
    ├── server.mjs            # サーバー（ここから起動）
    ├── lib/                  # サーバー側の処理
    ├── public/               # 画面
    └── test/                 # テスト
```

## 注意事項

- **外部に公開しない**：ログイン機能がありません。自分の PC の中だけで使ってください
- **git に入らないもの**：`.env`、`projects.local.json`（登録したプロジェクト）、`memory/*.local.jsonl`（私的な記憶）、`app/.data/`（会話とログ）
- **git に入るもの**：上の `*.local.jsonl` 以外の記憶と、`outputs/` の成果物。自分の GitHub に上げる前に中身を確かめてください。私的なことは `memory/private.local.jsonl` に書きます
- **パスワードや API キー**は、記憶にもスキルにも書かないでください
