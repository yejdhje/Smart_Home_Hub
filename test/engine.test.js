// 執行 / run:  node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const { HomeController, validateLayout, isNightTime, buildDefaultLayout } = require('../engine.js');

// ---- 假時鐘：可以手動快轉，不用真的等 / fake clock: advance manually ----
function makeClock(startDate) {
    let now = startDate.getTime();
    let nextId = 1;
    const pending = new Map();
    return {
        now: () => now,
        timers: {
            setTimeout: (fn, ms) => { const id = nextId++; pending.set(id, { at: now + ms, fn }); return id; },
            clearTimeout: (id) => pending.delete(id)
        },
        advance(ms) {
            const target = now + ms;
            for (;;) {
                let best = null;
                for (const [id, t] of pending) if (t.at <= target && (!best || t.at < best.t.at)) best = { id, t };
                if (!best) break;
                pending.delete(best.id);
                now = best.t.at;
                best.t.fn();
            }
            now = target;
        },
        pendingCount: () => pending.size
    };
}
const DAY = () => new Date(2026, 10, 30, 14, 0, 0);     // 下午 2 點
const NIGHT = () => new Date(2026, 10, 30, 2, 0, 0);    // 凌晨 2 點

function setup(date = DAY(), config) {
    const clock = makeClock(date);
    const hub = new HomeController({ now: clock.now, timers: clock.timers, config });
    const seen = { log: [], alert: [], reminder: [], door: [], people: [] };
    hub.on('log', e => seen.log.push(e.code))
       .on('alert', e => seen.alert.push(e))
       .on('reminder', e => seen.reminder.push(e))
       .on('door', e => seen.door.push(e))
       .on('people', e => seen.people.push(e));
    const press = (mat, wait = 700) => { const r = hub.handlePress({ groupId: 1, matNumber: mat, pressedZones: ['top-left'] }); clock.advance(wait); return r; };
    return { clock, hub, seen, press };
}

test('預設配置：2×2 戶外 + 4×2 室內 = 12 片 / default layout has 12 tiles', () => {
    const tiles = buildDefaultLayout().tiles;
    assert.equal(Object.keys(tiles).length, 12);
    assert.equal(Object.values(tiles).filter(t => t.zone === 'outside').length, 4);
    assert.equal(Object.values(tiles).filter(t => t.zone === 'inside').length, 8);
    assert.equal(validateLayout(buildDefaultLayout()), null);
});

test('朝門走：到離門 2 格內就自動開鎖 / walking toward the door unlocks it', () => {
    const { hub, seen, press } = setup();
    press(11); press(9);
    assert.equal(hub.doorLocked, true, '才走 1 格，還不該開鎖');
    const r = press(7);
    assert.equal(r.intent, true);
    assert.equal(hub.doorLocked, false);
    assert.deepEqual(seen.door.map(d => d.reason), ['auto']);
});

test('原地穿鞋不開鎖 / standing at the door putting on shoes does NOT unlock', () => {
    const { hub, press } = setup();
    press(5); press(6); press(5); press(6); press(5);
    assert.equal(hub.doorLocked, true);
});

test('剛走進門（從戶外進來）不開鎖 / coming in does not unlock', () => {
    const { hub, press } = setup();
    press(1); press(5); press(7); press(9);
    assert.equal(hub.doorLocked, true);
});

test('1 個人出門：人數 2 → 1，不提醒、之後自動上鎖 / one person leaves', () => {
    const { hub, seen, press, clock } = setup();
    press(11); press(9); press(7); press(5);
    const r = press(1);
    assert.equal(r.exit, true);
    assert.equal(hub.people, 1);
    clock.advance(30000);
    assert.equal(seen.reminder.length, 0, '屋內還有人，不該提醒');
    assert.equal(hub.doorLocked, true, '出門後應自動上鎖');
    assert.ok(seen.door.some(d => d.reason === 'after-exit'));
});

test('2 人依序出門 → 人數 0 → 5 秒後提醒關閉家具 / two people leave sequentially', () => {
    const { hub, seen, clock } = setup();
    const press = mat => hub.handlePress({ groupId: 1, matNumber: mat, pressedZones: [] });

    press(11); clock.advance(600); press(9); clock.advance(600);
    press(7); clock.advance(600); press(5); clock.advance(600); press(1);
    assert.equal(hub.people, 1);

    press(12); clock.advance(600); press(10); clock.advance(600);
    press(8); clock.advance(600); press(6); clock.advance(600);
    const r = press(2);
    assert.equal(r.exit, true);
    assert.equal(hub.people, 0);

    clock.advance(5100);
    assert.equal(seen.reminder.length, 1);
    assert.deepEqual(seen.reminder[0].ids.sort(), ['ac', 'lamp', 'strip', 'tv']);
});

