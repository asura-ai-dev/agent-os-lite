// 画面全体のまとめ役。データを取り、選ばれているものに合わせて各パネルを描く。
import { $, api, formatDuration, formatTime, h, replace, setupTabs } from './dom.js';
import { drawGraph } from './graph.js';
import { renderMarkdown } from './markdown.js';
import { isNotifyOn, notifyFinished, setupNotifyButton } from './notify.js';

const POLL_MS = 1500;
const STATUS = { idle: '待機中', running: '稼働中', waiting: '確認待ち', done: '完了', error: 'エラー', stopped: '停止' };
const PROVIDER_NAME = { claude: 'Claude Code' };

const store = { projects: [], projectError: '', skills: null, sessions: [], providers: [], memory: null, docs: [], outputs: [], automations: [] };
const ui = {
  projectId: localStorage.getItem('projectId'),
  targetId: 'main',
  skillPath: null,
  memoryId: 'agent-docs/MEMORY.md',
  sideTab: 'chat',
  centerTab: 'skills',
  outputPath: null,
};
let clockOffset = 0;

// ---- よく使う検索 ----

const currentProject = () => store.projects.find((project) => project.id === ui.projectId) ?? null;
const providerName = (id) => PROVIDER_NAME[id] ?? id; // 以前の記録に残る、今はない AI は、元の名前のまま出す
const currentTarget = () => store.sessions.find((session) => session.id === ui.targetId) ?? null;

const SVG = 'http://www.w3.org/2000/svg';

// index.html にまとめた線画アイコンを呼び出す。意味は、まわりのボタンや印の title と aria-label で伝える。
function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  const use = document.createElementNS(SVG, 'use');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// 文字を置かないボタン。label は、マウスを重ねたときと読み上げで伝わる。
const iconButton = (name, label, onclick, { class: className = '', ...props } = {}) => h('button', {
  class: `icon-button ${className}`, type: 'button', title: label, 'aria-label': label, onclick, ...props,
}, icon(name));

const switchButton = (on, label, onclick, props = {}) => h('button', {
  class: 'switch', type: 'button', role: 'switch', title: on ? 'ON' : 'OFF', 'aria-checked': String(on), 'aria-label': label, onclick, ...props,
});

const tile = (name) => h('span', { class: 'tile' }, icon(name));
const empty = (name, ...text) => h('div', { class: 'empty' }, icon(name), h('p', {}, text));

// 状態を色だけで見せる丸。名前は title と aria-label に入れる。
const dot = (name, label = STATUS[name]) => h('span', { class: 'dot', role: 'img', title: label, 'aria-label': label, data: { status: name } });

// 今日なら時刻だけ、それより前は日付も添える。秒までの日時は title で見せる。
function timeLabel(at) {
  const date = new Date(at);
  const day = date.toDateString() === new Date().toDateString() ? {} : { month: 'numeric', day: 'numeric' };
  return h('time', { title: formatTime(at) }, date.toLocaleString('ja-JP', { ...day, hour: '2-digit', minute: '2-digit' }));
}

function status(name, text = STATUS[name]) {
  return h('span', { class: 'status', data: { status: name } }, text);
}

// 1秒ごとに進む時間。base は過去の実行分。
function elapsed(startedAt, base = 0) {
  const element = h('span', startedAt ? { data: { since: startedAt, base } } : {});
  element.textContent = formatDuration(base + (startedAt ? Date.now() + clockOffset - startedAt : 0));
  return element;
}

setInterval(() => {
  for (const element of document.querySelectorAll('[data-since]')) {
    element.textContent = formatDuration(Number(element.dataset.base) + Date.now() + clockOffset - Number(element.dataset.since));
  }
}, 1000);

function options(select, items, value) {
  select.replaceChildren(...items.map(([id, label]) => h('option', { value: id }, label)));
  if (items.some(([id]) => id === value)) select.value = value;
}

function showNote(element, message, isError = true) {
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle('error', isError);
}

// ---- 選択 ----

function selectProject(id) {
  if (ui.projectId !== id) {
    ui.skillPath = null;
    store.skills = null;
    showSkillNotice('');
  }
  ui.projectId = id;
  localStorage.setItem('projectId', id);
  renderTree();
  if (ui.centerTab === 'skills') load(loadSkills);
  if (ui.sideTab === 'github') renderGithub(id);
}

function selectSession(id) {
  const session = store.sessions.find((item) => item.id === id);
  if (!session) return;
  ui.targetId = id;
  if (store.projects.some((project) => project.id === session.projectId)) {
    selectProject(session.projectId);
  } else {
    renderTree();
  }
  selectSide('chat');
  showPane('right');
  loadChat();
}

function showPane(name) {
  document.body.dataset.pane = name;
  for (const button of document.querySelectorAll('.pane-switch button')) {
    button.setAttribute('aria-current', String(button.dataset.pane === name));
  }
}

// ---- 左: プロジェクトとセッション ----

function renderTree() {
  const row = ({ kind, id, label, session, selected, onclick, mark, extra }) => h('div', { class: `tree-row ${kind} ${selected ? 'selected' : ''}` },
    h('button', {
      class: 'tree-main', type: 'button', title: session ? `${label}（${STATUS[session.status]}）` : label,
      'aria-current': selected ? 'true' : null, data: { key: `${kind}:${id}` }, onclick,
    }, mark, h('span', { class: 'tree-name' }, label)),
    extra);

  const sessionRow = (session) => row({
    kind: 'session', id: session.id, label: session.title, session, mark: dot(session.status),
    selected: ui.targetId === session.id, onclick: () => selectSession(session.id),
    extra: iconButton('trash', '削除', (event) => { event.stopPropagation(); confirmDeleteSession(session); }, {
      class: 'tree-delete', data: { key: `tree-delete:${session.id}` }, 'aria-label': `${session.title}を削除`,
      disabled: session.status === 'running', title: session.status === 'running' ? '実行中は削除できません。先に停止してください' : '削除',
    }),
  });

  const main = store.sessions.find((session) => session.id === 'main');
  replace($('#tree'),
    main && row({
      kind: 'main', id: 'main', label: main.title, session: main, mark: h('span', { class: 'mark' }, icon('agent'), dot(main.status)),
      selected: ui.targetId === 'main', onclick: () => selectSession('main'),
    }),
    // このフォルダで動く定期実行の記録と、登録のないプロジェクトの記録は、メインの下に並べる
    store.sessions.filter((session) => session.id !== 'main' && !store.projects.some((project) => project.id === session.projectId)).map(sessionRow),
    store.projects.map((project) => [
      row({
        kind: 'project', id: project.id, label: project.name, mark: icon('folder'),
        selected: ui.projectId === project.id && currentTarget()?.projectId !== project.id,
        onclick: () => { selectProject(project.id); if (ui.centerTab !== 'skills') selectCenter('skills'); showPane('center'); },
        extra: iconButton('plus', '新しいセッション', () => openSessionDialog(project.id), { class: 'tree-add', 'aria-label': `${project.name}で新しいセッション` }),
      }),
      store.sessions.filter((session) => session.projectId === project.id).map(sessionRow),
    ]),
    store.projectError ? h('p', { class: 'form-note error', role: 'alert' }, store.projectError)
      : !store.projects.length && empty('folder', '+ からプロジェクトを追加'));
}

