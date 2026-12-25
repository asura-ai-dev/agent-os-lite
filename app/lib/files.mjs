// ファイルの読み書きと、許可フォルダの外へ出ないための確認。
import { randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const isInside = (base, target) => target === base || target.startsWith(base + path.sep);

// dirName（例: "outputs"）の中だけを指す絶対パスを返す。外を指すものは拒否する。
export async function resolveInside(dirName, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0')) {
    throw new HttpError(400, 'ファイル名が正しくありません');
  }
  const base = await realpath(path.join(ROOT, dirName));
  const target = path.resolve(base, relative);
  if (!isInside(base, target)) throw new HttpError(403, '許可されていない場所です');

  // シンボリックリンク経由で外へ出るものも拒否する。
  const real = await realpath(target).catch(() => null);
  if (real) {
    if (!isInside(base, real)) throw new HttpError(403, '許可されていない場所です');
    return real;
  }
  if (await lstat(target).catch(() => null)) throw new HttpError(403, 'リンク切れのファイルは使えません');
  return target;
}

export async function readTextIfExists(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// 書きかけのファイルが残らないよう、別名で書いてから置き換える。
export async function writeText(file, text, mode = 0o600) {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { mode, flag: 'wx' });
    await chmod(temporary, mode);
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export const writeJson = (file, value) => writeText(file, `${JSON.stringify(value, null, 2)}\n`);

// 画面には個人のホームパスを出さない。
export function maskHome(text) {
  return String(text ?? '').replaceAll(homedir(), '~');
}

const TYPES = {
  '.md': 'markdown', '.html': 'html', '.htm': 'html',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.svg': 'image',
};

export async function listOutputs() {
  const files = [];
  async function walk(relative, depth) {
    const entries = await readdir(path.join(ROOT, 'outputs', relative), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory() && depth < 5) await walk(child, depth + 1);
      const type = TYPES[path.extname(entry.name).toLowerCase()];
      if (!entry.isFile() || !type) continue;
      const info = await stat(path.join(ROOT, 'outputs', child)).catch(() => null);
      if (info) files.push({ path: child, name: entry.name, type, size: info.size, updatedAt: info.mtimeMs });
    }
  }
  await walk('', 0);
  return files.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 300);
}

const DOCS = [
  { id: 'agents', title: 'AGENTS.md', path: 'AGENTS.md', role: '作業ルール' },
  { id: 'user', title: 'USER.md', path: 'agent-docs/USER.md', role: '誰のために働くか' },
  { id: 'soul', title: 'SOUL.md', path: 'agent-docs/SOUL.md', role: 'どう振る舞うか' },
  { id: 'memory', title: 'MEMORY.md', path: 'agent-docs/MEMORY.md', role: '記憶の目次' },
];

export function readDocs() {
  return Promise.all(DOCS.map(async (doc) => {
    const content = await readTextIfExists(path.join(ROOT, doc.path));
    return { ...doc, exists: content !== null, content: content ?? '' };
  }));
}