test('按「全部關閉」→ 只關提醒清單內的家具 / confirm turns the listed devices off', () => {
    const { hub, press, clock } = setup(DAY(), { initialPeople: 1 });
    press(11); press(9); press(7); press(5); press(1);
    clock.advance(5100);
    assert.ok(hub.reminder);
    const off = hub.confirmTurnOff();
    assert.deepEqual(off.sort(), ['ac', 'lamp', 'strip', 'tv']);
    assert.equal(hub.devices.find(d => d.id === 'purifier').on, true, 'keepOn 的家具不能被關');
    assert.equal(hub.reminder, null);
});

test('稍後提醒：60 秒後再提醒一次 / snooze re-reminds later', () => {
    const { hub, seen, press, clock } = setup(DAY(), { initialPeople: 1 });
    press(11); press(9); press(7); press(5); press(1);
    clock.advance(5100);
    hub.snoozeReminder();
    assert.equal(hub.reminder, null);
    clock.advance(59000);
    assert.equal(seen.reminder.filter(Boolean).length, 1);
    clock.advance(2000);
    assert.equal(seen.reminder.filter(Boolean).length, 2);
});

test('提醒等待期間有人回家 → 取消提醒 / someone comes home → reminder cancelled', () => {
    const { hub, seen, press, clock } = setup(DAY(), { initialPeople: 1 });
    press(11); press(9); press(7); press(5); press(1);
    clock.advance(5100);
    assert.ok(hub.reminder);
    press(1); press(5);                     // 從戶外走進來
    assert.equal(hub.people, 1);
    assert.equal(hub.reminder, null);
    assert.equal(seen.reminder[seen.reminder.length - 1], null);
});

test('出門後 5 秒內有人走回來：不該發出提醒 / return within the confirm window', () => {
    const { hub, seen, press, clock } = setup(DAY(), { initialPeople: 1 });
    press(11); press(9); press(7); press(5); press(1, 1500);
    assert.equal(hub.people, 0);
    press(1); press(5);                     // 忘東西，從戶外走回來
    assert.equal(hub.people, 1);
    clock.advance(20000);
    assert.equal(seen.reminder.filter(Boolean).length, 0);
});

test('自我校正：人數是 0 卻在室內踩到地墊 → 改成 1 並取消提醒 / presence self-correction', () => {
    const { hub, seen, press, clock } = setup(DAY(), { initialPeople: 1 });
    press(11); press(9); press(7); press(5); press(1, 1500);
    assert.equal(hub.people, 0);
    press(6);                               // 室內有人（例如漏算的第二個人）
    assert.equal(hub.people, 1);
    clock.advance(20000);
    assert.equal(seen.reminder.filter(Boolean).length, 0);
});

test('夜間：不自動開鎖，改通知家人 / night: no auto-unlock, family is alerted', () => {
    const { hub, seen, press } = setup(NIGHT());
    press(11); press(9); press(7);
    assert.equal(hub.doorLocked, true);
    assert.deepEqual(seen.alert.map(a => a.kind), ['night-approach']);
    press(5); press(1);
    assert.deepEqual(seen.alert.map(a => a.kind), ['night-approach', 'night-exit']);
    assert.equal(hub.people, 1, '夜間離家仍要扣人數');
});

test('關閉夜間保護 → 夜間也會開鎖 / night guard off', () => {
    const { hub, press } = setup(NIGHT(), { nightGuard: { enabled: false } });
    press(11); press(9); press(7);
    assert.equal(hub.doorLocked, false);
});

test('關閉自動開鎖 → 只記錄不開鎖 / auto unlock off', () => {
    const { hub, seen, press } = setup(DAY(), { autoUnlock: false });
    press(11); press(9); press(7);
    assert.equal(hub.doorLocked, true);
    assert.ok(seen.log.includes('auto-unlock-off'));
});

test('開鎖後沒人出門 → 20 秒後自動上鎖 / unlock timeout re-locks', () => {
    const { hub, press, clock } = setup();
    press(11); press(9); press(7, 0);
    assert.equal(hub.doorLocked, false);
    clock.advance(19000);
    assert.equal(hub.doorLocked, false);
    clock.advance(2000);
    assert.equal(hub.doorLocked, true);
});

test('走到一半折返後，再走一次還能再次判定 / intent can fire again after the lock timeout', () => {
    const { hub, seen, press, clock } = setup();
    press(11); press(9); press(7, 0);
    clock.advance(25000);
    assert.equal(hub.doorLocked, true);
    press(11); press(9); press(7, 0);
    assert.equal(hub.doorLocked, false);
    assert.equal(seen.door.filter(d => d.reason === 'auto').length, 2);
});

test('其他群組、未知地墊會被忽略 / other groups and unknown mats are ignored', () => {
    const { hub, seen } = setup();
    assert.deepEqual(hub.handlePress({ groupId: 2, matNumber: 1 }), { ignored: 'group' });
    assert.deepEqual(hub.handlePress({ groupId: 1, matNumber: 42 }), { ignored: 'tile' });
    assert.ok(seen.log.includes('unknown-mat'));
});

test('手動把人數改成 0 也會觸發提醒 / manual headcount 0 triggers the reminder', () => {
    const { hub, seen, clock } = setup();
    hub.setPeople(0);
    clock.advance(5100);
    assert.equal(seen.reminder.filter(Boolean).length, 1);
});

