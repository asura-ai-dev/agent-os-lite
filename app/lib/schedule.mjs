// 日本語の予定（「平日9時30分」など）を cron の5項目（分 時 日 月 曜日）に変え、次に動く時刻を求める。
// 読めない言葉が1つでも残ったら断る。「隔週月曜」を「毎週月曜」と取り違えるような、黙った誤解を防ぐため。

const EXAMPLE = '例：毎朝8時、平日9時30分、毎週月曜7時、30分ごと のように書いてください';
const DAYS = '日月火水木金土';

class Unclear extends Error {}

const pad = (value) => String(value).padStart(2, '0');

function kanjiNumber(text) {
  const digit = (char) => '〇一二三四五六七八九'.indexOf(char);
  if (!text.includes('十')) return [...text].map(digit).join('');
  const [tens, ones] = text.split('十');
  return String((tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0));
}

function normalize(text) {
  return text.normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[〇一二三四五六七八九十]+(?=時|分|日)/g, kanjiNumber)
    .replace(/毎朝/g, '毎日朝')
    .replace(/毎[晩夜]/g, '毎日夜')
    .replace(/毎夕方?/g, '毎日夕方');
}

// 「夜9時」などを24時間の数にする。24 は「その日の終わりの0時」。読めない組み合わせは null。
function toHour(period, hour) {
  const between = (from, to) => hour >= from && hour <= to;
  if (hour > 24) return null;
  if (!period) return hour;
  if (period === '午前') return hour === 12 ? 0 : between(0, 11) ? hour : null;
  if (period === '午後') return between(0, 11) ? hour + 12 : hour;
  if (period.endsWith('朝')) return between(3, 11) ? hour : null;
  if (period.endsWith('昼')) return between(1, 5) ? hour + 12 : between(10, 17) ? hour : null;
  if (period.startsWith('夕')) return between(3, 7) ? hour + 12 : between(15, 19) ? hour : null;
  if (between(0, 4) || between(17, 24)) return hour; // ここから下は、夜・晩・深夜・夜中
  return between(5, 12) ? hour + 12 : null;
}

function takeTimes(take) {
  const times = [];
  let previous = '';
  const pattern = /(午前|午後|早朝|朝|お?昼|夕方?|深夜|夜中|夜|晩)?[の、]?(?:(?<!\d)(\d{1,2}):(\d{2})(?!\d)|(?<!\d)(\d{1,2})時(?!間)(?:(\d{1,2})分?|(半))?|(正午))/;
  for (let match = take(pattern); match; match = take(pattern)) {
    const [, period = '', clockHour, clockMinute, hourText, minuteText, half, noon] = match;
    const written = noon ? 12 : Number(clockHour ?? hourText);
    const minute = half ? 30 : Number(clockMinute ?? minuteText ?? 0);
    // 「午後1時と3時」の3時は、午前か午後か決められない。
    if (!period && !noon && written < 12 && /午後|昼|夕|夜|晩/.test(previous)) {
      throw new Unclear('時刻が2つあるときは、「13時と15時」のように書いてください。');
    }
    const hour = toHour(period, written);
    if (hour === null || minute > 59) throw new Unclear('時刻を読み取れませんでした。');
    const night = /夜|晩/.test(period);
    times.push({ hour: hour % 24, minute, nextDay: hour === 24 || (night && hour < 5) });
    previous = period || previous;
  }
  return times;
}

function takeWeekdays(take) {
  const days = new Set();
  if (take(/平日/)) for (const day of [1, 2, 3, 4, 5]) days.add(day);
  if (take(/毎?週末/)) for (const day of [0, 6]) days.add(day);

  const prefix = '(?:毎週の?|毎(?=.曜))?(?<!\\d)';
  const one = `[${DAYS}](?:曜日?)?`;
  const range = take(new RegExp(`${prefix}([${DAYS}])(?:曜日?)?(?:から|[~〜-])([${DAYS}])(?:曜日?)?(?:まで)?`));
  if (range) {
    const last = DAYS.indexOf(range[2]);
    for (let day = DAYS.indexOf(range[1]); ; day = (day + 1) % 7) {
      days.add(day);
      if (day === last) break;
    }
  }
  const list = take(new RegExp(`${prefix}((?:${one}[と・、,や]*)+)`));
  if (list) for (const char of list[1].replace(/曜日?/g, '')) if (DAYS.includes(char)) days.add(DAYS.indexOf(char));
  return [...days].sort((a, b) => a - b);
}

function describeWeekdays(days) {
  const key = days.join();
  if (days.length === 0 || days.length === 7) return { field: '*', label: '' };
  if (key === '1,2,3,4,5') return { field: '1-5', label: '平日' };
  if (key === '0,6') return { field: key, label: '週末' };
  return { field: key, label: `毎週${days.map((day) => `${DAYS[day]}曜`).join('・')}` };
}

