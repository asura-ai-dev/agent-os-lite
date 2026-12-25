// git と gh の表示と、人が画面で承認したあとのコミット・push・PR作成。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { HttpError, ROOT, maskHome } from './files.mjs';
import { findProject } from './projects.mjs';
import { findCommand } from './providers.mjs';

const ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat',
  GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat', NO_COLOR: '1',
};

function run(command, args, cwd, timeout = 12000) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, env: ENV, timeout, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      const message = maskHome(stderr).trim().split('\n')[0];
      const detail = error?.killed ? '時間内に終わりませんでした' : maskHome(stderr.trim() || stdout.trim()).slice(-1000);
      resolve({ ok: !error, stdout: maskHome(stdout), message: error ? message || '取得できませんでした' : '', detail });
    });
  });
}

const GIT_OPTIONS = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false'];
const git = (cwd, ...args) => run('git', [...GIT_OPTIONS, ...args], cwd);

async function ghList(cwd, args) {
  const result = await run('gh', args, cwd);
  if (!result.ok) return { ok: false, message: result.message, items: [] };
  try {
    return { ok: true, items: JSON.parse(result.stdout) };
  } catch {
    return { ok: false, message: 'gh の結果を読めませんでした', items: [] };
  }
}

export async function readGithub(projectId) {
  const project = projectId ? await findProject(projectId) : { name: 'Agent OS Lite（このフォルダ）', path: ROOT, exists: true };
  const base = { project: project.name, displayPath: maskHome(project.path), git: null, gh: null, message: '' };

  if (!project.exists) return { ...base, message: 'フォルダが見つかりません。場所が変わった可能性があります。' };
  if (!(await findCommand('git'))) return { ...base, message: 'git が見つかりません。git を入れると表示できます。' };
  const inside = await git(project.path, 'rev-parse', '--is-inside-work-tree');
  if (inside.stdout.trim() !== 'true') return { ...base, message: 'このフォルダは git で管理されていません。' };

  const [branch, status, diff, staged] = await Promise.all([
    git(project.path, 'branch', '--show-current'),
    git(project.path, 'status', '--short'),
    git(project.path, 'diff', '--no-ext-diff', '--stat'),
    git(project.path, 'diff', '--no-ext-diff', '--cached', '--stat'),
  ]);
  const failed = [branch, status, diff, staged].find((result) => !result.ok);
  if (failed) return { ...base, message: failed.message };
  base.git = {
    branch: branch.stdout.trim() || '（ブランチなし）',
    status: status.stdout.split('\n').filter(Boolean),
    diffStat: diff.stdout.trimEnd(),
    stagedStat: staged.stdout.trimEnd(),
  };

  if (!(await findCommand('gh'))) {
    base.gh = { ok: false, message: 'GitHub CLI（gh）が未導入です。入れて gh auth login をすると、PR・Issue・CI を表示できます。' };
    return base;
  }
  const [prs, issues, runs] = await Promise.all([
    ghList(project.path, ['pr', 'list', '--limit', '10', '--json', 'number,title,url,isDraft,headRefName']),
    ghList(project.path, ['issue', 'list', '--limit', '10', '--json', 'number,title,url']),
    ghList(project.path, ['run', 'list', '--limit', '10', '--json', 'displayTitle,workflowName,status,conclusion,url,headBranch']),
  ]);
  base.gh = { ok: true, prs, issues, runs };
  return base;
}

// ---- 書き込み前の確認 ----

const WRITE_TIMEOUT_MS = 180_000; // コミット時の検査や、大きな push を待てる長さ
const MAX_SHOWN = 300;

// 秘密が入りやすいファイル名。.env.example のような見本は通す。
const SECRET_NAMES = [
  /^\.env(\..+)?$/, /\.env$/, /^\.envrc$/, /\.(pem|key|p8|p12|pfx|jks|keystore|ppk)$/, /^id_(rsa|dsa|ecdsa|ed25519)$/,
  /^credentials.*\.json$/, /^client_secret.*\.json$/, /service[-_]?account.*\.json$/, /^secrets?\.(json|ya?ml|toml|txt)$/, /^\.(netrc|pypirc)$/,
];