function confirmDeleteSession(session) {
  openConfirm({
    title: 'セッションを削除しますか？', action: '削除する',
    body: [
      facts([['セッション', session.title], ['プロジェクト', session.projectName || 'Agent OS Lite']]),
      h('p', { class: 'hint' }, '会話とログも消え、元に戻せません'),
    ],
    run: async () => {
      await api(`/api/sessions/${session.id}`, null, 'DELETE');
      if (ui.targetId === session.id) ui.targetId = 'main';
      await refresh().catch(showConnectionError); // 削除は済んでいるので、確認の画面にはエラーを出さない
    },
  });
}

// ---- 中央1: スキル ----

let skillsRequest = 0;

async function loadSkills() {
  const request = ++skillsRequest;
  const id = ui.projectId;
  renderSkills();
  let result;
  try {
    result = await api(`/api/skills${id ? `?project=${encodeURIComponent(id)}` : ''}`);
  } catch (error) {
    result = { skills: [], skipped: [], error: error.message };
  }
  if (request !== skillsRequest) return; // 先に押したプロジェクトの返事が遅れて届いた
  store.skills = result;
  renderSkills();
}

function renderSkills() {
  const data = store.skills;
  const list = $('#skills-list');
  $('#skills-title').textContent = currentProject()?.name ?? 'Agent OS Lite';
  $('#skills-source').textContent = data && !data.error ? `${data.skills.length}件` : '';
  renderSkillDetail();

  if (!data) return replace(list, h('p', { class: 'empty' }, '読み込み中'));
  if (data.error) return replace(list, empty('info', data.error));
  replace(list,
    data.skills.length
      ? h('div', { class: 'skill-grid' }, data.skills.map(skillCard))
      : empty('skill', h('code', {}, 'skills/<名前>/SKILL.md'), ' を置くと並びます'),
    data.skipped.map((item) => h('p', { class: 'hint' }, `表示していません: ${item.path}（${item.reason}）`)));
}

function skillCard(skill) {
  const action = (key, name, label, run, className) => iconButton(name, label, (event) => {
    event.stopPropagation(); // カードの「詳細を見る」を一緒に動かさない
    run(skill);
  }, { class: className, 'aria-label': `「${skill.name}」を${label}`, data: { key: `${key}:${skill.path}` } });
  return h('div', { class: 'skill-card' },
    h('button', {
      class: 'skill-open', type: 'button', 'aria-expanded': String(skill.path === ui.skillPath), 'aria-controls': 'skill-detail',
      data: { key: `skill:${skill.path}` }, onclick: () => openSkill(skill.path),
    },
    tile('skill'),
    h('span', { class: 'skill-name' }, skill.name),
    h('span', { class: 'skill-text' }, skill.description)),
    h('div', { class: 'skill-card-actions' }, action('edit-skill', 'pencil', '編集', editSkill), action('run-skill', 'play', '実行', runSkill, 'primary')));
}

let skillNoticeTimer = null;

// うまくいった知らせは自然に消し、エラーや案内は次の操作まで残す。
function showSkillNotice(message, isError = true) {
  clearTimeout(skillNoticeTimer);
  showNote($('#skills-notice'), message, isError);
  if (message && !isError) skillNoticeTimer = setTimeout(() => showSkillNotice(''), 4000);
}

let startingSkill = false;

// 新しいセッションを作り、入力欄で選んでいる設定のまま、すぐに始める。
async function runSkill(skill) {
  if (startingSkill) return;
  const { project } = store.skills;
  if (!project) return showSkillNotice('実行するには、左の + からプロジェクトを追加してください');
  startingSkill = true;
  showSkillNotice('');
  let session = null;
  try {
    session = await api('/api/sessions', { projectId: project.id, title: skill.name });
    await api(`/api/sessions/${session.id}/messages`, { text: `スキル「${skill.name}」（${skill.path}）の手順に従って実行してください。`, ...runSettings() });
    await refresh();
    selectSession(session.id);
  } catch (error) {
    showSkillNotice(`実行できませんでした。${error.message}`);
    if (session) await api(`/api/sessions/${session.id}`, null, 'DELETE').catch(() => {}); // 始められなかった空のセッションを残さない
    await refresh().catch(showConnectionError);
  } finally {
    startingSkill = false;
  }
}

let editing = null; // 編集中のスキル。開いたときの全文と版を持つ

async function editSkill(skill) {
  const { project } = store.skills;
  const projectId = project?.id ?? null;
  showSkillNotice('');
  let source;
  try {
    source = await api(`/api/skills/source?${new URLSearchParams({ ...(projectId && { project: projectId }), path: skill.path })}`);
  } catch (error) {
    return showSkillNotice(`編集を始められませんでした。${error.message}`);
  }
  const dialog = $('#skill-dialog');
  if (dialog.open || store.skills?.project?.id !== project?.id) return; // 待つ間に、別の操作へ移った
  const input = $('#skill-content');
  input.value = source.content;
  editing = { project: projectId, path: skill.path, version: source.version, original: input.value };
  $('#skill-dialog-title').textContent = `「${skill.name}」を編集`;
  $('#skill-dialog-path').textContent = skill.path;
  showNote(dialog.querySelector('[role="alert"]'), '');
  dialog.showModal();
  input.focus();
  input.setSelectionRange(0, 0);
  input.scrollTop = 0;
}

async function saveSkill() {
  const content = $('#skill-content').value;
  const { project, path, version } = editing;
  await api('/api/skills/save', { project, path, content, version });
  editing.original = content;
  await loadSkills();
  showSkillNotice('保存しました', false);
}

const canCloseSkill = () => $('#skill-content').value === editing.original || confirm('保存していない変更を捨てますか？');

function openSkill(path) {
  ui.skillPath = path;
  renderSkills();
  if (!path) return;
  $('#skill-detail .skill-body').scrollTop = 0;
  $('#skills-list [aria-expanded="true"]')?.scrollIntoView({ block: 'nearest' });
}

function renderSkillDetail() {
  const panel = $('#skill-detail');
  const skill = store.skills?.skills.find((item) => item.path === ui.skillPath);
  panel.hidden = !skill;
  if (!skill) return panel.replaceChildren();
  const top = panel.querySelector('.skill-body')?.scrollTop ?? 0;
  replace(panel,
    h('div', { class: 'skill-head' },
      h('div', {}, h('h3', {}, skill.name), h('code', { class: 'skill-path' }, skill.path)),
      h('div', { class: 'skill-actions' },
        h('button', { class: 'button primary', type: 'button', title: 'メインエージェントでこのスキルを使う', data: { key: 'use-skill' }, onclick: () => useSkill(skill) }, icon('chat'), '使う'),
        iconButton('close', '閉じる', closeSkill, { data: { key: 'close-skill' } }))),
    h('article', { class: 'skill-body markdown', tabIndex: 0, 'aria-label': `${skill.name}の全文` },
      skill.frontmatter && h('pre', { class: 'frontmatter' }, skill.frontmatter),
      renderMarkdown(skill.body)));
  panel.querySelector('.skill-body').scrollTop = top;
}

