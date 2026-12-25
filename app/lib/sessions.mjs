// セッションの状態・子プロセスの起動と停止・ログ・実行回数の記録。
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, ROOT, maskHome, readTextIfExists, writeJson } from './files.mjs';
import { memoryContext, readMemory } from './memory.mjs';
import { findProject } from './projects.mjs';
import { PROVIDERS, describeOptions, detectProviders, findCommand, getProvider, isSessionId, runOptions } from './providers.mjs';

const DATA_DIR = path.join(ROOT, 'app/.data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const TIMEOUT_MS = (Number(process.env.AGENT_TIMEOUT_SEC) || 1800) * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RUNNING = 5;
const MAX_OUTPUT = 400_000;
const MAX_JSON_OUTPUT = 5_000_000; // JSON は途中で切ると読めないため、多めに取る
const MAX_LOGS = 1000;

const running = new Map(); // セッションID → { child, stop }
let state = { sessions: [], logs: [], runs: [], limits: {}, memoryRefs: [] };

// ---- 保存 ----

export async function loadState() {
  const text = await readTextIfExists(STATE_FILE);
  if (text) {
    try {
      state = { ...state, ...JSON.parse(text) };
    } catch {
      console.warn('app/.data/state.json を読めないため、空の状態で始めます。');
      await writeJson(`${STATE_FILE}.broken-${Date.now()}`, { text });
    }
  }
  if (!state.sessions.some((session) => session.id === 'main')) {
    state.sessions.unshift(newSession({ id: 'main', title: 'メインエージェント' }));
  }
  for (const session of state.sessions) {
    if (session.status !== 'running') continue;
    session.status = 'error';
    session.runStartedAt = null;
    addMessage(session, 'system', 'サーバーが終了したため、実行が中断されました。');
  }
}

let saveTimer = null;
let saving = Promise.resolve();

function save() {
  saveTimer ??= setTimeout(saveNow, 300);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  saving = saving
    .then(() => mkdir(DATA_DIR, { recursive: true }))
    .then(() => writeJson(STATE_FILE, state))
    .catch((error) => console.error('状態を保存できませんでした:', error.message));
  return saving;
}

// ---- セッション ----

// Claude Code の会話の続き方。ID・始めたフォルダ・最後に渡した記憶をそろえて持つ。
const NO_CLAUDE = { claudeSessionId: null, claudeCwd: null, claudeMemory: '' };

function newSession({ id = randomUUID(), title, projectId = null, projectName = '' }) {
  return {
    id, title, projectId, projectName,
    provider: null, settings: '', status: 'idle',
    runStartedAt: null, totalMs: 0, updatedAt: Date.now(), revision: 0, messages: [],
    ...NO_CLAUDE,
  };
}

function touch(session) {
  session.updatedAt = Date.now();
  session.revision += 1;
  save();
}

function addMessage(session, role, text, extra = {}) {
  session.messages.push({ role, text, at: Date.now(), ...extra });
  session.messages = session.messages.slice(-200);
  touch(session);
}

function find(id) {
  const session = state.sessions.find((item) => item.id === id);
  if (!session) throw new HttpError(404, 'セッションが見つかりません');
  return session;
}

// 画面に渡す形。フォルダの場所と記憶の中身は、サーバーの中だけで使う。
function view({ claudeSessionId, claudeCwd, claudeMemory, ...rest }) {
  return { ...rest, resumable: Boolean(claudeSessionId) };
}

function summary(session) {
  const { messages, ...rest } = view(session);
  return { ...rest, messageCount: messages.length };
}

export function listSessions() {
  const count = (status) => state.sessions.filter((session) => session.status === status).length;
  return {
    now: Date.now(),
    counts: { running: count('running'), waiting: count('waiting'), error: count('error') },
    sessions: state.sessions.map(summary),
  };
}

export const getSession = (id) => view(find(id));

export async function createSession({ projectId, title }) {
  const project = await findProject(projectId);
  const name = typeof title === 'string' ? title.trim().slice(0, 80) : '';
  const session = newSession({
    title: name || '新しいセッション',
    projectId: project.id,
    projectName: project.name,
  });
  state.sessions.push(session);
  touch(session);
  return summary(session);
}

// 定期実行の記録先。人が消していたら、新しく作る。
export async function ensureSession(id, { title, projectId }) {
  if (state.sessions.some((session) => session.id === id)) return id;
  const project = projectId ? await findProject(projectId) : null;
  const session = newSession({ title, projectId: project?.id, projectName: project?.name });
  state.sessions.push(session);
  touch(session);
  return session.id;
}

export function deleteSession(id) {
  const session = find(id);
  if (id === 'main') throw new HttpError(400, 'メインエージェントは消せません');
  if (running.has(id)) throw new HttpError(409, '先に停止してください');
  state.sessions = state.sessions.filter((item) => item !== session);
  state.logs = state.logs.filter((entry) => entry.sessionId !== id);
  save();
}

// 人が結果を確かめたら、確認待ちを完了にする。
export function completeSession(id) {
  const session = find(id);
  if (session.status !== 'waiting') throw new HttpError(409, '確認待ちのセッションではありません');
  session.status = 'done';
  touch(session);
  return summary(session);
}

// Claude Code の会話を手放す。画面の会話ログは残す。
export function resetSession(id) {
  const session = find(id);
  if (running.has(id)) throw new HttpError(409, '実行中はリセットできません。先に停止してください');
  Object.assign(session, NO_CLAUDE);
  addMessage(session, 'system', '会話をリセットしました。次の送信から新しい Claude Code 会話で始まります');
  return summary(session);
}

// ---- 実行 ----

const SAFETY = '外部への公開・push・PR作成・削除・課金は行わず、必要なら案として伝えてください。push と PR 作成は、依頼者が画面の「GitHub」タブで承認して実行できます。';

// 初回だけ渡す案内。2回目以降は Claude Code 側の会話に残っている。
function buildFirstPrompt({ project, memory, text }) {
  return [
    'あなたは Agent OS Lite から起動されたエージェントです。日本語で、結論から短く答えてください。',
    '作業フォルダに AGENTS.md があれば最初に読み、従ってください。そこから案内される USER.md（誰のために働くか）・SOUL.md（どう振る舞うか）・MEMORY.md（記憶の目次）も読み、記憶は依頼に関係するファイルだけを開いてください。',
    SAFETY,
    project && `プロジェクト: ${project.name}${project.description ? `（${project.description}）` : ''}`,
    memory && `参照する記憶:\n${memory}`,
    `今回の依頼:\n${text}`,
  ].filter(Boolean).join('\n\n');
}

// 続きの依頼。参照する記憶は、前回から変わった行だけを添える。
// 依頼文が「-」で始まってもオプションと読まれないよう、必ず見出しから始める。
function buildNextPrompt({ previousMemory, memory, text }) {
  const before = previousMemory.split('\n');
  const after = memory.split('\n');
  const added = after.filter((line) => line.trim() && !before.includes(line));
  const removed = before.filter((line) => line.trim() && !after.includes(line));
  return [
    added.length && `参照する記憶に加わったもの:\n${added.join('\n')}`,
    removed.length && `参照する記憶から外れたもの（今後は使わない）:\n${removed.join('\n')}`,
    `今回の依頼:\n${text}`,
  ].filter(Boolean).join('\n\n');
}

// 会話を引き継ぐ仕組みがないプロバイダには、画面の会話を添えて渡す。
function buildPrompt({ messages, project, memory, text }) {
  // mode が dry の行は、以前の版が AI を呼ばずに残したもの。実際の会話ではないので渡さない。
  const history = messages
    .filter((message) => message.role !== 'system' && message.mode !== 'dry')
    .slice(-12)
    .map((message) => `${message.role === 'user' ? '依頼者' : 'エージェント'}: ${message.text.slice(0, 4000)}`)
    .join('\n\n');
  return [
    'あなたは Agent OS Lite から起動されたエージェントです。日本語で、結論から短く答えてください。',
    '作業フォルダに AGENTS.md があれば最初に読み、従ってください。',
    SAFETY,
    project && `プロジェクト: ${project.name}${project.description ? `（${project.description}）` : ''}`,
    memory && `参照する記憶:\n${memory}`,
    history && `これまでの会話:\n${history}`,
    `今回の依頼:\n${text}`,
  ].filter(Boolean).join('\n\n');
}

// fresh は、これまでの会話を引き継がずに始める（定期実行用）。onFinish は、終わったときに結果を受け取る。
export async function sendMessage(id, input, { fresh = false, onFinish } = {}) {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) throw new HttpError(400, '依頼を入力してください');
  if (text.length > 20000) throw new HttpError(400, '依頼は2万文字以内にしてください');
  const provider = getProvider(input.provider);
  const chosen = runOptions(provider, input);

  const { projectId } = find(id);
  const project = projectId ? await findProject(projectId) : null;
  const command = await findCommand(input.provider);
  if (!command) throw new HttpError(400, `${provider.name} が見つかりません。導入してから、もう一度送ってください`);
  if (project && !project.exists) {
    throw new HttpError(400, 'プロジェクトのフォルダが見つかりません。実行するには、実際のフォルダを登録してください');
  }
  const memory = await memoryContext(state.memoryRefs);

  // ここから起動までは await を挟まない（二重起動を防ぐ）。
  const session = find(id);
  if (running.has(id)) throw new HttpError(409, 'このセッションは実行中です');
  if (running.size >= MAX_RUNNING) throw new HttpError(429, `同時に動かせるのは${MAX_RUNNING}件までです`);

  const cwd = project ? project.path : ROOT;
  const resident = Boolean(provider.parse);
  const resumeSessionId = !fresh && resident && session.claudeCwd === cwd && isSessionId(session.claudeSessionId) ? session.claudeSessionId : null;
  const prompt = !resident ? buildPrompt({ messages: fresh ? [] : session.messages, project, memory, text })
    : resumeSessionId ? buildNextPrompt({ previousMemory: session.claudeMemory ?? '', memory, text })
      : buildFirstPrompt({ project, memory, text });
  const args = provider.args(prompt, { ...chosen, resumeSessionId });

  addMessage(session, 'user', text);
  start({ session, command, args, cwd, settings: describeOptions(chosen), providerId: input.provider, resident, resumeSessionId, memory, onFinish });
  return summary(session);
}