test('沒有開著的家具就不提醒 / nothing on → no reminder', () => {
    const { hub, seen, clock } = setup();
    hub.devices.forEach(d => { d.on = false; });
    hub.setPeople(0);
    clock.advance(6000);
    assert.equal(seen.reminder.length, 0);
    assert.ok(seen.log.includes('reminder-none'));
});

test('人數不會變成負數 / headcount never goes negative', () => {
    const { hub, press } = setup(DAY(), { initialPeople: 0 });
    press(7); press(5); press(1);
    assert.equal(hub.people, 0);
});

test('夜間時段判斷（跨午夜）/ night window wraps midnight', () => {
    const ng = { enabled: true, start: '22:00', end: '06:00' };
    assert.equal(isNightTime(new Date(2026, 10, 30, 23, 30), ng), true);
    assert.equal(isNightTime(new Date(2026, 10, 30, 5, 59), ng), true);
    assert.equal(isNightTime(new Date(2026, 10, 30, 6, 0), ng), false);
    assert.equal(isNightTime(new Date(2026, 10, 30, 12, 0), ng), false);
    assert.equal(isNightTime(new Date(2026, 10, 30, 23, 30), { ...ng, enabled: false }), false);
});

test('配置驗證 / layout validation', () => {
    assert.match(validateLayout(null), /物件/);
    assert.match(validateLayout({ groupId: 0, tiles: {} }), /groupId/);
    assert.match(validateLayout({ groupId: 1, tiles: {} }), /不能是空/);
    assert.match(validateLayout({ groupId: 1, tiles: { 1: { zone: 'inside', depth: 1, col: 0 } } }), /戶外/);
    assert.match(validateLayout({ groupId: 1, tiles: { 1: { zone: 'outside', depth: 0, col: 0 } } }), /室內/);
    assert.match(validateLayout({ groupId: 1, tiles: { 1: { zone: 'outside', depth: 2, col: 0 }, 2: { zone: 'inside', depth: 1, col: 0 } } }), /depth 必須是 0/);
});

test('戶外 2×2：先按戶外不扣人 / pressing outside first does not change headcount', () => {
    const { hub, press } = setup(DAY(), { initialPeople: 2 });
    const r = press(1);
    assert.equal(r.exit, undefined);
    assert.equal(hub.people, 2);
});

test('戶外 2×2：左右兩片同時踩仍只算 1 人出門 / left and right tiles count as one person', () => {
    const { hub, clock } = setup(DAY(), { initialPeople: 2 });
    hub.handlePress({ groupId: 1, matNumber: 11, pressedZones: [] }); clock.advance(200);
    hub.handlePress({ groupId: 1, matNumber: 12, pressedZones: [] }); clock.advance(600);
    hub.handlePress({ groupId: 1, matNumber: 7, pressedZones: [] }); clock.advance(600);
    hub.handlePress({ groupId: 1, matNumber: 5, pressedZones: [] }); clock.advance(200);
    hub.handlePress({ groupId: 1, matNumber: 6, pressedZones: [] }); clock.advance(600);
    const r = hub.handlePress({ groupId: 1, matNumber: 1, pressedZones: [] });
    assert.equal(r.exit, true);
    clock.advance(200);
    hub.handlePress({ groupId: 1, matNumber: 2, pressedZones: [] });
    assert.equal(hub.people, 1);
});

test('出門後馬上踩到屋內最深處，不算回家 / stepping on the far end right after someone left is not coming home', () => {
    const { hub, press } = setup(DAY(), { initialPeople: 2 });
    [12, 10, 8, 6, 4, 2].forEach(m => press(m));
    assert.equal(hub.people, 1);
    const r = press(12);
    assert.equal(r.enter, undefined);
    assert.equal(hub.people, 1);
    // 第二個人接著走出去仍然正確 / the second person walking out is still counted
    [10, 8, 6, 4].forEach(m => press(m));
    assert.equal(hub.people, 0);
});

test('進門一步最多跨 2 排 / one step into the house crosses at most 2 rows', () => {
    const cases = [[4, 6, true], [4, 8, true], [2, 6, true], [2, 8, false], [2, 10, false], [4, 10, false], [4, 12, false]];
    for (const [from, to, entered] of cases) {
        const { hub, press } = setup(DAY(), { initialPeople: 1 });
        press(from); press(to);
        assert.equal(hub.people, entered ? 2 : 1, `${from} -> ${to}`);
    }
});

test('一個接一個走出去，從哪一排開始都不會多算人 / people leaving one after another never add a person', () => {
    for (const start of [[12, 10, 8, 6], [10, 8, 6], [8, 6]]) {
        const { hub, press } = setup(DAY(), { initialPeople: 4 });
        for (let i = 1; i <= 3; i++) {
            [...start, 4, 2].forEach(m => press(m, 300));
            assert.equal(hub.people, 4 - i, `start ${start[0]}, person ${i}`);
        }
    }
});