function closeSkill() {
  const key = `skill:${ui.skillPath}`;
  openSkill(null);
  $(`#skills-list [data-key="${CSS.escape(key)}"]`)?.focus();
}

let skillReference = '';

// メインは Agent OS Lite のフォルダで動くため、別プロジェクトのスキルは名前を添えて伝える。
function useSkill(skill) {
  const { project } = store.skills;
  const owner = project ? `「${project.name}」プロジェクトの ` : '';
  const input = $('#message');
  const rest = skillReference && input.value.startsWith(skillReference) ? input.value.slice(skillReference.length) : input.value;
  skillReference = `${owner}${skill.path} を読み、その手順で進めてください。\n依頼: `;
  input.value = skillReference + rest;
  fitMessage();
  selectSession('main');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// ---- 中央2: 記憶グラフ ----

async function loadMemory() {
  store.memory = await api('/api/memory');
  renderMemory();
}

function renderMemory(note = '') {
  if (!store.memory) return;
  const { files, graph } = store.memory;
  const docs = graph.docs.slice(1);
  const rows = Math.max(files.length, docs.length, 1);
  const y = (index, count) => 36 + ((rows - count) * 92) / 2 + index * 92;
  const roleOf = (path) => store.docs.find((doc) => doc.path === path)?.role ?? '';
  const base = (id) => ({ id, h: 64, selected: ui.memoryId === id });
  const className = (id, extra = '') => `${ui.memoryId === id ? 'selected' : ''} ${extra}`;
  const content = (iconName, title, detail, hint) => h('span', { class: 'node-body', title: hint },
    tile(iconName), h('span', { class: 'node-label' }, h('span', { class: 'node-title' }, title), h('span', { class: 'node-text' }, detail)), h('span', { class: 'sr' }, hint));
  const stateOf = (file) => (!file.exists ? '未作成' : file.active ? '参照中' : '未読');

  drawGraph($('#memory-canvas'), {
    name: 'memory',
    nodes: [
      { ...base('AGENTS.md'), x: 40, y: y(0, 1), w: 166, className: className('AGENTS.md'), content: content('file', 'AGENTS.md', roleOf('AGENTS.md'), '起動時に読む') },
      ...docs.map((path, index) => ({
        ...base(path), x: 278, y: y(index, docs.length), w: 172, className: className(path), content: content('file', path.split('/').at(-1), roleOf(path), '起動時に読む'),
      })),
      ...files.map((file, index) => ({
        ...base(file.path), x: 522, y: y(index, files.length), w: 190,
        className: className(file.path, !file.exists ? 'missing' : file.active ? 'active' : 'unread'),
        content: content(file.name.startsWith('private') ? 'key' : 'memory', file.name.replace(/\.jsonl$/, ''),
          file.exists ? `${file.records.length}件` : '-', `${file.name}（${stateOf(file)}）${file.topic ?? '目次に未登録'}`),
      })),
    ],
    edges: graph.edges.map((edge) => ({
      ...edge,
      tone: edge.kind === 'startup' ? '' : files.find((file) => file.path === edge.to)?.active ? 'accent' : 'dashed',
    })),
    onSelect: (id) => { ui.memoryId = id; renderMemory(); },
  });

  const file = files.find((item) => item.path === ui.memoryId);
  const inspector = $('#memory-inspector');
  if (!file) {
    const doc = store.docs.find((item) => item.path === ui.memoryId);
    replace(inspector,
      h('div', { class: 'inspector-head' }, h('h3', {}, ui.memoryId),
        doc && iconButton('eye', '中身を見る', () => openDoc(doc.id))),
      h('p', { class: 'hint' }, roleOf(ui.memoryId)));
    return;
  }

  const input = h('input', { 'aria-label': '覚えること', placeholder: '覚えることを1文で', maxLength: 1000, required: true, data: { key: 'memory-text' } });
  const message = h('p', { class: 'form-note', role: 'status' }, note);
  const form = h('form', {
    class: 'append',
    onsubmit: async (event) => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        const { record } = await api('/api/memory', { file: file.name, text: input.value });
        store.memory = await api('/api/memory');
        renderMemory(`${record.id} を追記しました。`);
        $('#memory-inspector input').focus();
      } catch (error) {
        showNote(message, error.message);
        button.disabled = false;
      }
    },
  }, input, iconButton('plus', '1行追記', null, { type: 'submit', class: 'primary' }));

  replace(inspector,
    h('div', { class: 'inspector-head' }, h('h3', {}, file.path),
      h('div', { class: 'ref' }, h('span', { class: 'hint' }, '参照中'),
        switchButton(file.active, `${file.name}を参照中にする`, async () => {
          try {
            await api('/api/memory/refs', { file: file.name, active: !file.active });
            await loadMemory();
          } catch (error) { showNote(message, error.message); }
        }, {
          title: file.active ? '次の依頼から、使用中（active）の行をエージェントに渡します' : '参照中にするまで、中身はエージェントに渡しません',
          data: { key: 'memory-ref' },
        }))),
    form, message,
    file.invalid.length > 0 && h('p', { class: 'form-note error' }, `読めない行があります: ${file.invalid.join('、')}行目`),
    file.records.length
      ? h('div', { class: 'records' }, [...file.records].reverse().map((record) => h('div', { class: `record ${record.status === 'active' ? '' : 'old'}` },
        h('code', {}, record.id ?? '-'), h('span', { class: 'hint' }, record.date ?? ''), h('span', {}, record.text), h('span', { class: 'hint' }, record.status ?? ''))))
      : h('p', { class: 'hint' }, 'まだ記憶はありません。'));
}

// ---- 中央3: エージェント ----

const table = (heads, rows) => h('table', {}, h('thead', {}, h('tr', {}, heads.map((head) => h('th', {}, head)))), h('tbody', {}, rows));

function renderSessionTable() {
  const order = { running: 0, waiting: 1, error: 2 };
  const sessions = [...store.sessions].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || b.updatedAt - a.updatedAt);
  replace($('#session-table'), table(['', 'セッション', 'プロジェクト', 'AI', '時間', ''], sessions.map((session) => h('tr', {},
    h('td', { class: 'state' }, dot(session.status)),
    h('td', {}, h('button', { class: 'link', type: 'button', data: { key: `row:${session.id}` }, onclick: () => selectSession(session.id) }, session.title)),
    h('td', {}, session.projectName || 'Agent OS Lite'),
    h('td', { title: session.settings || null }, providerName(session.provider) ?? '-'),
    h('td', { class: 'number' }, elapsed(session.runStartedAt, session.totalMs)),
    h('td', { class: 'actions' },
      session.status === 'running'
        ? iconButton('stop', '停止', () => act(`/api/sessions/${session.id}/stop`, {}), { class: 'danger', data: { key: `stop:${session.id}` }, 'aria-label': `${session.title}を停止` })
        : session.id !== 'main' && iconButton('trash', '削除', () => confirmDeleteSession(session), { data: { key: `delete:${session.id}` }, 'aria-label': `${session.title}を削除` }))))));
}