export function isSecretFile(file) {
  const parts = file.toLowerCase().split('/');
  if (parts.slice(0, -1).some((part) => ['.ssh', '.aws', '.gnupg'].includes(part))) return true;
  const name = parts.at(-1);
  return !/\.(example|sample|template)$/.test(name) && SECRET_NAMES.some((pattern) => pattern.test(name));
}

function parseChanges(stdout) {
  const entries = stdout.split('\0').filter(Boolean);
  const changes = [];
  for (let index = 0; index < entries.length; index += 1) {
    const code = entries[index].slice(0, 2);
    changes.push({ code: code.trim(), path: entries[index].slice(3) });
    if (/[RC]/.test(code)) index += 1; // 名前の変更は、次の項目に元の名前が入る
  }
  return changes;
}

// 接続先を短く表す。URL に埋め込まれた認証情報は出さない。
function describeRemote(url) {
  const github = url.match(/github\.com[:/](.+?)(?:\.git)?\/?$/);
  return github ? github[1] : url.replace(/\/\/[^/@]*@/, '//');
}

async function inspect(project) {
  const cwd = project.path;
  const no = (message) => ({ ready: false, message });
  if (!project.exists) return no('フォルダが見つかりません。');
  if (!(await findCommand('git'))) return no('git が見つかりません。');
  const place = await git(cwd, 'rev-parse', '--is-inside-work-tree', '--show-cdup');
  const [inside, up] = place.stdout.split('\n');
  if (inside !== 'true') return no('このフォルダは git で管理されていません。');
  // 途中のフォルダからだと、画面に出ていない場所の変更までコミットしてしまう。
  if (up) return no('コミットと push は、リポジトリの一番上のフォルダを登録すると使えます。');

  const [branchResult, headResult, statusResult, remoteResult] = await Promise.all([
    git(cwd, 'branch', '--show-current'),
    git(cwd, 'rev-parse', '--verify', '-q', 'HEAD'),
    git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all'),
    git(cwd, 'remote'),
  ]);
  if (!statusResult.ok) return no('変更ファイルが多すぎるか、状態を読めないため、ここからは操作できません。');
  const [branch, head] = [branchResult.stdout.trim(), headResult.stdout.trim()];
  const all = parseChanges(statusResult.stdout);
  const workspace = {
    ready: true, message: '', branch, hasCommits: Boolean(head),
    total: all.length, changes: all.slice(0, MAX_SHOWN),
    secrets: all.filter(({ code, path }) => code !== 'D' && isSecretFile(path)).map(({ path }) => path),
    conflicts: all.filter(({ code }) => /U|AA|DD/.test(code)).length,
    remote: '', repo: '', published: false, unpushed: 0,
    // 確認画面で見たものと、承認した時点のものが同じかを比べる印。
    stamp: createHash('sha256').update([branch, head, statusResult.stdout].join('\n')).digest('hex').slice(0, 16),
  };

  const remotes = remoteResult.stdout.split('\n').filter(Boolean);
  if (!branch || !remotes.length) return workspace;
  const configured = (await git(cwd, 'for-each-ref', '--format=%(push:remotename)', `refs/heads/${branch}`)).stdout.trim();
  const remote = [configured, 'origin', remotes[0]].find((name) => remotes.includes(name));
  const tracking = `refs/remotes/${remote}/${branch}`;
  const [url, published] = await Promise.all([
    git(cwd, 'remote', 'get-url', '--push', remote),
    git(cwd, 'rev-parse', '--verify', '-q', tracking),
  ]);
  const count = head && await git(cwd, 'rev-list', '--count', ...(published.ok ? [`${tracking}..HEAD`] : ['HEAD', '--not', `--remotes=${remote}`]));
  return Object.assign(workspace, {
    remote, repo: describeRemote(url.stdout.trim()), published: published.ok, unpushed: Number(count?.stdout) || 0,
  });
}

export async function readWorkspace(projectId) {
  if (!projectId) return { ready: false, message: 'コミットや push は、登録したプロジェクトを選ぶと使えます。' };
  return inspect(await findProject(projectId));
}