function start({ session, command, args, cwd, settings, providerId, resident, resumeSessionId, memory, onFinish }) {
  const startedAt = Date.now();
  const output = { stdout: '', stderr: '' };
  let stopReason = null;
  let finished = false;

  Object.assign(session, { status: 'running', provider: providerId, settings, runStartedAt: startedAt });
  touch(session);
  const label = !resident ? `${providerId} を起動 / ${settings}`
    : `${resumeSessionId ? `会話継続 (claude --resume ${resumeSessionId.slice(0, 8)}...)` : '初回起動 (claude -p)'} / ${settings}`;
  addLog(session, 'command', `${label} / 場所: ${maskHome(cwd)}`);

  // Claude Code の中から起動されたサーバーでも、子の claude が動くようにする。
  const { CLAUDECODE, CLAUDE_CODE_ENTRYPOINT, ...env } = process.env;
  const child = spawn(command, args, {
    cwd,
    env: { ...env, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32', // 孫プロセスまでまとめて止められるようにする
  });

  const signal = (name) => {
    try {
      if (process.platform === 'win32') child.kill(name);
      else process.kill(-child.pid, name);
    } catch { /* すでに終わっている */ }
  };
  let killTimer;
  const stop = (reason) => {
    if (finished || stopReason) return;
    stopReason = reason;
    signal('SIGTERM');
    killTimer = setTimeout(() => signal('SIGKILL'), 5000);
  };
  const timeout = setTimeout(() => stop('timeout'), TIMEOUT_MS);

  for (const stream of ['stdout', 'stderr']) {
    child[stream].setEncoding('utf8');
    child[stream].on('data', (chunk) => {
      const clean = maskHome(chunk.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''));
      const isJson = resident && stream === 'stdout'; // 生の JSON はログに出さず、終わってから整えて残す
      output[stream] = (output[stream] + clean).slice(isJson ? -MAX_JSON_OUTPUT : -MAX_OUTPUT);
      if (!isJson && clean.trim()) addLog(session, stream, clean.trimEnd());
    });
  }

  const done = new Promise((resolve) => {
    const finish = (code, error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(killTimer);
      running.delete(session.id);

      const duration = Date.now() - startedAt;
      session.runStartedAt = null;
      session.totalMs += duration;
      state.runs.push({ provider: providerId, at: startedAt, ms: duration });
      state.runs = state.runs.filter((run) => run.at > Date.now() - WEEK_MS);

      const raw = output.stdout.trim();
      const result = resident ? PROVIDERS[providerId].parse(raw) : null;
      const reply = result ? maskHome(result.reply).slice(0, MAX_OUTPUT) : raw;
      const unreadable = resident && !result && !stopReason && !error && code === 0;
      if (resident && reply) {
        addLog(session, 'stdout', result?.sessionId ? `会話 ${result.sessionId.slice(0, 8)}... の返答:\n${reply}` : reply);
      }
      if (stopReason === 'manual') {
        session.status = 'stopped';
        addMessage(session, 'system', '停止しました。');
      } else if (stopReason || error || code !== 0 || result?.failed || unreadable) {
        session.status = 'error';
        const cause = stopReason === 'timeout' ? '制限時間を超えたため停止しました。'
          : stopReason ? 'サーバーを終了したため停止しました。'
            : unreadable ? 'Claude Code の返答を読み取れませんでした。'
              : `実行に失敗しました（終了コード ${code ?? 'なし'}）。`;
        const detail = error?.message ?? ((result?.failed && reply) || output.stderr.trim() || reply).slice(-1500);
        const hint = !resumeSessionId || stopReason ? ''
          : /No conversation found/i.test(`${output.stderr}\n${raw}`)
            ? '前回の Claude Code 会話が見つかりません。「会話をリセット」を押すと、会話をリセットして新しく始められます。'
            : '続けて失敗するときは、「会話をリセット」で会話をリセットして新しく始められます。';
        addMessage(session, 'error', [cause, maskHome(detail), hint].filter(Boolean).join('\n'));
      } else {
        // 個別セッションは人の確認を待つ。メインは会話なので、そのまま待機に戻る。
        session.status = session.id === 'main' ? 'idle' : 'waiting';
        if (result?.sessionId) Object.assign(session, { claudeSessionId: result.sessionId, claudeCwd: cwd, claudeMemory: memory });
        addMessage(session, 'agent', reply || '（返答は空でした。ログを確認してください）', { provider: providerId });
      }
      addLog(session, 'exit', `終了コード ${code ?? 'なし'} / ${(duration / 1000).toFixed(1)}秒`);
      onFinish?.({ status: session.status, text: session.messages.at(-1).text });
      resolve();
    };
    child.once('error', (error) => finish(null, error));
    child.once('close', (code) => finish(code));
  });
  running.set(session.id, { stop, done });
}