async function loadProviders() {
  const { providers, limitNote } = await api('/api/providers');
  store.providers = providers;

  const names = providers.map((provider) => [provider.id, `${provider.name}${provider.installed ? '' : '（未導入）'}`]);
  const [select, automationSelect] = [$('#provider'), $('#automation-provider')];
  options(select, names, select.value || localStorage.getItem('provider') || 'claude');
  options(automationSelect, names, automationSelect.value || 'claude');
  renderRunOptions();
  renderRunOptions('automation-');

  replace($('#provider-table'), h('ul', { class: 'providers' }, providers.map((provider) => h('li', {
    class: `provider ${provider.installed ? '' : 'off'}`, title: provider.location ?? provider.command,
  }, tile('terminal'), h('span', {}, provider.name), provider.installed ? status('done', '導入済み') : status('idle', '未導入')))));

  $('#limit-note').title = limitNote;
  $('#limit-note').setAttribute('aria-label', limitNote);
  const editing = $('#limit-table').contains(document.activeElement) ? document.activeElement : null;
  if (editing && editing.value !== editing.dataset.saved) return; // 入力の途中では描き直さない
  replace($('#limit-table'), table(['AI', '実行', '時間', '目安（回/週）', '割合'], providers.map(({ id, name, week, weeklyGuide }) => h('tr', {},
    h('td', {}, name),
    h('td', { class: 'number' }, `${week.runs}回`),
    h('td', { class: 'number' }, formatDuration(week.ms)),
    h('td', {}, h('input', {
      type: 'number', min: 1, max: 100000, value: weeklyGuide ?? '', placeholder: '未設定', 'aria-label': `${name}の週間の目安`,
      data: { key: `guide:${id}`, saved: weeklyGuide ?? '' },
      onchange: async (event) => {
        const { value } = event.target;
        try {
          await api('/api/providers/guide', { provider: id, runs: value === '' ? null : Number(value) });
          event.target.dataset.saved = value;
          await loadProviders();
        } catch (error) {
          event.target.setCustomValidity(error.message);
          event.target.reportValidity();
          event.target.setCustomValidity('');
        }
      },
    })),
    h('td', { class: 'number' }, weeklyGuide ? [h('progress', { max: weeklyGuide, value: week.runs, 'aria-label': `${name}の使った割合` }), ` ${Math.round((week.runs / weeklyGuide) * 100)}%`] : '-')))));
}

// ---- 中央4: オートメーション（定期実行） ----

const RESULT = { running: '実行中', done: '完了', error: 'エラー', stopped: '停止' };
let shownAutomations = '';

async function loadAutomations() {
  const list = $('#automation-list');
  let data;
  try {
    data = await api('/api/automations');
  } catch (error) {
    shownAutomations = '';
    return replace(list, empty('info', error.message));
  }
  store.automations = data.automations;
  const signature = JSON.stringify([data, store.projects]);
  if (signature === shownAutomations) return;
  shownAutomations = signature;

  const project = $('#automation-project');
  options(project, [['', 'Agent OS Lite'], ...store.projects.filter((item) => item.exists).map((item) => [item.id, item.name])], project.value);
  replace($('#schedule-examples'), data.examples.map((text) => h('button', {
    class: 'chip', type: 'button', data: { key: `example:${text}` },
    onclick: () => { $('#schedule').value = text; previewSchedule(); },
  }, text)));
  replace(list, data.automations.length
    ? h('ul', { class: 'automations' }, data.automations.map(automationCard))
    : empty('clock', 'まだありません'));
}

function automationCard(item) {
  const project = item.projectId ? store.projects.find((entry) => entry.id === item.projectId)?.name ?? '見つからないプロジェクト' : 'Agent OS Lite';
  const button = (key, name, label, onclick, props = {}) => iconButton(name, label, onclick, { data: { key: `${key}:${item.id}` }, 'aria-label': `「${item.title}」：${label}`, ...props });
  const run = (path, body) => automationAction(`/api/automations/${item.id}${path}`, body);
  const settings = [project, providerName(item.provider), item.permissionMode, item.model, item.effort].filter(Boolean);
  return h('li', { class: `automation ${item.enabled ? '' : 'off'}` },
    h('div', { class: 'automation-head' },
      tile('clock'),
      h('div', { class: 'automation-label' },
        h('strong', { class: 'automation-when' }, item.scheduleText),
        h('span', { class: 'hint', title: item.enabled ? '次の予定' : null }, item.nextLabel)),
      switchButton(item.enabled, `「${item.title}」の定期実行`, () => run('/toggle', { enabled: !item.enabled }), { data: { key: `toggle:${item.id}` } })),
    h('p', { class: 'automation-title' }, item.title),
    item.prompt !== item.title && h('p', { class: 'automation-text' }, item.prompt),
    item.lastSummary && h('p', { class: 'automation-text automation-summary', title: '前回の結果' }, item.lastSummary),
    h('div', { class: 'automation-foot' },
      item.lastStatus && h('span', { class: 'automation-result' }, dot(item.lastStatus, `前回：${RESULT[item.lastStatus]}`), h('span', { class: 'hint' }, timeLabel(item.lastRunAt))),
      h('span', { class: 'hint automation-settings', title: settings.join(' / ') }, settings.slice(0, 2).join(' / ')),
      h('div', { class: 'automation-actions' },
        store.sessions.some((session) => session.id === item.sessionId) && button('open', 'chat', '結果を開く', () => selectSession(item.sessionId)),
        button('remove', 'trash', '削除', () => openConfirm({
          title: '定期実行を削除しますか？', action: '削除する',
          body: facts([['いつ', item.scheduleText], ['内容', item.title]]),
          run: async () => {
            await api(`/api/automations/${item.id}`, null, 'DELETE');
            showNote($('#automation-note'), '削除しました', false);
            await loadAutomations();
          },
        })),
        button('run', 'play', '今すぐ試す', () => run('/run', {}), { class: 'primary', disabled: item.lastStatus === 'running' }))));
}

async function automationAction(path, body) {
  try {
    await api(path, body);
    showNote($('#automation-note'), '');
  } catch (error) {
    showNote($('#automation-note'), error.message);
  }
  await refresh().catch(showConnectionError);
}

let previewTimer = null;
let previewRequest = 0;