// ---- 書き込み（人の承認が必須） ----

const writing = new Set();

async function write({ project: projectId, confirm, stamp }, task) {
  if (confirm !== true) throw new HttpError(400, '確認画面で承認してから実行してください');
  if (typeof projectId !== 'string' || !projectId) throw new HttpError(400, '登録済みのプロジェクトを選んでください');
  const project = await findProject(projectId);
  if (writing.has(project.path)) throw new HttpError(409, 'このプロジェクトでは、別の操作を実行中です');
  writing.add(project.path);
  try {
    const workspace = await inspect(project);
    if (!workspace.ready) throw new HttpError(409, workspace.message);
    if (stamp !== undefined && stamp !== workspace.stamp) throw new HttpError(409, '確認しているあいだに中身が変わりました。閉じて、もう一度確認してください');
    if (!workspace.branch) throw new HttpError(409, 'ブランチを選んでいない状態のため、実行できません');
    return await task(project.path, workspace);
  } finally {
    writing.delete(project.path);
  }
}

async function must(label, command, args, cwd) {
  const result = await run(command, args, cwd, WRITE_TIMEOUT_MS);
  if (result.ok) return result.stdout.trim();
  const hint = /non-fast-forward|fetch first/.test(result.detail) ? 'GitHub 側に新しい変更があります。先に取り込んでください。\n' : '';
  throw new HttpError(409, `${label}できませんでした。\n${hint}${result.detail}`);
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

export function commitChanges(input) {
  return write(input, async (cwd, { branch, total, secrets, conflicts }) => {
    const message = text(input.message);
    if (!message) throw new HttpError(400, 'コミットメッセージを入力してください');
    if (message.length > 5000) throw new HttpError(400, 'コミットメッセージが長すぎます');
    if (!total) throw new HttpError(409, 'コミットする変更はありません');
    if (conflicts) throw new HttpError(409, '変更がぶつかっているファイルがあります。先に解消してください');
    if (secrets.length) {
      throw new HttpError(409, `秘密の情報らしいファイルがあるため、止めました。.gitignore に書いて除外してください。\n${secrets.slice(0, 20).join('\n')}`);
    }
    await must('コミットの準備が', 'git', [...GIT_OPTIONS, 'add', '-A'], cwd);
    await must('コミット', 'git', [...GIT_OPTIONS, 'commit', '-m', message], cwd);
    return { branch, commit: (await git(cwd, 'rev-parse', '--short', 'HEAD')).stdout.trim() };
  });
}

export function pushBranch(input) {
  return write(input, async (cwd, { branch, hasCommits, remote, repo, published, unpushed }) => {
    if (!remote) throw new HttpError(409, 'GitHub の接続先（remote）が設定されていません');
    if (!hasCommits || (published && !unpushed)) throw new HttpError(409, 'push するコミットはありません');
    // 送り先を明示し、利用者の git の設定しだいで別のブランチまで送られないようにする。
    const ref = `refs/heads/${branch}`;
    const upstream = (await git(cwd, 'for-each-ref', '--format=%(upstream)', ref)).stdout.trim();
    await must('push ', 'git', [...GIT_OPTIONS, 'push', ...(upstream ? [] : ['--set-upstream']), '--', remote, `${ref}:${ref}`], cwd);
    return { branch, repo, pushed: unpushed };
  });
}

export function createPullRequest(input) {
  return write(input, async (cwd, { branch, published, unpushed }) => {
    const [title, body] = [text(input.title), text(input.body)];
    if (!title) throw new HttpError(400, 'PR のタイトルを入力してください');
    if (title.length > 250 || body.length > 60000) throw new HttpError(400, 'タイトルか本文が長すぎます');
    if (!published || unpushed) throw new HttpError(409, '先に GitHub へ push してください');
    if (!(await findCommand('gh'))) throw new HttpError(409, 'GitHub CLI（gh）が未導入です。入れて gh auth login をすると使えます');
    const output = await must('PR を作成', 'gh', ['pr', 'create', '--title', title, '--body', body], cwd);
    return { branch, url: output.match(/https:\/\/\S+/g)?.at(-1) ?? '' };
  });
}
