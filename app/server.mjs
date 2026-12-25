// Agent OS Lite のサーバー。起動: node app/server.mjs
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import * as automations from './lib/automations.mjs';
import { HttpError, listOutputs, readDocs, resolveInside } from './lib/files.mjs';
import { commitChanges, createPullRequest, pushBranch, readGithub, readWorkspace } from './lib/github.mjs';
import { appendMemory } from './lib/memory.mjs';
import { addProject, listProjects } from './lib/projects.mjs';
import * as sessions from './lib/sessions.mjs';
import { readSkillSource, readSkills, saveSkill } from './lib/skills.mjs';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 4321;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const WILDCARD = ['0.0.0.0', '::'];

// ほかのサイトがこのサーバーを勝手に操作できないよう、名乗ってよいホスト名を絞る。
const allowedHosts = new Set([
  ...LOOPBACK,
  ...(WILDCARD.includes(HOST) ? [] : [HOST.includes(':') && !HOST.startsWith('[') ? `[${HOST}]` : HOST]),
  ...(process.env.ALLOWED_HOSTS ?? '').split(',').map((name) => name.trim()).filter(Boolean),
].map((name) => name.toLowerCase()));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

const APP_CSP = "default-src 'self'; img-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
// 成果物の HTML は、画面本体の API に触れない隔離された状態で開く。
const OUTPUT_CSP = 'sandbox allow-scripts allow-popups';

// ---- API ----

const routes = {
  'GET /api/docs': async () => ({ docs: await readDocs() }),
  'GET /api/memory': () => sessions.memoryReport(),
  'POST /api/memory': async ({ body }) => ({ record: await appendMemory(body) }),
  'POST /api/memory/refs': async ({ body }) => { await sessions.setMemoryRef(body); return { ok: true }; },
  'GET /api/projects': () => listProjects(),
  'POST /api/projects': ({ body }) => addProject(body),
  'GET /api/skills': ({ query }) => readSkills(query.get('project')),
  'GET /api/skills/source': ({ query }) => readSkillSource(query.get('project'), query.get('path')),
  'POST /api/skills/save': ({ body }) => saveSkill(body),
  'GET /api/outputs': async () => ({ files: await listOutputs() }),
  'GET /api/github': ({ query }) => readGithub(query.get('project')),
  'GET /api/github/workspace': ({ query }) => readWorkspace(query.get('project')),
  'POST /api/github/commit': ({ body }) => commitChanges(body),
  'POST /api/github/push': ({ body }) => pushBranch(body),
  'POST /api/github/pr': ({ body }) => createPullRequest(body),
  'GET /api/automations': () => automations.listAutomations(),
  'POST /api/automations': ({ body }) => automations.addAutomation(body),
  'POST /api/automations/preview': ({ body }) => automations.previewSchedule(body),
  'POST /api/automations/:id/toggle': ({ id, body }) => automations.toggleAutomation(id, body),
  'POST /api/automations/:id/run': ({ id }) => automations.runAutomation(id),
  'DELETE /api/automations/:id': async ({ id }) => { await automations.deleteAutomation(id); return { ok: true }; },
  'GET /api/providers': () => sessions.providerReport(),
  'POST /api/providers/guide': ({ body }) => { sessions.setWeeklyGuide(body); return { ok: true }; },
  'GET /api/logs': ({ query }) => sessions.listLogs(query.get('session')),
  'GET /api/sessions': () => sessions.listSessions(),
  'POST /api/sessions': ({ body }) => sessions.createSession(body),
  'GET /api/sessions/:id': ({ id }) => sessions.getSession(id),
  'DELETE /api/sessions/:id': ({ id }) => { sessions.deleteSession(id); return { ok: true }; },
  'POST /api/sessions/:id/messages': ({ id, body }) => sessions.sendMessage(id, body),
  'POST /api/sessions/:id/stop': ({ id }) => sessions.stopSession(id),
  'POST /api/sessions/:id/reset': ({ id }) => sessions.resetSession(id),
  'POST /api/sessions/:id/complete': ({ id }) => sessions.completeSession(id),
};