// 書いている途中で、次に動く時刻を見せる。
function previewSchedule() {
  clearTimeout(previewTimer);
  const request = ++previewRequest;
  const box = $('#schedule-preview');
  const scheduleText = $('#schedule').value;
  if (!scheduleText.trim()) return showPreview(box, '');
  previewTimer = setTimeout(async () => {
    const result = await api('/api/automations/preview', { scheduleText }).catch((error) => ({ ok: false, message: error.message }));
    if (request !== previewRequest) return;
    showPreview(box, result.ok ? `次の予定：${result.nextLabel}（${result.summary}）` : result.message, result.ok);
  }, 250);
}

function showPreview(box, message, ok = true) {
  box.textContent = message;
  box.classList.toggle('unclear', !ok);
}

async function addAutomation(event) {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  try {
    const item = await api('/api/automations', Object.fromEntries(new FormData(form)));
    for (const name of ['scheduleText', 'prompt', 'title']) form.elements[name].value = '';
    previewSchedule();
    showNote($('#automation-note'), `追加しました。次の予定：${item.nextLabel}`, false);
    await loadAutomations();
  } catch (error) {
    showNote($('#automation-note'), error.message);
  } finally {
    button.disabled = false;
  }
}

// ---- 右1: 会話 ----

let shownChat = '';

async function loadChat() {
  const id = ui.targetId;
  renderComposer();
  const session = await api(`/api/sessions/${id}`);
  if (id !== ui.targetId) return;
  const box = $('#messages');
  const switched = shownChat !== id;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  shownChat = id;

  const who = { user: '依頼', agent: 'エージェント', system: '記録', error: 'エラー' };
  const whoIcon = { agent: 'agent', system: 'info', error: 'info' };
  replace(box,
    session.messages.length
      ? session.messages.map((message) => h('div', { class: `message ${message.role}` },
        h('span', { class: 'meta' },
          whoIcon[message.role] && icon(whoIcon[message.role]),
          h('span', { class: 'sr' }, who[message.role]), providerName(message.provider), timeLabel(message.at)),
        message.role === 'agent' ? h('div', { class: 'markdown' }, renderMarkdown(message.text)) : h('p', {}, message.text)))
      : empty('chat', '何から始めますか？'),
    session.status === 'running' && h('div', { class: 'message' }, h('span', { class: 'status', title: '稼働中', data: { status: 'running' } }, elapsed(session.runStartedAt))));
  if (switched || atBottom) box.scrollTop = box.scrollHeight;
  renderReview(session);
}

function renderReview(session) {
  const box = $('#review');
  box.hidden = session.status !== 'waiting';
  if (box.hidden) return;
  replace(box,
    status('waiting'),
    h('div', { class: 'review-actions' },
      h('button', { class: 'button small primary', type: 'button', title: '完了にする', onclick: () => act(`/api/sessions/${session.id}/complete`, {}) }, icon('check'), '完了')));
}

function renderComposer() {
  const target = currentTarget();
  const isMain = ui.targetId === 'main';
  $('#chat-name').textContent = target?.title ?? '';
  $('#chat-name').title = [target?.projectName, target?.title].filter(Boolean).join(' / '); // 切れた名前も読めるように
  $('#chat-name').hidden = isMain;
  $('#back-to-main').hidden = isMain;
  const isRunning = target?.status === 'running';
  $('#send').hidden = isRunning;
  $('#stop').hidden = !isRunning;
  $('#reset-session').hidden = !target?.resumable;
  $('#reset-session').disabled = isRunning;
  $('#chat-bar').hidden = isMain && !target?.resumable; // 出すものがないときは、欄ごと消す
}

// モード・モデル・エフォートの選択肢は、サーバーの providers.mjs から届く。
const RUN_OPTIONS = { 'permission-mode': 'modes', model: 'models', effort: 'efforts' };

// prefix が付くのは定期実行の欄。人が見ていないときに動くので、会話欄の選択は引き継がず、いつも安全な初期値から始める。
function renderRunOptions(prefix = '') {
  const provider = store.providers.find((item) => item.id === $(`#${prefix}provider`).value);
  if (!provider) return;
  for (const [id, key] of Object.entries(RUN_OPTIONS)) {
    const select = $(`#${prefix}${id}`);
    if (select.dataset.provider === provider.id) continue; // 定期更新で、開いている選択肢を閉じない
    options(select, provider[key], prefix ? null : localStorage.getItem(`${id}:${provider.id}`));
    select.dataset.provider = provider.id;
  }
  if (!prefix) renderRunSummary();
}

// 入力欄の上に、今の設定を1行で見せる。「既定」のままのモデルとエフォートは省く。
function renderRunSummary() {
  const { permissionMode, effort } = runSettings();
  const label = (id) => $(id).selectedOptions[0]?.text;
  const summary = $('#run-summary');
  summary.textContent = [label('#provider'), permissionMode, $('#model').value && label('#model'), effort].filter(Boolean).join(' · ');
  summary.title = summary.textContent; // 切れたときも読めるように
}

const runSettings = () => ({
  provider: $('#provider').value, permissionMode: $('#permission-mode').value, model: $('#model').value, effort: $('#effort').value,
});

// 入力欄の高さを中身の行数に合わせる（上限は CSS）。会話は、見えている下端を保つ。
function fitMessage() {
  const input = $('#message');
  const box = $('#messages');
  const fromBottom = box.scrollHeight - box.clientHeight - box.scrollTop;
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
  box.scrollTop = box.scrollHeight - box.clientHeight - fromBottom;
}

async function send() {
  const input = $('#message');
  if (!input.value.trim() || $('#send').disabled || currentTarget()?.status === 'running') return;
  $('#send').disabled = true;
  showNote($('#composer-note'), '');
  try {
    await api(`/api/sessions/${ui.targetId}/messages`, { text: input.value, ...runSettings() });
    input.value = '';
    fitMessage();
    await refresh();
  } catch (error) {
    showNote($('#composer-note'), error.message);
  } finally {
    $('#send').disabled = false;
  }
}

// 停止・判定・削除など、結果をすぐ画面に映す操作。
async function act(path, body, method) {
  try {
    await api(path, body, method);
    showNote($('#composer-note'), '');
  } catch (error) {
    showNote($('#composer-note'), error.message);
    selectSide('chat');
  }
  await refresh();
}

// ---- 入力欄の＋: AIの設定カード ----

