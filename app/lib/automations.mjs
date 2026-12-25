// 定期実行。予定の保存と、時刻が来たときの起動を受け持つ。実行そのものは sessions.mjs に任せる。
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, ROOT, readTextIfExists, writeJson } from './files.mjs';
import { findProject } from './projects.mjs';
import { getProvider, runOptions } from './providers.mjs';
import { cronMatches, nextRun, parseNaturalSchedule } from './schedule.mjs';
import * as sessions from './sessions.mjs';

const DATA_DIR = path.join(ROOT, 'app/.data');
const FILE = path.join(DATA_DIR, 'automations.json');
const CHECK_MS = 10_000;
const MAX_ITEMS = 100;
const EXAMPLES = ['毎朝8時', '平日9時', '毎週月曜8時', '1時間ごと'];

let items = [];
let timer = null;
let saving = Promise.resolve();

const currentMinute = () => Math.floor(Date.now() / 60_000);

// ---- 保存 ----

export async function loadAutomations() {
  const text = await readTextIfExists(FILE);
  if (!text) return;
  try {
    const saved = JSON.parse(text).automations;
    for (const item of saved) nextRun(item.cron); // 壊れた予定は、ここで見つける
    items = saved;
  } catch {
    console.warn('app/.data/automations.json を読めないため、定期実行は空の状態で始めます。');
    await writeJson(`${FILE}.broken-${Date.now()}`, { text });
  }
  for (const item of items) {
    if (item.lastStatus === 'running') Object.assign(item, { lastStatus: 'error', lastSummary: 'サーバーが終了したため、実行が中断されました。' });
  }
}

function save() {
  saving = saving
    .then(() => mkdir(DATA_DIR, { recursive: true }))
    .then(() => writeJson(FILE, { automations: items }))
    .catch((error) => console.error('定期実行を保存できませんでした:', error.message));
  return saving;
}

// ---- 一覧と編集 ----

function find(id) {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new HttpError(404, '定期実行が見つかりません');
  return item;
}

function view({ firedMinute, ...item }) {
  return { ...item, ...(item.enabled ? nextRun(item.cron) : { nextRunAt: null, nextLabel: '停止中' }) };
}

export const listAutomations = () => ({ examples: EXAMPLES, automations: items.map(view) });

export const previewSchedule = ({ scheduleText }) => parseNaturalSchedule(scheduleText);

export async function addAutomation(input) {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const schedule = parseNaturalSchedule(input.scheduleText);
  const providerId = input.provider ?? 'claude';
  if (!schedule.ok) throw new HttpError(400, schedule.message);
  if (!prompt) throw new HttpError(400, '何をしてほしいかを書いてください');
  if (prompt.length > 20000) throw new HttpError(400, '依頼は2万文字以内にしてください');
  const chosen = runOptions(getProvider(providerId), input);
  const project = input.projectId ? await findProject(input.projectId) : null;
  if (project && !project.exists) throw new HttpError(400, 'プロジェクトのフォルダが見つかりません。実際のフォルダを登録してください');
  if (items.length >= MAX_ITEMS) throw new HttpError(400, `定期実行は${MAX_ITEMS}件までです`);

  const firstLine = prompt.split('\n')[0];
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : '';
  const item = {
    id: randomUUID(),
    title: title || (firstLine.length > 30 ? `${firstLine.slice(0, 30)}…` : firstLine),
    scheduleText: input.scheduleText.trim(), cron: schedule.cron,
    projectId: project?.id ?? null, provider: providerId, ...chosen, prompt,
    enabled: true, lastRunAt: null, lastStatus: null, lastSummary: '',
    sessionId: null,
    firedMinute: currentMinute(), // 追加した瞬間の時刻では動かさず、次の回から始める
  };
  items.push(item);
  await save();
  return view(item);
}

export async function toggleAutomation(id, { enabled }) {
  const item = find(id);
  item.enabled = typeof enabled === 'boolean' ? enabled : !item.enabled;
  if (item.enabled) item.firedMinute = currentMinute();
  await save();
  return view(item);
}

export async function deleteAutomation(id) {
  const item = find(id);
  items = items.filter((entry) => entry !== item);
  await save();
}

// ---- 実行 ----

const STATUS = { waiting: 'done', idle: 'done' }; // セッションの「確認待ち」は、定期実行としては完了

const shorten = (text) => text.replace(/[#*`>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

export async function runAutomation(id) {
  const item = find(id);
  if (item.lastStatus === 'running') throw new HttpError(409, '前回の実行がまだ続いています');
  const before = { lastRunAt: item.lastRunAt, lastStatus: item.lastStatus, lastSummary: item.lastSummary };
  Object.assign(item, { lastRunAt: Date.now(), lastStatus: 'running', lastSummary: '' });
  try {
    item.sessionId = await sessions.ensureSession(item.sessionId, item);
    await sessions.sendMessage(item.sessionId, { ...item, text: item.prompt }, {
      fresh: true,
      onFinish: ({ status, text }) => {
        Object.assign(item, { lastStatus: STATUS[status] ?? status, lastSummary: shorten(text) });
        save();
      },
    });
  } catch (error) {
    // 409 は、人が同じセッションで会話中のとき。実行していないので、前回の結果を残す。
    Object.assign(item, error.status === 409 ? before : { lastStatus: 'error', lastSummary: error.message });
    throw error;
  } finally {
    save();
  }
  return view(item);
}

function check() {
  const minute = currentMinute();
  const now = new Date();
  for (const item of items) {
    if (!item.enabled || item.firedMinute === minute || !cronMatches(item.cron, now)) continue;
    item.firedMinute = minute; // 同じ分に二度動かさない
    runAutomation(item.id).catch((error) => console.warn(`定期実行「${item.title}」を始められませんでした: ${error.message}`));
  }
}

export function startScheduler() {
  check();
  timer = setInterval(check, CHECK_MS);
}

export const stopScheduler = () => clearInterval(timer);

export const flushAutomations = () => saving;
