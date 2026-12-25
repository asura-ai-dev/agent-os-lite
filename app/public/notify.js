// セッションが終わったときの音と OS 通知。音は Web Audio で作るので、音声ファイルは要らない。

const KEY = 'notify';
const FINISHED = ['waiting', 'done', 'idle'];
// [高さ Hz, 始まる秒, 長さ 秒]
const SOUNDS = {
  on: { type: 'sine', volume: 0.07, notes: [[659.25, 0, 0.25]] },
  done: { type: 'sine', volume: 0.08, notes: [[523.25, 0, 0.35], [659.25, 0.16, 0.55]] },
  error: { type: 'triangle', volume: 0.1, notes: [[246.94, 0, 0.18], [196, 0.2, 0.28]] },
};

let audio = null;

export const isNotifyOn = () => localStorage.getItem(KEY) === 'on';

// ブラウザは、画面を一度操作するまで音を出させない。操作の中で呼ぶと使えるようになる。
async function unlock() {
  const Context = window.AudioContext ?? window.webkitAudioContext;
  if (!Context) return false;
  audio ??= new Context();
  // 許可されないと resume は終わらない。待ち続けると、次に操作したときに遅れて鳴ってしまう。
  if (audio.state !== 'running') await Promise.race([audio.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
  return audio.state === 'running';
}

async function play(name) {
  try {
    if (!(await unlock())) return;
    const { type, volume, notes } = SOUNDS[name];
    for (const [frequency, delay, length] of notes) {
      const start = audio.currentTime + 0.02 + delay;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = type;
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + length + 0.02);
    }
  } catch (error) {
    console.warn('通知音を鳴らせませんでした:', error.message);
  }
}

// OS 通知は localhost か HTTPS でしか使えない。使えないときは音だけで知らせる。
const canShow = () => window.isSecureContext && 'Notification' in window;

function show({ session, failed }, onOpen) {
  if (!canShow() || Notification.permission !== 'granted') return;
  try {
    const notification = new Notification(`Agent OS Lite：${failed ? 'エラー' : '完了'}`, {
      body: failed ? `「${session.title}」でエラーが起きました` : `「${session.title}」が完了しました`,
      tag: `${session.id}:${session.totalMs}`, // 同じ画面を複数開いていても、1回の実行につき1件にする
    });
    notification.onclick = () => {
      window.focus();
      onOpen(session.id);
      notification.close();
    };
  } catch { /* スマホの Chrome など、画面から直接は出せない環境 */ }
}

// 前回の一覧と見比べて、終わったセッションを返す。
// 更新の合間に終わった短い実行は「稼働中」を見逃すので、実行のたびに増える合計時間でも見分ける。
function findFinished(before, after) {
  const previous = new Map(before.map((session) => [session.id, session]));
  return after.flatMap((session) => {
    const last = previous.get(session.id);
    const ran = last?.status === 'running' || session.totalMs > (last?.totalMs ?? 0);
    const failed = session.status === 'error';
    return ran && (failed || FINISHED.includes(session.status)) ? [{ session, failed }] : [];
  });
}

export function notifyFinished(before, after, onOpen) {
  if (!isNotifyOn()) return;
  const finished = findFinished(before, after);
  if (!finished.length) return;
  play(finished.some((item) => item.failed) ? 'error' : 'done');
  for (const item of finished) show(item, onOpen);
}

export function setupNotifyButton(button) {
  const render = () => {
    const on = isNotifyOn();
    button.textContent = `通知 ${on ? 'ON' : 'OFF'}`;
    button.setAttribute('aria-checked', String(on));
    button.title = !on ? 'セッションが終わったら音で知らせる'
      : canShow() && Notification.permission === 'granted' ? '音と OS 通知で知らせます' : '音で知らせます（OS 通知は使えないか、許可されていません）';
  };
  button.addEventListener('click', async () => {
    localStorage.setItem(KEY, isNotifyOn() ? 'off' : 'on');
    render();
    if (!isNotifyOn()) return;
    play('on');
    if (!canShow() || Notification.permission !== 'default') return;
    try {
      await Notification.requestPermission();
    } catch { /* 許可を聞けない環境では、音だけで続ける */ }
    render();
  });
  // ON のまま開き直したときは、最初の操作で音を使えるようにしておく。
  for (const name of ['pointerdown', 'keydown']) {
    window.addEventListener(name, () => { if (isNotifyOn()) unlock().catch(() => {}); }, { once: true });
  }
  render();
}