// マウスを乗せているあいだは仮に開き、押すか中を触ると開いたままにする。
function setupRunSettings() {
  const box = $('#run-settings');
  const toggle = $('#run-settings-toggle');
  let pinned = false;
  let closeTimer;

  const show = (open) => {
    clearTimeout(closeTimer);
    toggle.setAttribute('aria-expanded', String(open));
  };
  const pin = (value) => { pinned = value; show(value); };

  // タッチでも pointerenter は届く。続く click で閉じてしまわないよう、マウスだけに絞る。
  box.addEventListener('pointerenter', ({ pointerType }) => { if (pointerType === 'mouse') show(true); });
  box.addEventListener('pointerleave', ({ pointerType }) => {
    if (pointerType === 'mouse' && !pinned) closeTimer = setTimeout(show, 160, false);
  });
  toggle.addEventListener('click', () => pin(!pinned));
  // 選択肢の一覧はカードの外に広がるため、選んでいる途中でマウスが離れても閉じないようにする。
  for (const type of ['pointerdown', 'focusin']) $('#run-settings-card').addEventListener(type, () => pin(true));

  document.addEventListener('pointerdown', ({ target }) => { if (!box.contains(target)) pin(false); });
  box.addEventListener('focusout', ({ relatedTarget }) => { if (relatedTarget && !box.contains(relatedTarget)) pin(false); });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || toggle.getAttribute('aria-expanded') !== 'true') return;
    if ($('#run-settings-card').contains(document.activeElement)) toggle.focus();
    pin(false);
  });
}

// ---- 右2: 成果物 ----

const TYPE_NAME = { markdown: 'Markdown', html: 'HTML', image: '画像' };
const TYPE_ICON = { markdown: 'file', html: 'code', image: 'image' };

async function loadOutputs() {
  store.outputs = (await api('/api/outputs')).files;
  const box = $('#side-outputs');
  const file = store.outputs.find((item) => item.path === ui.outputPath);
  if (!file) {
    replace(box, store.outputs.length
      ? h('ul', { class: 'list' }, store.outputs.map((item) => h('li', {}, h('button', { class: 'file', type: 'button', data: { key: item.path }, onclick: () => { ui.outputPath = item.path; load(loadOutputs); } },
        h('span', { class: 'tile', title: TYPE_NAME[item.type] }, icon(TYPE_ICON[item.type])),
        h('span', { class: 'file-name', title: `${Math.max(1, Math.round(item.size / 1024))}KB` }, item.path),
        h('span', { class: 'hint' }, timeLabel(item.updatedAt))))))
      : empty('box', h('code', {}, 'outputs/'), ' に保存すると並びます'));
    return;
  }

  const url = `/outputs/${file.path.split('/').map(encodeURIComponent).join('/')}`;
  let preview;
  if (file.type === 'image') preview = h('img', { class: 'preview-image', src: url, alt: file.name });
  else if (file.type === 'html') preview = h('iframe', { class: 'preview-frame', sandbox: 'allow-scripts', src: url, title: file.name });
  else preview = h('article', { class: 'markdown' }, renderMarkdown(await (await fetch(url)).text()));
  replace(box,
    h('div', { class: 'preview-head' },
      iconButton('back', '一覧へ戻る', () => { ui.outputPath = null; load(loadOutputs); }),
      h('strong', {}, file.name),
      h('a', { class: 'icon-button', href: url, target: '_blank', rel: 'noreferrer', title: '別タブで開く', 'aria-label': '別タブで開く' }, icon('open'))),
    preview);
}

// ---- 右3: GitHub ----

let githubRequest = 0;

async function renderGithub(projectId = ui.projectId ?? '') {
  const request = ++githubRequest;
  const box = $('#side-github');
  const select = h('select', { 'aria-label': '見るプロジェクト', onchange: () => load(() => renderGithub(select.value)) });
  options(select, [['', 'Agent OS Lite（このフォルダ）'], ...store.projects.map((project) => [project.id, project.name])], projectId);
  const head = h('div', { class: 'side-title' }, select,
    iconButton('refresh', '更新', () => load(() => renderGithub(projectId))));
  replace(box, head, h('p', { class: 'hint' }, '読み込み中'));

  const [{ git, gh, displayPath, message }, workspace] = await Promise.all([
    api(`/api/github${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`),
    readWorkspace(projectId).catch((error) => ({ ready: false, message: error.message })),
  ]);
  if (request !== githubRequest) return;

  const block = (name, title, ...content) => h('div', { class: 'block' }, h('h3', {}, icon(name), title), content);
  const pre = (text) => (text ? h('pre', {}, text) : h('p', { class: 'hint' }, 'なし'));
  const list = (name, title, result, view) => block(name, title, !result.ok
    ? h('p', { class: 'hint' }, result.message)
    : result.items.length ? h('ul', { class: 'list' }, result.items.map((item) => h('li', {}, view(item)))) : h('p', { class: 'hint' }, 'なし'));
  const link = (item, label) => h('a', { href: /^https:\/\//.test(item.url) ? item.url : null, target: '_blank', rel: 'noreferrer' }, label);
  const ci = (run) => (run.status !== 'completed' ? status('running', '実行中')
    : run.conclusion === 'success' ? status('done', '成功')
      : ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion) ? status('error', '失敗') : status('idle', run.conclusion || '不明'));

  replace(box, head,
    h('p', { class: 'hint mono' }, displayPath),
    message && empty('github', message),
    git && githubActions(projectId, workspace),
    git && [
      block('branch', 'ブランチ', h('code', {}, git.branch)),
      block('file', `変更ファイル（${git.status.length}）`, pre(git.status.join('\n'))),
      block('diff', '差分（未ステージ）', pre(git.diffStat)),
      git.stagedStat && block('diff', '差分（ステージ済み）', pre(git.stagedStat)),
    ],
    gh && (gh.ok ? [
      list('pr', 'PR', gh.prs, (item) => [link(item, `#${item.number} ${item.title}`), item.isDraft && h('span', { class: 'hint' }, ' 下書き')]),
      list('info', 'Issue', gh.issues, (item) => link(item, `#${item.number} ${item.title}`)),
      list('check', 'CI', gh.runs, (item) => [ci(item), ' ', link(item, item.displayTitle || item.workflowName), h('div', { class: 'hint' }, `${item.workflowName} / ${item.headBranch}`)]),
    ] : block('github', 'GitHub', h('p', { class: 'hint' }, gh.message))));
}

const readWorkspace = (projectId) => api(`/api/github/workspace?project=${encodeURIComponent(projectId)}`);

const drafts = {}; // 書きかけの文と直前の結果。プロジェクトごとに、更新しても残す

const facts = (rows) => h('dl', { class: 'facts' }, rows.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));

const secretWarning = (secrets) => secrets.length > 0 && h('div', { class: 'warning' },
  h('strong', {}, '秘密の情報らしいファイルがあります'),
  h('p', {}, secrets.slice(0, 20).join('、')),
  h('p', { class: 'hint' }, '.gitignore に書いて除外するまで、コミットできません'));

