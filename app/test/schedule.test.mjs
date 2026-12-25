// 実行: node --test app/test/schedule.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { cronMatches, nextRun, parseNaturalSchedule } from '../lib/schedule.mjs';

const NOW = new Date(2026, 11, 25, 17, 30); // 2026-12-25（金）17:30

const VALID = [
  ['毎朝8時', '0 8 * * *', '明日 08:00'],
  ['毎日8時', '0 8 * * *', '明日 08:00'],
  ['毎日 8:30', '30 8 * * *', '明日 08:30'],
  ['毎日２２時半', '30 22 * * *', '今日 22:30'],
  ['毎日午後６時', '0 18 * * *', '今日 18:00'],
  ['午前7時15分', '15 7 * * *', '明日 07:15'],
  ['毎晩9時', '0 21 * * *', '今日 21:00'],
  ['毎日24時', '0 0 * * *', '明日 00:00'],
  ['毎日八時半', '30 8 * * *', '明日 08:30'],
  ['毎日正午', '0 12 * * *', '明日 12:00'],
  ['朝8時と夜8時', '0 8,20 * * *', '今日 20:00'],
  ['平日9時', '0 9 * * 1-5', '12/28（月） 09:00'],
  ['平日9時30分', '30 9 * * 1-5', '12/28（月） 09:30'],
  ['平日の朝9時30分に実行', '30 9 * * 1-5', '12/28（月） 09:30'],
  ['週末10時', '0 10 * * 0,6', '明日 10:00'],
  ['土日10時', '0 10 * * 0,6', '明日 10:00'],
  ['毎週月曜7時', '0 7 * * 1', '12/28（月） 07:00'],
  ['毎週月曜8時', '0 8 * * 1', '12/28（月） 08:00'],
  ['毎週金曜の18時', '0 18 * * 5', '今日 18:00'],
  ['毎週日曜 21:00', '0 21 * * 0', '12/27（日） 21:00'],
  ['毎週日曜日の夜9時', '0 21 * * 0', '12/27（日） 21:00'],
  ['毎週月・水・金の9時', '0 9 * * 1,3,5', '12/28（月） 09:00'],
  ['月曜から木曜9時', '0 9 * * 1,2,3,4', '12/28（月） 09:00'],
  ['毎月1日9時', '0 9 1 * *', '1/1（金） 09:00'],
  ['毎月15日の10時30分', '30 10 15 * *', '1/15（金） 10:30'],
  ['30分ごと', '*/30 * * * *', '今日 18:00'],
  ['15分おき', '*/15 * * * *', '今日 17:45'],
  ['１時間ごと', '0 * * * *', '今日 18:00'],
  ['2時間ごと', '0 */2 * * *', '今日 18:00'],
  ['毎時', '0 * * * *', '今日 18:00'],
  ['毎時15分', '15 * * * *', '今日 18:15'],
  ['平日 1時間ごと', '0 * * * 1-5', '今日 18:00'],
];

for (const [text, cron, nextLabel] of VALID) {
  test(`読める: ${text}`, () => {
    const result = parseNaturalSchedule(text, NOW);
    assert.deepEqual([result.ok, result.cron, result.nextLabel], [true, cron, nextLabel], result.message);
    assert.ok(cronMatches(result.cron, new Date(result.nextRunAt)));
  });
}

const INVALID = [
  '', '   ', 'いい感じの時に', '毎朝', '毎週8時', '毎月8時', '毎月末9時', '明日8時', '今日8時', '隔週月曜8時', '毎月第1月曜9時',
  '1日おき8時', '平日以外9時', '土日祝10時', '9時から18時', '毎日25時', '毎日8時70分', '毎月32日9時', '45分ごと', '5時間ごと', '0分ごと',
  '30分ごと 8時', '8時と9時半', '午後1時と3時', '毎週金曜の夜12時', '朝15時', '0 8 * * *', '8時; rm -rf', '毎月1日月曜8時',
];

for (const text of INVALID) {
  test(`断る: ${text || '（空）'}`, () => {
    const result = parseNaturalSchedule(text, NOW);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.message, /例：毎朝8時、平日9時30分、毎週月曜7時、30分ごと のように書いてください$/);
  });
}

test('cron の一致判定', () => {
  const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute);
  assert.ok(cronMatches('30 9 * * 1-5', at(25, 9, 30)));
  assert.ok(!cronMatches('30 9 * * 1-5', at(26, 9, 30))); // 土曜
  assert.ok(!cronMatches('30 9 * * 1-5', at(25, 9, 31)));
  assert.ok(cronMatches('0 0 * * 7', at(27, 0, 0))); // 7 も日曜
  assert.ok(cronMatches('0 9 1 * 5', at(25, 9, 0))); // 日と曜日は、どちらかに当たれば動く
  assert.throws(() => cronMatches('0 24 * * *', NOW));
  assert.throws(() => cronMatches('0 8 * *', NOW));
});

test('ちょうどの時刻の次は、次の回になる', () => {
  assert.equal(nextRun('0 8 * * *', new Date(2026, 11, 25, 8, 0)).nextLabel, '明日 08:00');
  assert.equal(nextRun('0 9 31 * *', new Date(2026, 0, 31, 10, 0)).nextLabel, '3/31（火） 09:00');
});
