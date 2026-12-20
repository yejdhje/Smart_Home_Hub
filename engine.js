/*
 * Smart Home Hub — 判斷核心 / Decision engine
 *
 * 純邏輯、不碰 DOM、不碰 Firebase，所以可以直接用 node 跑測試。
 * Pure logic: no DOM, no Firebase, so it can be unit-tested with node.
 *
 * 輸入 / Input : 智慧地墊模擬器寫進 Firebase `mat_presses` 的每一筆踩踏紀錄
 *                { groupId, matNumber, pressedZones }
 * 輸出 / Output: 事件 (intent / unlock / lock / exit / enter / people / reminder / alert ...)
 *                由 UI 訂閱後顯示在手機 App 上。
 *
 * 地墊本身不需要任何修改：我們只「讀」它已經在寫的資料。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.HomeEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // ---------------------------------------------------------------
    // 預設地墊配置：2×2 戶外防水地墊 + 4×2 室內地墊 = 12 片
    // Default layout: 2x2 outdoor waterproof tiles + 4x2 indoor tiles = 12 tiles.
    //
    // 模擬器在同一個群組內，用「由上到下、由左到右」替地墊編號 (matNumber)。
    // The simulator numbers mats inside a group top-to-bottom, left-to-right.
    //
    //   row 0 :  [1] [2]        ← 戶外 (outside), outsideRow 0
    //   row 1 :  [3] [4]        ← 戶外 (outside), outsideRow 1
    //   ------ 門 / door ------
    //   row 2 :  [5] [6]        ← 室內離門最近，depth 1
    //   row 3 :  [7] [8]
    //   row 4 :  [9] [10]
    //   row 5 :  [11] [12]      ← 室內最深，depth 4
    // ---------------------------------------------------------------
    function buildDefaultLayout() {
        const tiles = {
            1: { zone: 'outside', depth: 0, col: 0, outsideRow: 0 },
            2: { zone: 'outside', depth: 0, col: 1, outsideRow: 0 },
            3: { zone: 'outside', depth: 0, col: 0, outsideRow: 1 },
            4: { zone: 'outside', depth: 0, col: 1, outsideRow: 1 }
        };
        let mat = 5;
        for (let depth = 1; depth <= 4; depth++) {
            for (let col = 0; col < 2; col++) {
                tiles[mat++] = { zone: 'inside', depth, col };
            }
        }
        return { groupId: 1, tiles };
    }

    const DEFAULT_CONFIG = {
        layout: buildDefaultLayout(),

        // --- 判斷「準備出門」 / "about to leave" detection ---
        windowMs: 8000,        // 只看最近這段時間內的踩踏 / only look at recent steps
        maxGapMs: 3500,        // 連續兩步最長間隔 / max gap between two steps of the same walk
        approachDrop: 2,       // 要朝門的方向前進至少幾格 / rows travelled toward the door
        maxStrideRows: 2,      // 一步最多跨幾排 / most rows one step can cross
        doorDepth: 2,          // 走到離門幾格以內才算「準備出門」 / within N rows of the door
        pairWindowMs: 1500,    // 保留設定相容性；實際不再用左右兩片判定人數 / retained for compatibility
        maxPeoplePerCrossing: 1, // 60×60 地墊一次通過只算 1 人 / one crossing is one person

        // --- 智慧鎖 / Smart lock ---
        autoUnlock: true,
        unlockTimeoutMs: 20000,    // 開鎖後沒人出去，自動重新上鎖 / re-lock if nobody walks out
        relockAfterExitMs: 8000,   // 出門後幾毫秒自動上鎖 / re-lock after someone has left

        // 夜間保護：失智長輩半夜自己走向大門時「不要」自動開鎖，改通知家人
        // Night guard: never auto-unlock at night — alert the family instead.
        nightGuard: { enabled: true, start: '22:00', end: '06:00' },

        // --- 出門後提醒關閉家電 / "turn off the furniture" reminder ---
        initialPeople: 2,
        emptyConfirmMs: 5000,  // 人數變 0 之後再等一下，確認沒人跟著出門 / wait before reminding
        snoozeMs: 60000        // 按「稍後」多久再提醒 / "Later" snooze duration
    };

    const DEFAULT_DEVICES = [
        { id: 'lamp',     name: 'Living room light',     icon: '💡', on: true,  keepOn: false },
        { id: 'tv',       name: 'Smart TV',       icon: '📺', on: true,  keepOn: false },
        { id: 'ac',       name: 'Air conditioner',       icon: '❄️', on: true,  keepOn: false },
        { id: 'purifier', name: 'Air purifier',     icon: '🌀', on: true,  keepOn: true  },
        { id: 'kettle',   name: 'Electric kettle',   icon: '🫖', on: false, keepOn: false },
        { id: 'strip',    name: 'Desk smart plug',   icon: '🔌', on: true,  keepOn: false }
    ];

    function parseHM(str) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || ''));
        if (!m) return null;
        return Number(m[1]) * 60 + Number(m[2]);
    }

    function isNightTime(date, nightGuard) {
        if (!nightGuard || !nightGuard.enabled) return false;
        const start = parseHM(nightGuard.start);
        const end = parseHM(nightGuard.end);
        if (start === null || end === null || start === end) return false;
        const now = date.getHours() * 60 + date.getMinutes();
        return start < end ? (now >= start && now < end) : (now >= start || now < end);
    }

    function clone(o) { return JSON.parse(JSON.stringify(o)); }

    function mergeConfig(base, extra) {
        const out = clone(base);
        if (!extra) return out;
        for (const key of Object.keys(extra)) {
            if (key === 'nightGuard' && extra.nightGuard) out.nightGuard = Object.assign({}, out.nightGuard, extra.nightGuard);
            else out[key] = (extra[key] && typeof extra[key] === 'object') ? clone(extra[key]) : extra[key];
        }
        return out;
    }

    // 檢查使用者貼進來的配置 / validate a layout pasted by the user
    function validateLayout(layout) {
        if (!layout || typeof layout !== 'object') return 'layout 必須是物件 / layout must be an object';
        if (!Number.isInteger(layout.groupId) || layout.groupId < 1) return 'groupId 必須是 ≥ 1 的整數 / groupId must be an integer ≥ 1';
        if (!layout.tiles || typeof layout.tiles !== 'object') return '缺少 tiles / tiles is missing';
        const keys = Object.keys(layout.tiles);
        if (keys.length === 0) return 'tiles 不能是空的 / tiles cannot be empty';
        let hasOutside = false, hasInside = false;
        for (const k of keys) {
            const t = layout.tiles[k];
            if (!Number.isInteger(Number(k)) || Number(k) < 1) return `地墊編號 "${k}" 不正確 / invalid mat number "${k}"`;
            if (!t || (t.zone !== 'outside' && t.zone !== 'inside')) return `地墊 ${k} 的 zone 必須是 "outside" 或 "inside"`;
            if (!Number.isInteger(t.depth) || t.depth < 0) return `地墊 ${k} 的 depth 必須是 ≥ 0 的整數`;
            if (!Number.isInteger(t.col) || t.col < 0) return `地墊 ${k} 的 col 必須是 ≥ 0 的整數`;
            if (t.zone === 'outside' && t.depth !== 0) return `地墊 ${k} 是戶外，depth 必須是 0`;
            if (t.zone === 'inside' && t.depth < 1) return `地墊 ${k} 是室內，depth 必須 ≥ 1`;
            if (t.zone === 'outside') hasOutside = true; else hasInside = true;
        }
        if (!hasOutside) return '至少需要 1 片戶外地墊 (zone: "outside") / need at least one outside tile';
        if (!hasInside) return '至少需要 1 片室內地墊 (zone: "inside") / need at least one inside tile';
        return null;
    }

    class HomeController {
        /**
         * @param {object} opts
         *   config   部分覆寫 DEFAULT_CONFIG / partial overrides
         *   devices  智慧家具清單 / furniture list
         *   now      () => ms 時鐘 (測試時可替換) / clock (replaceable in tests)
         *   timers   { setTimeout, clearTimeout } 計時器 (測試時可替換)
         *   forceNight  true → 不管現在幾點都當成夜間 (測試用) / treat as night (for demos)
         */
        constructor(opts = {}) {
            this.cfg = mergeConfig(DEFAULT_CONFIG, opts.config);
            this.now = opts.now || (() => Date.now());
            this.timers = opts.timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (id) => clearTimeout(id) };
            this.forceNight = !!opts.forceNight;
            this.handlers = {};
            this.t = {};                       // 計時器 id / timer ids

            this.devices = clone(opts.devices || DEFAULT_DEVICES);
            this.people = this.cfg.initialPeople;
            this.doorLocked = true;
            this.reminder = null;              // 目前顯示中的提醒 / the active reminder
            this.track = [];                   // 最近的踩踏 / recent steps
            this.intentAt = null;              // 這一趟判定過「準備出門」的時間 / when "about to leave" was last detected
        }

        // ---------- 事件匯流排 / tiny event emitter ----------
        on(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); return this; }
        emit(type, data) { (this.handlers[type] || []).forEach(fn => fn(data)); }
        log(code, data, level) { this.emit('log', { t: this.now(), code, data: data || {}, level: level || 'info' }); }

        // ---------- 計時器小工具 / timer helpers ----------
        setTimer(name, ms, fn) {
            this.clearTimer(name);
            this.t[name] = this.timers.setTimeout(() => { delete this.t[name]; fn(); }, ms);
        }
        clearTimer(name) {
            if (this.t[name] !== undefined) { this.timers.clearTimeout(this.t[name]); delete this.t[name]; }
        }

        isNight() {
            return this.forceNight || isNightTime(new Date(this.now()), this.cfg.nightGuard);
        }

        // =============================================================
        // 入口：每收到一筆地墊踩踏紀錄就呼叫一次
        // Entry point: call once for every mat press record
        // =============================================================
        handlePress(rec) {
            const layout = this.cfg.layout;
            if (!rec || Number(rec.groupId) !== layout.groupId) return { ignored: 'group' };
            const tile = layout.tiles[Number(rec.matNumber)];
            if (!tile) {
                this.log('unknown-mat', { matNumber: rec.matNumber }, 'warn');
                return { ignored: 'tile' };
            }
            const t = this.now();
            const step = { t, mat: Number(rec.matNumber), depth: tile.depth, col: tile.col, zone: tile.zone, zones: rec.pressedZones || [] };
            this.track = this.track.filter(s => t - s.t <= this.cfg.windowMs);
            this.track.push(step);
            this.emit('press', step);

            // 先判斷「走出去 / 走進來」，兩者都不是才判斷「準備出門」
            // Crossing first; "about to leave" only when no crossing happened.
            if (this.detectExit(step)) return { exit: true };
            if (this.detectEnter(step)) return { enter: true };
            const intent = this.detectIntent(step);
            // 自我校正：人數記錄是 0，但地墊在「室內」踩到了 → 屋裡一定有人
            // Self-correction: headcount says 0 but an indoor tile was just pressed → someone is home.
            if (step.zone === 'inside' && this.people === 0) this.setPeople(1, 'presence');
            return intent ? { intent: true } : {};
        }

        // 朝門的方向走：最後一步開始往回數，depth 不增加、間隔不太久
        // Walk toward the door: going backwards from the latest step, depth never decreases.
        leaveRun() {
            const tr = this.track;
            let i = tr.length - 1;
            const run = [tr[i]];
            while (i > 0) {
                const prev = tr[i - 1], cur = tr[i];
                if (prev.depth >= cur.depth && cur.t - prev.t <= this.cfg.maxGapMs) { run.unshift(prev); i--; } else break;
            }
            return run;
        }

        // 往屋內走：depth 不減少
        enterRun() {
            const tr = this.track;
            let i = tr.length - 1;
            const run = [tr[i]];
            while (i > 0) {
                const prev = tr[i - 1], cur = tr[i];
                if (prev.depth <= cur.depth && cur.t - prev.t <= this.cfg.maxGapMs) { run.unshift(prev); i--; } else break;
            }
            return run;
        }

        // 一次通過只算 1 人：60×60 的地墊會讓同一個人同時踩到左右兩片
        // One crossing = 1 person, because one person can step on left and right tiles together.
        estimatePeople(run) {
            return 1;
        }

        detectIntent(step) {
            if (step.zone !== 'inside') return false;
            const run = this.leaveRun();
            const drop = run[0].depth - step.depth;
            if (drop < this.cfg.approachDrop || step.depth > this.cfg.doorDepth) return false;
            if (this.intentAt !== null && step.t - this.intentAt < this.cfg.unlockTimeoutMs) {
                // 同一趟只判一次，但延長開鎖時間 / once per walk, but extend the unlock timer
                if (!this.doorLocked) this.armUnlockTimeout();
                return false;
            }
            this.intentAt = step.t;
            const n = this.estimatePeople(run);
            this.log('intent', { people: n, from: run[0].depth, to: step.depth });
            this.emit('intent', { people: n });

            if (this.isNight()) {
                // 夜間：不開鎖，通知家人 / night: don't unlock, tell the family
                this.log('night-guard', {}, 'warn');
                this.emit('alert', { kind: 'night-approach' });
                return true;
            }
            if (!this.cfg.autoUnlock) {
                this.log('auto-unlock-off', {}, 'warn');
                return true;
            }
            this.unlockDoor('auto');
            return true;
        }

        detectExit(step) {
            if (step.zone !== 'outside') return false;
            const run = this.leaveRun();
            const cameFromInside = run.some(s => s.zone === 'inside');
            const approachedDoor = run.some(s => s.zone === 'inside' && s.depth <= this.cfg.doorDepth);
            const fromDepth = Math.max(...run.filter(s => s.zone === 'inside').map(s => s.depth));
            const approachDrop = cameFromInside ? fromDepth - step.depth : 0;
            if (!cameFromInside || !approachedDoor || approachDrop < this.cfg.approachDrop) return false;
            const n = Math.min(this.estimatePeople(run), Math.max(this.people, 1));
            this.track = [];                       // 這一趟結束 / this walk is over
            this.intentAt = null;
            this.people = Math.max(0, this.people - n);
            const night = this.isNight();
            this.log('exit', { people: n, left: this.people, night });
            this.emit('exit', { people: n, left: this.people, night });
            this.emit('people', { people: this.people, reason: 'exit' });
            if (night) this.emit('alert', { kind: 'night-exit', people: n });

            this.clearTimer('unlockTimeout');
            if (!this.doorLocked) this.setTimer('relock', this.cfg.relockAfterExitMs, () => this.lockDoor('after-exit'));
            if (this.people === 0) this.scheduleEmptyCheck();
            return true;
        }

        // 戶外地墊離門還有幾排 (緊鄰門的那排 = 0) / outside rows between this tile and the door (0 = right by the door)
        rowsFromDoorOutside(step) {
            const tiles = this.cfg.layout.tiles;
            const row = (m) => tiles[m].outsideRow || 0;
            const rows = Object.keys(tiles).filter(k => tiles[k].zone === 'outside').map(row);
            return Math.max(...rows) - row(step.mat);
        }

        detectEnter(step) {
            const run = this.enterRun();
            if (run[0].zone !== 'outside' || step.zone !== 'inside') return false;
            // 一步最多跨 maxStrideRows 排；從戶外直接跳到更裡面，是另一個人，不算回家
            // Nobody crosses more than maxStrideRows rows in one step. A longer jump is a different person
            // already inside, not someone coming home.
            const firstIn = run.findIndex(s => s.zone === 'inside');
            if (this.rowsFromDoorOutside(run[firstIn - 1]) + run[firstIn].depth > this.cfg.maxStrideRows) return false;
            const n = this.estimatePeople(run);
            this.track = [];
            this.intentAt = null;
            this.people += n;
            this.log('enter', { people: n, total: this.people });
            this.emit('enter', { people: n, total: this.people });
            this.emit('people', { people: this.people, reason: 'enter' });
            this.cancelEmptyCheck(true);
            return true;
        }

        // =============================================================
        // 智慧鎖 / Smart lock
        // =============================================================
        unlockDoor(reason) {
            const was = this.doorLocked;
            this.doorLocked = false;
            this.clearTimer('relock');
            this.armUnlockTimeout();
            if (was) { this.log('unlock', { reason }); this.emit('door', { locked: false, reason }); }
        }
        lockDoor(reason) {
            const was = this.doorLocked;
            this.doorLocked = true;
            this.clearTimer('relock');
            this.clearTimer('unlockTimeout');
            this.intentAt = null;
            if (!was) { this.log('lock', { reason }); this.emit('door', { locked: true, reason }); }
        }
        armUnlockTimeout() {
            this.setTimer('unlockTimeout', this.cfg.unlockTimeoutMs, () => this.lockDoor('timeout'));
        }

        // =============================================================
        // 人數 / headcount
        // =============================================================
        setPeople(n, reason) {
            n = Math.max(0, Math.floor(Number(n) || 0));
            const prev = this.people;
            this.people = n;
            if (prev === n) return;
            this.log('people-set', { from: prev, to: n, reason: reason || 'manual' });
            this.emit('people', { people: n, reason: reason || 'manual' });
            if (n === 0) this.scheduleEmptyCheck();
            else this.cancelEmptyCheck(true);
        }

        // =============================================================
        // 屋內人數 = 0 → 提醒關閉智慧家具
        // headcount = 0  →  remind the family to turn the furniture off
        // =============================================================
        scheduleEmptyCheck() {
            this.log('empty-wait', { ms: this.cfg.emptyConfirmMs });
            this.setTimer('empty', this.cfg.emptyConfirmMs, () => this.fireReminder());
        }
        cancelEmptyCheck(dismissReminder) {
            this.clearTimer('empty');
            this.clearTimer('snooze');
            if (dismissReminder && this.reminder) {
                this.reminder = null;
                this.log('reminder-cancel', {});
                this.emit('reminder', null);
            }
        }
        devicesToTurnOff() {
            return this.devices.filter(d => d.on && !d.keepOn);
        }
        fireReminder() {
            if (this.people !== 0) return;
            const list = this.devicesToTurnOff();
            if (list.length === 0) { this.log('reminder-none', {}); return; }
            this.reminder = { ids: list.map(d => d.id), at: this.now() };
            this.log('reminder', { count: list.length });
            this.emit('reminder', this.reminder);
        }
        // 家人按下「全部關閉」 / the family taps "turn all off"
        confirmTurnOff() {
            if (!this.reminder) return [];
            const ids = this.reminder.ids.slice();
            this.reminder = null;
            this.clearTimer('snooze');
            const off = this.turnOffDevices(ids);
            this.emit('reminder', null);
            return off;
        }
        snoozeReminder() {
            if (!this.reminder) return;
            this.reminder = null;
            this.log('reminder-snooze', { ms: this.cfg.snoozeMs });
            this.emit('reminder', null);
            this.setTimer('snooze', this.cfg.snoozeMs, () => this.fireReminder());
        }

        // =============================================================
        // 智慧家具 / smart furniture
        // =============================================================
        turnOffDevices(ids) {
            const off = [];
            this.devices.forEach(d => { if (ids.includes(d.id) && d.on) { d.on = false; off.push(d.id); } });
            if (off.length) { this.log('devices-off', { ids: off }); this.emit('devices', this.devices); }
            return off;
        }
        setDevice(id, on) {
            const d = this.devices.find(x => x.id === id);
            if (!d || d.on === !!on) return;
            d.on = !!on;
            this.emit('devices', this.devices);
        }
        setKeepOn(id, keep) {
            const d = this.devices.find(x => x.id === id);
            if (!d) return;
            d.keepOn = !!keep;
            this.emit('devices', this.devices);
        }

        destroy() { Object.keys(this.t).forEach(k => this.clearTimer(k)); }
    }

    return { HomeController, DEFAULT_CONFIG, DEFAULT_DEVICES, buildDefaultLayout, validateLayout, isNightTime, mergeConfig };
});