// コミット・push・PR作成。どれも、最新の状態を見せる確認画面を通してから実行する。
function githubActions(projectId, workspace) {
  if (!workspace.ready) return workspace.message && h('p', { class: 'hint github-note' }, workspace.message);
  const draft = drafts[projectId] ??= { message: '', title: '', body: '', result: null };
  const note = h('p', { class: 'form-note', role: 'status', hidden: true });
  if (draft.result) {
    showNote(note, draft.result.text, false);
    if (/^https:\/\//.test(draft.result.url)) note.append(' ', h('a', { href: draft.result.url, target: '_blank', rel: 'noreferrer' }, draft.result.url));
  }
  const field = (tag, key, label, props = {}) => h(tag, {
    value: draft[key], placeholder: label, 'aria-label': label, data: { key: `github-${key}` }, ...props,
    oninput: (event) => { draft[key] = event.target.value; },
  });

  // prepare は、確認画面の中身を返す。できないときは理由を投げる。
  const action = (label, prepare, props = {}) => h('button', {
    class: 'button', type: 'button', data: { key: `github-${label}` }, ...props,
    onclick: async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      showNote(note, '');
      try {
        const latest = await readWorkspace(projectId);
        if (!latest.ready) throw new Error(latest.message || 'git の状態を読めません');
        const { title, body, submit, path, values, blocked, finish } = prepare(latest);
        openConfirm({
          title, body, action: submit, blocked,
          run: async () => {
            draft.result = finish(await api(path, { project: projectId, stamp: latest.stamp, confirm: true, ...values }));
            if ((ui.projectId ?? '') === projectId || $('#side-github select')?.value === projectId) load(() => renderGithub(projectId));
          },
        });
      } catch (error) {
        showNote(note, error.message);
      } finally {
        button.disabled = false;
      }
    },
  }, label);
  const name = store.projects.find((project) => project.id === projectId)?.name ?? projectId;

  return h('div', { class: 'github-actions' },
    note,
    h('div', { class: 'block' }, h('h3', {}, icon('commit'), 'コミット'),
      secretWarning(workspace.secrets),
      field('textarea', 'message', 'コミットメッセージ', { rows: 2 }),
      action('変更をコミット', (latest) => {
        const message = draft.message.trim();
        if (!message) throw new Error('コミットメッセージを入力してください');
        if (!latest.total) throw new Error('コミットする変更はありません');
        return {
          title: 'この変更をコミットしますか？', submit: 'コミットする', blocked: latest.secrets.length > 0,
          body: [
            secretWarning(latest.secrets),
            facts([['プロジェクト', name], ['ブランチ', latest.branch || '（なし）'], ['メッセージ', message]]),
            h('h3', {}, `変更ファイル（${latest.total}）`),
            h('pre', { class: 'changes', tabIndex: 0 }, [
              ...latest.changes.map((change) => `${change.code.padEnd(2)} ${change.path}`),
              latest.total > latest.changes.length && `ほか ${latest.total - latest.changes.length} 件`,
            ].filter(Boolean).join('\n')),
          ],
          path: '/api/github/commit', values: { message },
          finish: ({ commit }) => { draft.message = ''; return { text: `コミットしました（${commit}）` }; },
        };
      }, { disabled: !workspace.total })),
    h('div', { class: 'block' }, h('h3', {}, icon('push'), 'push'),
      h('p', { class: 'hint' }, workspace.remote ? `未push ${workspace.unpushed}件 / ${workspace.repo}` : '接続先（remote）が未設定です'),
      action('GitHubへpush', (latest) => ({
        title: 'GitHub へ push しますか？', submit: 'push する',
        body: facts([
          ['リポジトリ', latest.repo], ['ブランチ', `${latest.branch}${latest.published ? '' : '（新しく作成）'}`], ['未push', `${latest.unpushed}件のコミット`],
        ]),
        path: '/api/github/push', values: {},
        finish: ({ branch, pushed }) => ({ text: `${branch} へ push しました（${pushed}件）` }),
      }), { disabled: !workspace.remote || !workspace.hasCommits || (workspace.published && !workspace.unpushed) })),
    h('div', { class: 'block' }, h('h3', {}, icon('pr'), 'PR作成'),
      field('input', 'title', 'タイトル', { maxLength: 250 }),
      field('textarea', 'body', '本文', { rows: 3 }),
      action('PRを作成', (latest) => {
        const title = draft.title.trim();
        if (!title) throw new Error('PR のタイトルを入力してください');
        if (!latest.published || latest.unpushed) throw new Error('先に GitHub へ push してください');
        return {
          title: 'PR を作成しますか？', submit: 'PR を作成する',
          body: facts([['リポジトリ', latest.repo], ['ブランチ', latest.branch], ['タイトル', title], ['本文', draft.body.trim() || '（なし）']]),
          path: '/api/github/pr', values: { title, body: draft.body },
          finish: ({ url }) => { Object.assign(draft, { title: '', body: '' }); return { text: 'PR を作成しました', url }; },
        };
      }, { disabled: !workspace.remote })));
}

// ---- 右4: ログ ----

let shownLogs = '';

async function loadLogs() {
  const filter = $('#log-filter');
  options(filter, [['', 'すべてのセッション'], ...store.sessions.map((session) => [session.id, session.title])], filter.value);
  const selected = filter.value;
  const { logs } = await api(`/api/logs${selected ? `?session=${selected}` : ''}`);
  const signature = `${selected}:${logs.length}:${logs.at(-1)?.id}`;
  if (signature === shownLogs || selected !== filter.value) return;
  shownLogs = signature;
  const box = $('#logs');
  const kind = { command: '起動', stdout: 'stdout', stderr: 'stderr', exit: '終了' };
  const kindIcon = { command: 'play', stdout: 'terminal', stderr: 'info', exit: 'check' };
  replace(box, logs.length
    ? logs.map((entry) => h('div', { class: `log ${entry.kind}` },
      h('div', { class: 'meta', title: [kind[entry.kind], providerName(entry.provider)].filter(Boolean).join(' / ') },
        icon(kindIcon[entry.kind] ?? 'terminal'), h('span', { class: 'sr' }, kind[entry.kind]), h('span', { class: 'log-session' }, entry.session), timeLabel(entry.at)),
      h('pre', {}, entry.text)))
    : empty('terminal', 'まだありません'));
  box.scrollTop = box.scrollHeight;
}

// ---- 右5: 設定ファイル ----

async function loadDocs() {
  store.docs = (await api('/api/docs')).docs;
  options($('#doc-select'), store.docs.map((doc) => [doc.id, `${doc.title}（${doc.role}）`]), $('#doc-select').value);
  renderDoc();
}

function renderDoc() {
  const doc = store.docs.find((item) => item.id === $('#doc-select').value);
  $('#doc-body').scrollTop = 0;
  $('#doc-body').replaceChildren(...(doc?.exists ? renderMarkdown(doc.content) : [empty('file', 'ファイルがありません')]));
}

function openDoc(id) {
  $('#doc-select').value = id;
  selectSide('docs');
  showPane('right');
}

// ---- ダイアログ ----

function openProjectDialog() {
  const form = $('#project-form');
  form.reset();
  showNote(form.querySelector('[role="alert"]'), '');
  $('#project-dialog').showModal();
}

let sessionProjectId = null;

function openSessionDialog(projectId) {
  sessionProjectId = projectId;
  const form = $('#session-form');
  const project = store.projects.find((item) => item.id === projectId);
  form.reset();
  showNote(form.querySelector('[role="alert"]'), '');
  $('#session-dialog-title').textContent = `${project.name}でセッションを始める`;
  $('#session-dialog').showModal();
}

