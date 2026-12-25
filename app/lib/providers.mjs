// 現在は Claude Code のみ接続。他の CLI を追加したいときは PROVIDERS に追記する。
import { execFile } from 'node:child_process';
import { HttpError } from './files.mjs';

// 英数字で始まる、英数字とハイフンだけの ID（UUID を含む）。オプションに化ける「-」始まりは通さない。
export const isSessionId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/.test(value);

function resumeArgs(id) {
  if (!id) return [];
  if (!isSessionId(id)) throw new Error('会話の ID の形が正しくありません');
  return ['--resume', id];
}

// Claude Code の JSON 出力から結果を取り出す。前後に別の行や文字が混ざっていても探す。見つからなければ null。
export function parseClaudeOutput(stdout) {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim());
  for (const text of [...lines.reverse(), stdout]) {
    const starts = [...text.matchAll(/[[{]/g)].slice(0, 20).map((match) => match.index);
    for (const start of starts) {
      const end = text.lastIndexOf(text[start] === '{' ? '}' : ']');
      if (end < start) continue;
      let value;
      try {
        value = JSON.parse(text.slice(start, end + 1));
      } catch {
        continue;
      }
      // verbose 設定のときは、途中経過も入った配列で届く。
      const found = [value].flat().filter((item) => item?.type === 'result').at(-1);
      if (!found) continue;
      const failed = found.is_error === true || String(found.subtype ?? '').startsWith('error');
      const errors = Array.isArray(found.errors) ? found.errors.join('\n') : '';
      return {
        failed,
        reply: (typeof found.result === 'string' && found.result.trim()) || (failed ? errors || String(found.subtype ?? '') : ''),
        sessionId: isSessionId(found.session_id) ? found.session_id : null,
      };
    }
  }
  return null;
}

// modes・models・efforts は [CLI に渡す値, 画面の表示] の一覧。ここにない値は受け付けない。
// 先頭が初期値。モードの先頭は必ず読み取り中心の安全なものにし、値が空の行は「オプションを付けない」を表す。
// モデルやエフォートを選べない CLI では、[['', '既定']] のように空の値を1行だけ書く。
// editMode は、以前の画面の「ファイル編集も許可」に当たるモード。
// args(prompt, options) は必ず配列で返す。シェルの文字列は組み立てない。
// parse があるプロバイダは、出力から返答と会話の ID を取り出し、次の依頼で同じ会話を呼び出せる。
export const PROVIDERS = {
  claude: {
    name: 'Claude Code',
    // 公式の manual は、その場で人に確認するモード。-p では答えられないため載せない。
    modes: [
      ['plan', 'plan（計画・読み取り）'],
      ['acceptEdits', 'acceptEdits（編集を自動許可）'],
      ['auto', 'auto（自動判定）'],
      ['dontAsk', 'dontAsk（未許可は確認せず拒否）'],
      ['bypassPermissions', 'bypassPermissions（全許可・注意）'],
    ],
    editMode: 'acceptEdits',
    models: [['', 'モデル: 既定'], ['fable', 'Fable 5.2'], ['opus', 'Opus 5.6'], ['sonnet', 'Sonnet 5.6'], ['haiku', 'Haiku 5.5']],
    efforts: [['', 'エフォート: 既定'], ...['low', 'medium', 'high', 'xhigh', 'max'].map((level) => [level, level])],
    parse: parseClaudeOutput,
    args: (prompt, { permissionMode, model, effort, resumeSessionId = null }) => [
      '-p', prompt, ...resumeArgs(resumeSessionId), '--output-format', 'json', '--strict-mcp-config',
      '--permission-mode', permissionMode,
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ],
  },
};

// 以前の版で保存した定期実行などには、今はない AI の名前が残っていることがある。
export function getProvider(id) {
  if (Object.hasOwn(PROVIDERS, id)) return PROVIDERS[id];
  const names = Object.values(PROVIDERS).map(({ name }) => name).join('・');
  throw new HttpError(400, `この AI には接続していません。使えるのは ${names} です`);
}

function pick(label, items, value) {
  if (value === undefined || value === null || value === '') return items[0][0];
  if (!items.some(([id]) => id === value)) throw new HttpError(400, `${label}の指定が正しくありません`);
  return value;
}

// 画面から届いた設定を一覧と照らし合わせる。permission は以前の画面が送っていた形（read / edit）。
export function runOptions(provider, { permissionMode, permission, model, effort }) {
  return {
    permissionMode: pick('モード', provider.modes, permissionMode ?? (permission === 'edit' ? provider.editMode : null)),
    model: pick('モデル', provider.models, model),
    effort: pick('エフォート', provider.efforts, effort),
  };
}

// ログと画面に出す短い形。例: plan / opus / high
export const describeOptions = ({ permissionMode, model, effort }) => [permissionMode, model || 'モデル: 既定', effort || 'エフォート: 既定'].join(' / ');

// `command -v` で実際に探す。名前は引数として渡し、文字列には埋め込まない。
export function findCommand(name) {
  return new Promise((resolve) => {
    execFile('/bin/sh', ['-c', 'command -v "$1"', 'sh', name], { timeout: 5000 }, (error, stdout) => {
      const found = stdout?.trim();
      resolve(!error && found?.startsWith('/') ? found : null);
    });
  });
}

export function detectProviders() {
  return Promise.all(Object.entries(PROVIDERS).map(async ([id, provider]) => {
    const location = await findCommand(id);
    const { name, modes, models, efforts } = provider;
    return { id, name, command: id, installed: Boolean(location), location, modes, models, efforts };
  }));
}