export function stopSession(id) {
  const session = find(id);
  const run = running.get(id);
  if (!run) throw new HttpError(409, '実行中ではありません');
  run.stop('manual');
  return summary(session);
}

export async function shutdown() {
  const runs = [...running.values()];
  for (const run of runs) run.stop('shutdown');
  await Promise.race([
    Promise.all(runs.map((run) => run.done)),
    new Promise((resolve) => setTimeout(resolve, 6000)),
  ]);
  if (saveTimer) await saveNow();
  await saving;
}

// ---- ログ ----

let logId = Date.now();

function addLog(session, kind, text) {
  logId += 1;
  state.logs.push({
    id: logId, at: Date.now(), sessionId: session.id, session: session.title,
    provider: session.provider, kind, text: text.slice(0, 4000),
  });
  if (state.logs.length > MAX_LOGS) state.logs = state.logs.slice(-MAX_LOGS);
  save();
}

export function listLogs(sessionId) {
  const logs = sessionId ? state.logs.filter((entry) => entry.sessionId === sessionId) : state.logs;
  return { logs: logs.slice(-300) };
}

// ---- プロバイダと目安 ----

export async function providerReport() {
  const since = Date.now() - WEEK_MS;
  const providers = await detectProviders();
  return {
    limitNote: '仮・ローカル目安。公式な残量ではなく、この画面から実行した分だけを数えています。',
    providers: providers.map((provider) => {
      const runs = state.runs.filter((run) => run.provider === provider.id && run.at > since);
      return {
        ...provider,
        location: provider.location && maskHome(provider.location),
        week: { runs: runs.length, ms: runs.reduce((total, run) => total + run.ms, 0) },
        weeklyGuide: state.limits[provider.id] ?? null,
      };
    }),
  };
}

export function setWeeklyGuide({ provider, runs }) {
  getProvider(provider);
  if (runs === null) delete state.limits[provider];
  else if (Number.isInteger(runs) && runs > 0 && runs <= 100000) state.limits[provider] = runs;
  else throw new HttpError(400, '目安は1以上の整数で入力してください');
  save();
}

// ---- 記憶の参照状態 ----

export const memoryReport = () => readMemory(state.memoryRefs);

export async function setMemoryRef({ file, active }) {
  const { files } = await readMemory();
  if (!files.some((item) => item.name === file)) throw new HttpError(400, '記憶ファイルが見つかりません');
  state.memoryRefs = state.memoryRefs.filter((name) => name !== file);
  if (active === true) state.memoryRefs.push(file);
  save();
}