let confirmed = null;

// 取り消しにくい操作の前に、内容を見せて承認をもらう。blocked のときは、見せるだけで実行させない。
function openConfirm({ title, body, action, blocked = false, run }) {
  const dialog = $('#confirm-dialog');
  if (dialog.open) return;
  confirmed = run;
  $('#confirm-title').textContent = title;
  replace($('#confirm-body'), body);
  $('#confirm-submit').textContent = action;
  $('#confirm-submit').hidden = blocked;
  showNote(dialog.querySelector('[role="alert"]'), '');
  dialog.showModal();
}

function setupDialog(dialog, onSubmit, canClose = () => true) {
  const form = dialog.querySelector('form');
  const close = dialog.querySelector('[data-close]');
  close.addEventListener('click', () => { if (canClose()) dialog.close(); });
  dialog.addEventListener('cancel', (event) => { if (!canClose()) event.preventDefault(); }); // Esc で閉じるとき
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    button.disabled = close.disabled = true; // 始めた処理は「やめる」では取り消せない
    try {
      await onSubmit(Object.fromEntries(new FormData(form)));
      dialog.close();
    } catch (error) {
      showNote(form.querySelector('[role="alert"]'), error.message);
    } finally {
      button.disabled = close.disabled = false;
    }
  });
}

// ---- データの更新 ----

async function loadProjects() {
  const { projects, error } = await api('/api/projects');
  Object.assign(store, { projects, projectError: error });
  if (!currentProject()) ui.projectId = projects[0]?.id ?? null;
}

let shownSessions = '';
let polling = Promise.resolve();

// 同時に走らせず、順番に最新の状態を取る。
function refresh() {
  polling = polling.catch(() => {}).then(async () => {
    const { sessions, counts, now } = await api('/api/sessions');
    clockOffset = now - Date.now();
    $('#connection-error')?.remove();
    const signature = JSON.stringify(sessions);
    if (signature !== shownSessions) {
      const before = shownSessions ? store.sessions : null; // 開いた直後は、比べる相手がないので知らせない
      shownSessions = signature;
      store.sessions = sessions;
      if (before) notifyFinished(before, sessions, selectSession);
      if (!currentTarget()) ui.targetId = 'main';
      for (const [name, value] of Object.entries(counts)) {
        const count = $(`#count-${name}`);
        count.textContent = value;
        count.parentElement.title = `${STATUS[name]} ${value}`;
        count.parentElement.classList.toggle('zero', !value);
      }
      renderTree();
      renderSessionTable();
      await loadChat();
      if (ui.centerTab === 'agents') await loadProviders();
    }
    if (ui.sideTab === 'logs') await loadLogs();
    if (ui.centerTab === 'automations') await loadAutomations();
  });
  return polling;
}

function showConnectionError(error) {
  if ($('#connection-error')) return;
  $('#messages').append(h('p', { class: 'message error', id: 'connection-error' }, error.message));
}

// 失敗しても画面全体は止めず、会話欄に理由を出す。
const load = (task) => Promise.resolve().then(task).catch(showConnectionError);

const selectCenter = setupTabs($('#center-tabs'), (name) => {
  ui.centerTab = name;
  if (name === 'skills') load(loadSkills);
  if (name === 'memory') load(loadMemory);
  if (name === 'agents') load(loadProviders);
  if (name === 'automations') load(loadAutomations);
});

const selectSide = setupTabs($('#side-tabs'), (name) => {
  ui.sideTab = name;
  if (name === 'outputs') load(loadOutputs);
  if (name === 'github') load(() => renderGithub());
  if (name === 'logs') load(loadLogs);
  if (name === 'docs') renderDoc();
});

// ---- 起動 ----

$('#add-project').addEventListener('click', openProjectDialog);
$('#back-to-main').addEventListener('click', () => selectSession('main'));
$('#reset-session').addEventListener('click', () => act(`/api/sessions/${ui.targetId}/reset`, {}));
$('#log-filter').addEventListener('change', () => load(loadLogs));
$('#doc-select').addEventListener('change', renderDoc);
setupRunSettings();
$('#stop').addEventListener('click', () => act(`/api/sessions/${ui.targetId}/stop`, {}));
$('#composer').addEventListener('submit', (event) => { event.preventDefault(); send(); });
$('#message').addEventListener('input', fitMessage);
new ResizeObserver(fitMessage).observe($('#message')); // 幅が変わったときと、隠れていた会話欄が出たとき
$('#message').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) { event.preventDefault(); send(); }
});
$('#provider').addEventListener('change', (event) => { localStorage.setItem('provider', event.target.value); renderRunOptions(); });
$('#automation-provider').addEventListener('change', () => renderRunOptions('automation-'));
$('#schedule').addEventListener('input', previewSchedule);
$('#automation-form').addEventListener('submit', addAutomation);
for (const id of Object.keys(RUN_OPTIONS)) {
  $(`#${id}`).addEventListener('change', ({ target }) => {
    localStorage.setItem(`${id}:${target.dataset.provider}`, target.value);
    renderRunSummary();
  });
}
for (const button of document.querySelectorAll('.pane-switch button')) button.addEventListener('click', () => showPane(button.dataset.pane));

setupDialog($('#project-dialog'), async (values) => {
  const { id } = await api('/api/projects', values);
  await loadProjects();
  selectProject(id);
});
setupDialog($('#confirm-dialog'), () => confirmed());
setupDialog($('#skill-dialog'), saveSkill, canCloseSkill);
$('#skill-dialog').addEventListener('close', () => {
  $(`#skills-list [data-key="${CSS.escape(`edit-skill:${editing.path}`)}"]`)?.focus();
});
const notifyButton = $('#notify');
// notify.js は状態を文字で書く。書き換わるたびに、ベルのアイコンと短い名前へ置き換える。
new MutationObserver(() => {
  const on = isNotifyOn();
  notifyButton.setAttribute('aria-description', notifyButton.title);
  notifyButton.title = `完了通知 ${on ? 'ON' : 'OFF'}`;
  notifyButton.replaceChildren(icon(on ? 'bell' : 'bell-off'));
}).observe(notifyButton, { attributeFilter: ['aria-checked'] });
setupNotifyButton(notifyButton);
setupDialog($('#session-dialog'), async (values) => {
  const session = await api('/api/sessions', { ...values, projectId: sessionProjectId });
  await refresh();
  selectSession(session.id);
  $('#message').focus();
});

showPane('center');
await Promise.all([
  load(loadProjects),
  load(loadProviders),
  load(loadDocs),
]);
selectCenter('skills');
selectSide('chat');
await load(refresh);
// 通知が ON のあいだは、別のタブを見ているときも状態を確かめる。
setInterval(() => { if (!document.hidden || isNotifyOn()) load(refresh); }, POLL_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(refresh); });