function interpret(text) {
  let rest = normalize(text);
  // 読めた部分を取り除きながら進む。前後の文字がつながらないよう、空白に置き換える。
  const take = (pattern) => {
    const match = rest.match(pattern);
    if (match) rest = `${rest.slice(0, match.index)} ${rest.slice(match.index + match[0].length)}`;
    return match;
  };

  const monthly = take(/毎月の?((?:\d{1,2}日[と・、,や]*)+)/);
  const dates = monthly ? [...new Set(monthly[1].match(/\d+/g).map(Number))].sort((a, b) => a - b) : [];
  const interval = take(/(?<!\d)(\d+)(分|時間)(?:毎|ごと|おき|間隔|に[1一][回度])/) ?? (take(/毎分/) && ['', '1', '分']);
  const hourly = take(/毎時間?(?:(\d{1,2})分|(半))?/);
  take(/毎日/);
  const weekdays = takeWeekdays(take);
  const times = takeTimes(take);

  if (rest.replace(/頃|ごろ|ちょうど|実行|する|して|[\sのにはをと、。,・]/g, '')) throw new Unclear('');
  if (dates.some((date) => date < 1 || date > 31)) throw new Unclear('日にちは1日から31日で書いてください。');
  if (dates.length && weekdays.length) throw new Unclear('日にちと曜日は、どちらか一方だけにしてください。');
  const kinds = [interval, hourly, times.length].filter(Boolean).length;
  if (kinds === 0) throw new Unclear('何時に動かすかも書いてください。');
  if (kinds > 1) throw new Unclear('時刻と間隔は、どちらか一方だけにしてください。');

  const week = describeWeekdays(weekdays);
  const day = dates.length ? `毎月${dates.map((date) => `${date}日`).join('・')}` : week.label;
  const build = (minute, hour, label) => ({
    cron: `${minute} ${hour} ${dates.join() || '*'} * ${week.field}`,
    summary: `${label}${dates.at(-1) > 28 ? `（${dates.at(-1)}日がない月は動きません）` : ''}`,
  });

  if (interval) {
    const [, digits, unit] = interval;
    const step = Number(digits);
    const whole = unit === '分' ? 60 : 24;
    if (step < 1 || whole % step) {
      throw new Unclear(`${step}${unit}ごとは等間隔にできません。${unit === '分' ? '10分・15分・20分・30分' : '1時間・2時間・3時間・6時間'}ごとなどにしてください。`);
    }
    const field = step === 1 ? '*' : step === whole ? '0' : `*/${step}`;
    const label = `${day} ${step}${unit}ごと`.trim();
    return unit === '分' ? build(field, '*', label) : build('0', field, label);
  }
  if (hourly) {
    const minute = hourly[2] ? 30 : Number(hourly[1] ?? 0);
    if (minute > 59) throw new Unclear('分は0から59で書いてください。');
    return build(minute, '*', `${day} 毎時${minute}分`.trim());
  }
  if (day && times.some((time) => time.nextDay)) {
    throw new Unclear('夜中の時刻は、日付が変わったあとの曜日や日にちで「土曜0時」のように書いてください。');
  }
  if (new Set(times.map((time) => time.minute)).size > 1) throw new Unclear('「分」が違う時刻は、別々に追加してください。');
  const { minute } = times[0];
  const hours = [...new Set(times.map((time) => time.hour))].sort((a, b) => a - b);
  return build(minute, hours.join(), `${day || '毎日'} ${hours.map((hour) => `${pad(hour)}:${pad(minute)}`).join('・')}`);
}

// 読めたら { ok: true, cron, summary, nextRunAt, nextLabel }、読めなければ { ok: false, message }。
export function parseNaturalSchedule(text, now = new Date()) {
  try {
    if (typeof text !== 'string' || !text.trim() || text.length > 100) throw new Unclear('');
    const { cron, summary } = interpret(text);
    return { ok: true, cron, summary, ...nextRun(cron, now) };
  } catch (error) {
    if (!(error instanceof Unclear)) throw error;
    return { ok: false, message: error.message + EXAMPLE };
  }
}

// ---- cron ----

function parseField(field, min, max) {
  const values = new Set();
  for (const part of field.split(',')) {
    const match = part.match(/^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!match) throw new Error(`cron の書き方が正しくありません: ${field}`);
    const [, first, last, step] = match;
    const from = first === undefined ? min : Number(first);
    const to = last !== undefined ? Number(last) : first === undefined || step ? max : from;
    if (from < min || to > max || from > to || step === '0') throw new Error(`cron の範囲が正しくありません: ${field}`);
    for (let value = from; value <= to; value += Number(step ?? 1)) values.add(value);
  }
  return values;
}

function parseCron(cron) {
  const fields = String(cron).trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron は5項目で書きます');
  const [minutes, hours, dates, months] = [[0, 59], [0, 23], [1, 31], [1, 12]].map(([min, max], index) => parseField(fields[index], min, max));
  const weekdays = new Set([...parseField(fields[4], 0, 7)].map((day) => day % 7));
  const matchesDay = (date) => {
    if (!months.has(date.getMonth() + 1)) return false;
    const [byDate, byWeekday] = [dates.has(date.getDate()), weekdays.has(date.getDay())];
    // 標準の cron と同じく、日と曜日の両方を指定したときは、どちらかに当たれば動く。
    return fields[2].startsWith('*') || fields[4].startsWith('*') ? byDate && byWeekday : byDate || byWeekday;
  };
  return { minutes, hours, matchesDay };
}

export function cronMatches(cron, date) {
  const { minutes, hours, matchesDay } = parseCron(cron);
  return minutes.has(date.getMinutes()) && hours.has(date.getHours()) && matchesDay(date);
}

// now より後で、最初に当たる時刻。
export function nextRun(cron, now = new Date()) {
  const { minutes, hours, matchesDay } = parseCron(cron);
  for (let offset = 0; offset < 366 * 5; offset += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    if (!matchesDay(day)) continue;
    for (const hour of hours) {
      for (const minute of minutes) {
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
        if (at > now && at.getHours() === hour) return { nextRunAt: at.getTime(), nextLabel: label(at, offset) };
      }
    }
  }
  return { nextRunAt: null, nextLabel: '予定なし' };
}

function label(at, offset) {
  const day = ['今日', '明日'][offset] ?? `${at.getMonth() + 1}/${at.getDate()}（${DAYS[at.getDay()]}）`;
  return `${day} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
