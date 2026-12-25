// プロジェクトの skills/ にある手順書（SKILL.md）を読み書きする。
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, ROOT, isInside, maskHome, writeText } from './files.mjs';
import { findProject } from './projects.mjs';

const MAX_DEPTH = 3; // skills/<分類>/<名前>/SKILL.md まで
const MAX_SKILLS = 200;
const MAX_BYTES = 200_000;

// 使うのは登録済みプロジェクトの skills/ だけ。画面から受け取るのは id で、フォルダの場所は受け取らない。
async function locate(projectId) {
  if (!projectId) return { project: null, root: ROOT }; // 選んでいないときは、付属のスキル
  const project = await findProject(projectId);
  if (!project.exists) throw new HttpError(404, 'プロジェクトのフォルダが見つかりません。場所が変わった可能性があります');
  return { project, root: project.path };
}

export async function readSkills(projectId) {
  const { project, root } = await locate(projectId);
  const found = await scan(root);
  return {
    project: project && { id: String(project.id), name: String(project.name ?? project.id) },
    source: 'skills/',
    ...found,
  };
}

// ---- 編集 ----

const versionOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

// 一覧に出ているスキルの実ファイルだけを返す。skills/ の外を指すものは、書き方やリンクによらず拒否する。
async function findSkillFile(projectId, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\0')) throw new HttpError(400, 'スキルのファイル名が正しくありません');
  const denied = new HttpError(403, '編集できるのは skills/ の中の .md ファイルだけです');
  const parts = relative.split('/');
  if (parts[0] !== 'skills' || parts.length < 2 || relative.includes('\\') || parts.some((part) => ['', '.', '..'].includes(part))) throw denied;
  if (!/\.md$/i.test(relative)) throw denied;

  const root = await realpath((await locate(projectId)).root);
  const base = await realpath(path.join(root, 'skills')).catch(() => null);
  if (!base) throw new HttpError(404, 'skills/ が見つかりません');
  const target = path.join(base, ...parts.slice(1));
  const file = await realpath(target).catch(() => null);
  if (!file) throw (await lstat(target).catch(() => null)) ? denied : new HttpError(404, 'スキルのファイルが見つかりません');
  if (!isInside(root, base) || !isInside(base, file) || !/\.md$/i.test(file)) throw denied;
  const { skills } = await scan(root);
  if (!skills.some((skill) => skill.path === relative)) throw new HttpError(404, 'スキルの一覧にないファイルです');
  return file;
}

// 編集用の全文。伏せ字のまま保存すると中身が変わるため、ここだけは実ファイルをそのまま返す。
export async function readSkillSource(projectId, relative) {
  const content = await readFile(await findSkillFile(projectId, relative), 'utf8');
  return { path: relative, content, version: versionOf(content) };
}

let queue = Promise.resolve();

export function saveSkill(input) {
  const task = queue.then(() => save(input));
  queue = task.catch(() => {});
  return task;
}

// version は、編集を始めたときの版。渡されたら、その後に AI などが書き換えたファイルへの上書きを防ぐ。
async function save({ project, path: relative, content, version }) {
  if (typeof content !== 'string' || !content.trim()) throw new HttpError(400, 'スキルの内容を入力してください');
  const file = await findSkillFile(project, relative);
  const before = await readFile(file, 'utf8');
  if (version !== undefined && version !== versionOf(before)) {
    throw new HttpError(409, '編集中に、ほかの操作でファイルが変わりました。内容を控えてから、開き直してください');
  }
  // 入力欄は改行を LF にそろえるので、元が CRLF のファイルは CRLF に戻す。
  const text = before.includes('\r\n') ? content.replace(/\r?\n/g, '\r\n') : content;
  if (Buffer.byteLength(text) > MAX_BYTES) throw new HttpError(400, 'スキルは 200KB 以内にしてください');
  await writeText(file, text, (await stat(file)).mode & 0o777);
  return { skill: { path: relative, ...parseSkill(maskHome(text), relative) }, version: versionOf(text) };
}

// ---- 一覧 ----