// スキルの全文（200KB まで）は、JSON にすると記号の分だけ膨らむ。
const BODY_LIMIT = { '/api/skills/save': 1_300_000 };

async function readBody(request, limit = 200_000) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'JSON で送ってください');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '送る内容が大きすぎます');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* 下でまとめて返す */ }
  throw new HttpError(400, 'JSON の形が正しくありません');
}

async function handleApi(request, url) {
  const isKnown = (pathname) => Object.keys(routes).some((key) => key.endsWith(` ${pathname}`));
  // 決まった名前の行き先（/preview など）を、ID より先に見る。
  const match = isKnown(url.pathname) ? null : url.pathname.match(/^\/api\/(sessions|automations)\/([\w-]+)(\/\w+)?$/);
  const pathname = match ? `/api/${match[1]}/:id${match[3] ?? ''}` : url.pathname;
  const handler = routes[`${request.method} ${pathname}`];
  if (!handler) {
    throw isKnown(pathname) ? new HttpError(405, 'この操作はできません') : new HttpError(404, '見つかりません');
  }
  const body = request.method === 'POST' ? await readBody(request, BODY_LIMIT[pathname]) : null;
  return handler({ body, query: url.searchParams, id: match?.[2] });
}

// ---- 送り返す ----

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}

async function sendFile(request, response, directory, relative, csp) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'この操作はできません');
  const file = await resolveInside(directory, relative);
  const type = MIME[path.extname(file).toLowerCase()];
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || !type) throw new HttpError(404, '見つかりません');
  response.writeHead(200, {
    'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-cache',
    'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  });
  if (request.method === 'HEAD') response.end();
  else createReadStream(file).on('error', () => response.destroy()).pipe(response);
}

function checkOrigin(request) {
  const host = (request.headers.host ?? '').toLowerCase();
  if (!allowedHosts.has(host.replace(/:\d+$/, ''))) {
    throw new HttpError(403, '許可されていないホスト名です。環境変数 ALLOWED_HOSTS に追加してください');
  }
  const { origin } = request.headers;
  if (!origin) return;
  if (!URL.canParse(origin) || new URL(origin).host !== host) throw new HttpError(403, '別のサイトからの操作は受け付けません');
}

const server = createServer(async (request, response) => {
  try {
    checkOrigin(request);
    const url = new URL(request.url, 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'URL が正しくありません');
    }
    if (pathname.startsWith('/api/')) sendJson(response, 200, await handleApi(request, url));
    else if (pathname.startsWith('/outputs/')) await sendFile(request, response, 'outputs', pathname.slice(9), OUTPUT_CSP);
    else await sendFile(request, response, 'app/public', pathname === '/' ? 'index.html' : pathname.slice(1), APP_CSP);
  } catch (error) {
    if (!(error instanceof HttpError)) console.error(error);
    if (response.headersSent) response.destroy();
    else sendJson(response, error.status ?? 500, { error: error instanceof HttpError ? error.message : 'サーバーで問題が起きました。起動した画面の記録を確認してください' });
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') console.error(`ポート ${PORT} は使用中です。別の番号で起動してください: PORT=${PORT + 1} node app/server.mjs`);
  else console.error('起動できませんでした:', error.message);
  process.exit(1);
});

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  automations.stopScheduler();
  server.close();
  server.closeAllConnections();
  await sessions.shutdown();
  await automations.flushAutomations();
  process.exit(0);
}
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, close);

await sessions.loadState();
await automations.loadAutomations();
server.listen(PORT, HOST, () => {
  automations.startScheduler();
  console.log(`Agent OS Lite: http://${WILDCARD.includes(HOST) ? '127.0.0.1' : HOST}:${PORT}`);
  if (!LOOPBACK.includes(HOST)) console.warn('注意: ログイン機能はありません。同じネットワークの人も操作できる状態です。');
});
