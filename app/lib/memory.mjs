// 記憶（1行1件の JSONL）の読み込み・追記と、依存関係グラフのデータ作り。
import { appendFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, ROOT, readTextIfExists, resolveInside } from './files.mjs';

const PRIVATE = 'private.local.jsonl';
const PREFIX = { 'youtube.jsonl': 'yt', 'dev.jsonl': 'dev', 'decisions.jsonl': 'dec', [PRIVATE]: 'prv' };
const SECRET = /\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})/;

function parseRecords(text) {
  const records = [];
  const invalid = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const record = JSON.parse(line);
      if (!record || typeof record.text !== 'string') throw new Error('text がありません');
      records.push({ ...record, line: index + 1 });
    } catch {
      invalid.push(index + 1);
    }
  });
  return { records, invalid };
}

// MEMORY.md の表から「話題 → ファイル名」を読む。
function readIndex(markdown) {
  const topics = new Map();
  for (const line of markdown.split(/\r?\n/)) {
    const cells = line.split('|').map((cell) => cell.trim());
    const file = cells[2]?.match(/([\w.-]+\.jsonl)/)?.[1];
    if (cells.length >= 4 && file) topics.set(file, cells[1]);
  }
  return topics;
}

export async function readMemory(activeRefs = []) {
  const [agents, index, entries] = await Promise.all([
    readTextIfExists(path.join(ROOT, 'AGENTS.md')),
    readTextIfExists(path.join(ROOT, 'agent-docs/MEMORY.md')),
    readdir(path.join(ROOT, 'memory'), { withFileTypes: true }).catch(() => []),
  ]);
  const topics = readIndex(index ?? '');
  const names = entries.filter((entry) => entry.isFile() && /^\w[\w.-]*\.jsonl$/.test(entry.name)).map((entry) => entry.name);
  const all = new Set([...topics.keys(), ...names]);

  const files = await Promise.all([...all].map(async (name) => {
    const text = await readTextIfExists(await resolveInside('memory', name));
    return {
      name,
      path: `memory/${name}`,
      topic: topics.get(name) ?? null,
      indexed: topics.has(name),
      exists: text !== null,
      private: name.endsWith('.local.jsonl'),
      active: activeRefs.includes(name),
      ...parseRecords(text ?? ''),
    };
  }));

  // 実際の Markdown リンクから、起動時に読むファイルを見つける。
  const linked = [...(agents ?? '').matchAll(/\]\((agent-docs\/[\w.-]+\.md)\)/g)].map((match) => match[1]);
  const docs = [...new Set(linked)];
  const edges = docs.map((doc) => ({ from: 'AGENTS.md', to: doc, kind: 'startup' }));
  if (docs.includes('agent-docs/MEMORY.md')) {
    for (const file of files) {
      if (file.indexed) edges.push({ from: 'agent-docs/MEMORY.md', to: file.path, kind: 'on-demand' });
    }
  }
  return { files, graph: { docs: ['AGENTS.md', ...docs], edges } };
}

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
};

let queue = Promise.resolve();

// 同時に追記されても id が重ならないよう、1件ずつ処理する。
export function appendMemory(input) {
  const task = queue.then(() => append(input));
  queue = task.catch(() => {});
  return task;
}

async function append({ file, text }) {
  const cleaned = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!cleaned) throw new HttpError(400, '覚えることを入力してください');
  if (cleaned.length > 1000) throw new HttpError(400, '1000文字以内で書いてください');
  if (SECRET.test(cleaned)) throw new HttpError(400, 'APIキーのような文字列が入っています。記憶には書けません');

  const { files } = await readMemory();
  const target = files.find((item) => item.name === file);
  if (!target) throw new HttpError(400, 'この記憶ファイルには書けません');

  const location = await resolveInside('memory', target.name);
  const current = target.exists ? await readFile(location, 'utf8') : '';
  const ids = target.records.map((record) => String(record.id ?? '').match(/^(.+)-(\d+)$/)).filter(Boolean);
  const prefix = ids.at(-1)?.[1] ?? PREFIX[target.name] ?? target.name.split('.')[0];
  const next = Math.max(0, ...ids.filter((id) => id[1] === prefix).map((id) => Number(id[2]))) + 1;
  const record = { id: `${prefix}-${String(next).padStart(3, '0')}`, date: today(), status: 'active', text: cleaned };

  const separator = current && !current.endsWith('\n') ? '\n' : '';
  await appendFile(location, `${separator}${JSON.stringify(record)}\n`, { mode: 0o600 });
  return record;
}

// 「参照中」にした記憶のうち、status が active の行だけを依頼文に添える。
export async function memoryContext(activeRefs) {
  if (!activeRefs.length) return '';
  const { files } = await readMemory(activeRefs);
  return files
    .filter((file) => file.active)
    .map((file) => {
      const lines = file.records.filter((record) => record.status === 'active').slice(-30).map((record) => `- ${record.text}`);
      return lines.length ? `${file.path}\n${lines.join('\n')}` : '';
    })
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 12000);
}