async function scan(projectPath) {
  const root = await realpath(projectPath);
  const base = await realpath(path.join(root, 'skills')).catch(() => null);
  if (!base) return { skills: [], skipped: [] };
  if (!isInside(root, base)) throw new HttpError(403, 'skills/ がプロジェクトの外を指しているため、読み込めません');

  const skills = [];
  const skipped = [];
  const seen = new Set([base]); // 自分自身を指すリンクで回り続けないようにする

  async function walk(directory, relative, depth) {
    const names = (await readdir(directory).catch(() => [])).filter((name) => !name.startsWith('.') && name !== 'node_modules').sort();
    // SKILL.md があるフォルダは1つのスキルなので、その中の資料までは探さない。
    const targets = depth > 0 && names.includes('SKILL.md') ? ['SKILL.md'] : names;
    for (const name of targets) {
      if (skills.length >= MAX_SKILLS) return;
      const child = path.posix.join(relative, name);
      const real = await realpath(path.join(directory, name)).catch(() => null);
      if (!real || seen.has(real)) continue;
      if (!isInside(base, real)) { // シンボリックリンクで外へ出るもの
        skipped.push({ path: child, reason: 'skills/ の外を指すリンク' });
        continue;
      }
      const info = await stat(real).catch(() => null);
      if (info?.isDirectory() && depth < MAX_DEPTH) {
        seen.add(real);
        await walk(real, child, depth + 1);
      }
      const isSkill = depth === 0 ? /\.md$/i.test(name) : name === 'SKILL.md';
      if (!info?.isFile() || !isSkill) continue;
      seen.add(real);
      if (info.size > MAX_BYTES) {
        skipped.push({ path: child, reason: 'ファイルが大きすぎる' });
        continue;
      }
      const text = await readFile(real, 'utf8').catch(() => null);
      if (text === null) skipped.push({ path: child, reason: '読み取れない' });
      else skills.push({ path: child, ...parseSkill(maskHome(text), child) });
    }
  }
  await walk(base, 'skills', 0);
  return { skills, skipped };
}

// ---- SKILL.md の読み取り ----

function parseSkill(text, file) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const end = lines[0].trim() === '---' ? lines.findIndex((line, index) => index > 0 && line.trim() === '---') : -1;
  const head = end > 0 ? lines.slice(1, end) : [];
  const body = lines.slice(end + 1);
  const heading = body.find((line) => /^#{1,6}\s+\S/.test(line))?.replace(/^#+\s+/, '');
  const fileName = path.posix.basename(file) === 'SKILL.md' ? path.posix.basename(path.posix.dirname(file)) : path.posix.basename(file, path.posix.extname(file));
  return {
    name: (readField(head, 'name') || plain(heading ?? '') || fileName).slice(0, 120),
    description: (readField(head, 'description') || firstParagraph(body)).slice(0, 500),
    frontmatter: head.join('\n').trim(),
    body: body.join('\n').trim(),
  };
}

// YAML のうち「キー: 値」と、字下げで続く複数行だけを読む。
function readField(lines, key) {
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  if (start < 0) return '';
  const first = lines[start].slice(key.length + 1).trim();
  const rest = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    rest.push(line.trim());
  }
  const isBlock = /^[|>][-+\d]*$/.test(first);
  const value = [isBlock ? '' : first, ...rest].filter(Boolean).join(' ');
  if (isBlock) return value;
  const quoted = value.match(/^(["'])(.*)\1$/);
  if (quoted) return quoted[1] === '"' ? quoted[2].replace(/\\(["\\])/g, '$1') : quoted[2].replaceAll("''", "'");
  return value.replace(/(^|\s)#.*$/, '').trim();
}

const plain = (text) => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim();

function firstParagraph(lines) {
  const paragraph = [];
  let inCode = false;
  for (const line of lines) {
    const isFence = line.startsWith('```');
    if (isFence) inCode = !inCode;
    const isText = line.trim() && !isFence && !inCode && !/^(#{1,6}\s|---+\s*$)/.test(line);
    if (isText) paragraph.push(line.trim().replace(/^(?:[-*+>]|\d+[.)])\s+/, ''));
    else if (paragraph.length) break;
  }
  return plain(paragraph.join(' '));
}
