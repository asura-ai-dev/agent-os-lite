// プロジェクト台帳。projects.local.json がなければ、0件として扱う。
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { HttpError, ROOT, maskHome, readTextIfExists, writeJson } from './files.mjs';

const LOCAL = path.join(ROOT, 'projects.local.json');

const isDirectory = async (target) => Boolean((await stat(target).catch(() => null))?.isDirectory());

function parse(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(409, 'projects.local.json を読めません。JSON の書き方を確認してください');
  }
  if (!Array.isArray(data?.projects)) throw new HttpError(409, 'projects.local.json に projects の配列がありません');
  return data;
}

async function load() {
  const local = await readTextIfExists(LOCAL);
  return local === null ? { projects: [] } : parse(local);
}

// サーバー内だけで使う、実パス入りの1件。
export async function findProject(id) {
  const { projects } = await load();
  const project = projects.find((item) => item.id === id);
  if (!project) throw new HttpError(404, 'プロジェクトが見つかりません');
  return { ...project, exists: await isDirectory(String(project.path)) };
}

export async function listProjects() {
  try {
    const registry = await load();
    const projects = await Promise.all(registry.projects.map(async (project) => ({
      id: String(project.id),
      name: String(project.name ?? project.id),
      displayPath: maskHome(project.path),
      repo: project.repo ?? '',
      keywords: Array.isArray(project.keywords) ? project.keywords : [],
      description: project.description ?? '',
      exists: await isDirectory(String(project.path)),
    })));
    return { projects, error: null };
  } catch (error) {
    if (error instanceof HttpError) return { projects: [], error: error.message };
    throw error;
  }
}

const text = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

let queue = Promise.resolve();

export function addProject(input) {
  const task = queue.then(() => add(input));
  queue = task.catch(() => {});
  return task;
}

async function add(input) {
  const name = text(input.name, 80);
  const rawPath = text(input.path, 1000);
  if (!name) throw new HttpError(400, '名前を入力してください');
  const location = rawPath.replace(/^~(?=\/|$)/, homedir());
  if (!path.isAbsolute(location)) throw new HttpError(400, 'フォルダの場所は「/」か「~/」から始めてください');
  if (!(await isDirectory(location))) throw new HttpError(400, 'フォルダが見つかりません。場所を確認してください');

  const registry = await load();
  const normalized = path.resolve(location);
  if (registry.projects.some((project) => path.resolve(String(project.path)) === normalized)) {
    throw new HttpError(409, 'このフォルダは登録済みです');
  }
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
  let id = base;
  for (let number = 2; registry.projects.some((project) => project.id === id); number += 1) id = `${base}-${number}`;

  registry.projects.push({
    id,
    name,
    path: normalized,
    repo: text(input.repo, 200),
    keywords: text(input.keywords, 300).split(/[,、]/).map((word) => word.trim()).filter(Boolean),
    description: text(input.description, 300),
  });
  await writeJson(LOCAL, registry);
  return { id };
}
