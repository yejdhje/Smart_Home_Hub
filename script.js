/*
 * Smart Home Hub — 畫面與連線 / UI + Firebase wiring
 * 判斷邏輯都在 engine.js；這裡只負責：
 *   1. 從 Firebase `mat_presses` 讀取地墊踩踏（只讀，不修改地墊專案）
 *   2. 把引擎的事件畫成「地墊 / 紀錄 / 手機 App」
 */
(function () {
    'use strict';
    const { HomeController, DEFAULT_CONFIG, validateLayout } = window.HomeEngine;
    const STORAGE_KEY = 'smartHomeHub.settings.v1';
    const $ = (id) => document.getElementById(id);

    // ---------------------------------------------------------------
    // 設定存取 / settings persistence
    // ---------------------------------------------------------------
    function loadSaved() {
        try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') || {}; } catch (e) { return {}; }
    }
    function saveSettings(cfg) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                autoUnlock: cfg.autoUnlock, nightGuard: cfg.nightGuard,
                relockAfterExitMs: cfg.relockAfterExitMs, emptyConfirmMs: cfg.emptyConfirmMs,
                initialPeople: cfg.initialPeople, layout: cfg.layout
            }));
        } catch (e) { /* 無痕模式等情況：存不了就算了 / storage may be unavailable */ }
    }

    let saved = loadSaved();
    if (saved.layout && validateLayout(saved.layout)) saved = {};     // 存檔壞掉就回預設 / ignore a broken save
    const hub = new HomeController({ config: saved });

    // ---------------------------------------------------------------
    // 小工具 / helpers
    // ---------------------------------------------------------------
    const pad = (n) => String(n).padStart(2, '0');
    const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
    const deviceName = (id) => (hub.devices.find(d => d.id === id) || { name: id }).name;
    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    // ---------------------------------------------------------------
    // 地墊畫面 / mat map
    // ---------------------------------------------------------------
    const tileEls = {};
    function renderMatMap() {
        const map = $('matmap');
        map.textContent = '';
        Object.keys(tileEls).forEach(k => delete tileEls[k]);
        const tiles = hub.cfg.layout.tiles;
        const entries = Object.keys(tiles).map(k => Object.assign({ mat: Number(k) }, tiles[k]));
        const maxCol = Math.max(...entries.map(t => t.col));
        map.style.gridTemplateColumns = `repeat(${maxCol + 1}, 64px)`;

        const place = (list) => {
            list.sort((a, b) => a.depth - b.depth || a.col - b.col);
            // 依 depth 分列，戶外則依 outsideRow 分列，補空格讓欄位對齊
            // One row per depth/ outsideRow, pad missing columns for alignment.
            const rows = {};
            list.forEach(t => {
                const row = t.zone === 'outside' && t.outsideRow !== undefined ? t.outsideRow : t.depth;
                (rows[row] = rows[row] || {})[t.col] = t;
            });
            Object.keys(rows).map(Number).sort((a, b) => a - b).forEach(depth => {
                for (let c = 0; c <= maxCol; c++) {
                    const t = rows[depth][c];
                    if (!t) { map.appendChild(el('div')); continue; }
                    const b = el('button', 'mat-tile' + (t.zone === 'outside' ? ' is-outside' : ''), String(t.mat));
                    b.type = 'button';
                    b.title = `${t.zone === 'outside' ? '戶外' : '室內'}地墊 ${t.mat}（點擊＝模擬踩踏）`;
                    b.addEventListener('click', () => pressDemo(t.mat));
                    tileEls[t.mat] = b;
                    map.appendChild(b);
                }
            });
        };
        place(entries.filter(t => t.zone === 'outside'));
        map.appendChild(el('div', 'door-line', '門 DOOR'));
        place(entries.filter(t => t.zone === 'inside'));
    }
    function flashTile(mat) {
        const b = tileEls[mat];
        if (!b) return;
        b.classList.add('is-pressed');
        clearTimeout(b._t);
        b._t = setTimeout(() => b.classList.remove('is-pressed'), 1200);
    }

    // ---------------------------------------------------------------
    // 事件紀錄 / log
    // ---------------------------------------------------------------
    const REASON_UNLOCK = { auto: '🔓 偵測到準備出門，已自動開鎖', manual: '🔓 手動開鎖' };
    const REASON_LOCK = { 'after-exit': '🔒 已出門，自動上鎖', timeout: '🔒 逾時沒人出門，自動重新上鎖', manual: '🔒 手動上鎖' };
    function formatLog(code, d) {
        switch (code) {
            case 'intent': return `🚶 偵測到 ${d.people} 人走向大門（往門前進 ${d.from - d.to} 格）→ 準備出門`;
            case 'unlock': return REASON_UNLOCK[d.reason] || '🔓 已開鎖';
            case 'lock': return REASON_LOCK[d.reason] || '🔒 已上鎖';
            case 'night-guard': return '🌙 夜間保護：不自動開鎖，已通知家人手機';
            case 'auto-unlock-off': return '偵測到準備出門，但「自動開鎖」已關閉，只做記錄';
            case 'exit': return `🚪 ${d.people} 人出門，屋內剩 ${d.left} 人` + (d.night ? '（夜間）' : '');
            case 'enter': return `🏠 ${d.people} 人回家，屋內共 ${d.total} 人`;
            case 'people-set': return d.reason === 'presence'
                ? `屋內有人走動 → 人數自動校正為 ${d.to} 人`
                : `人數由 ${d.from} 人改為 ${d.to} 人（手動）`;
            case 'empty-wait': return `屋內人數為 0，${Math.round(d.ms / 1000)} 秒後確認並提醒`;
            case 'reminder': return `📱 已通知家人手機：${d.count} 個智慧家具還開著`;
            case 'reminder-none': return '屋內沒人，但沒有需要關閉的智慧家具，不發提醒';
            case 'reminder-cancel': return '有人回家，已取消提醒';
            case 'reminder-snooze': return `家人按了「稍後」，${Math.round(d.ms / 1000)} 秒後再提醒`;
            case 'devices-off': return `🔌 已關閉：${d.ids.map(deviceName).join('、')}`;
            case 'unknown-mat': return `收到未知的地墊編號 ${d.matNumber}（請檢查地墊配置）`;
            default: return code;
        }
    }
    function addLog(entry) {
        const ul = $('log');
        const empty = ul.querySelector('.empty');
        if (empty) empty.remove();
        const li = el('li', entry.level === 'warn' ? 'warn' : '');
        li.appendChild(el('time', '', clock(entry.t)));
        li.appendChild(el('span', '', formatLog(entry.code, entry.data)));
        ul.appendChild(li);
        ul.scrollTop = ul.scrollHeight;
    }
    function resetLogPlaceholder() {
        const ul = $('log');
        ul.textContent = '';
        ul.appendChild(el('li', 'empty', '等待地墊事件…'));
    }

    // ---------------------------------------------------------------
    // 手機 App / phone UI
    // ---------------------------------------------------------------
    function renderPeople() { $('people-count').textContent = String(hub.people); }
    function renderDoor() {
        $('door-icon').textContent = hub.doorLocked ? '🔒' : '🔓';
        $('door-text').textContent = hub.doorLocked ? '已上鎖' : '已解鎖';
        $('door-toggle').textContent = hub.doorLocked ? '解鎖' : '上鎖';
    }
    function renderDevices() {
        const ul = $('devices');
        ul.textContent = '';
        hub.devices.forEach(d => {
            const li = el('li');
            li.appendChild(el('span', '', d.icon));
            li.appendChild(el('span', 'dev-name', d.name));
            const keep = el('label', 'dev-keep');
            const kc = el('input'); kc.type = 'checkbox'; kc.checked = d.keepOn;
            kc.addEventListener('change', () => hub.setKeepOn(d.id, kc.checked));
            keep.appendChild(kc); keep.appendChild(document.createTextNode('常開'));
            li.appendChild(keep);
            const sw = el('label', 'switch');
            const input = el('input'); input.type = 'checkbox'; input.checked = d.on;
            input.setAttribute('aria-label', d.name + ' 電源');
            input.addEventListener('change', () => hub.setDevice(d.id, input.checked));
            sw.appendChild(input); sw.appendChild(el('span'));
            li.appendChild(sw);
            ul.appendChild(li);
        });
    }

    function addHistory(title) {
        const ul = $('notif-history');
        const empty = ul.querySelector('.empty');
        if (empty) empty.remove();
        const li = el('li');
        li.appendChild(el('time', '', clock(Date.now())));
        li.appendChild(el('span', '', title));
        ul.insertBefore(li, ul.firstChild);
        while (ul.children.length > 6) ul.removeChild(ul.lastChild);
    }
    function pushNotif({ id, kind, title, body, actions, dismissible }) {
        const box = $('notifs');
        const old = id && box.querySelector(`[data-id="${id}"]`);
        if (old) old.remove();
        const n = el('div', 'notif ' + (kind || ''));
        if (id) n.dataset.id = id;
        if (dismissible) {
            const x = el('button', 'notif-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', '關閉通知');
            x.addEventListener('click', () => n.remove());
            n.appendChild(x);
        }
        n.appendChild(el('div', 'notif-title', title));
        n.appendChild(el('div', 'notif-body', body));
        if (actions && actions.length) {
            const row = el('div', 'notif-actions');
            actions.forEach(a => {
                const b = el('button', 'btn btn-small' + (a.ghost ? ' btn-ghost' : ''), a.label);
                b.type = 'button';
                b.addEventListener('click', a.onClick);
                row.appendChild(b);
            });
            n.appendChild(row);
        }
        box.insertBefore(n, box.firstChild);
        addHistory(title);
    }
    function removeNotif(id) {
        const n = $('notifs').querySelector(`[data-id="${id}"]`);
        if (n) n.remove();
    }

    // ---------------------------------------------------------------
    // 引擎事件 → 畫面 / engine events → UI
    // ---------------------------------------------------------------
    hub.on('log', addLog);
    hub.on('press', (s) => {
        flashTile(s.mat);
        if ($('show-presses').checked) {
            const ul = $('log');
            const empty = ul.querySelector('.empty'); if (empty) empty.remove();
            const li = el('li', 'press');
            li.appendChild(el('time', '', clock(s.t)));
            li.appendChild(el('span', '', `踩踏 地墊 ${s.mat}（${s.zone === 'outside' ? '戶外' : '室內第 ' + s.depth + ' 排'}）`));
            ul.appendChild(li); ul.scrollTop = ul.scrollHeight;
        }
    });
    hub.on('people', renderPeople);
    hub.on('door', renderDoor);
    hub.on('devices', renderDevices);
    hub.on('alert', (a) => {
        if (a.kind === 'night-approach') {
            pushNotif({ id: 'night-approach', kind: 'alert', dismissible: true,
                title: '🌙 夜間有人走向大門',
                body: '夜間保護已啟用，大門不會自動開鎖。請確認是否有人要外出。' });
        } else if (a.kind === 'night-exit') {
            pushNotif({ kind: 'alert', dismissible: true,
                title: `🌙 夜間有 ${a.people} 人離開家裡`,
                body: `屋內目前 ${hub.people} 人。請確認長輩是否安全。` });
        }
    });
    hub.on('reminder', (r) => {
        if (!r) { removeNotif('reminder'); return; }
        const names = r.ids.map(deviceName).join('、');
        pushNotif({ id: 'reminder', kind: '',
            title: '全家都出門了',
            body: `還有 ${r.ids.length} 個智慧家具開著：${names}。要現在關閉電源嗎？`,
            actions: [
                { label: `全部關閉 (${r.ids.length})`, onClick: () => hub.confirmTurnOff() },
                { label: '稍後', ghost: true, onClick: () => hub.snoozeReminder() }
            ] });
    });

    // ---------------------------------------------------------------
    // 手機上的操作 / phone interactions
    // ---------------------------------------------------------------
    $('people-minus').addEventListener('click', () => hub.setPeople(hub.people - 1, 'manual'));
    $('people-plus').addEventListener('click', () => hub.setPeople(hub.people + 1, 'manual'));
    $('door-toggle').addEventListener('click', () => hub.doorLocked ? hub.unlockDoor('manual') : hub.lockDoor('manual'));
    $('clear-log').addEventListener('click', resetLogPlaceholder);
    $('force-night').addEventListener('change', (e) => { hub.forceNight = e.target.checked; });

    // ---------------------------------------------------------------
    // 示範情境 / demo scenarios（只在本機觸發，不會寫進 Firebase）
    // ---------------------------------------------------------------
    function pressDemo(mat) {
        hub.handlePress({ groupId: hub.cfg.layout.groupId, matNumber: mat, pressedZones: ['top-left'] });
    }
    // 依配置自動產生情境，所以改了地墊配置示範也跟著走
    // Scenarios are generated from the layout, so they follow your custom mat layout.
    function tilesAt(depth) {
        const t = hub.cfg.layout.tiles;
        return Object.keys(t).filter(k => t[k].depth === depth).sort((a, b) => t[a].col - t[b].col).map(Number);
    }
    function maxDepth() { return Math.max(...Object.values(hub.cfg.layout.tiles).map(t => t.depth)); }
    function buildScenario(name) {
        const D = maxDepth(), steps = [];
        const walkOut = (both) => {
            const walkOne = () => {
                for (let d = D; d >= 1; d--) {
                    const row = tilesAt(d);
                    if (!row.length) continue;
                    steps.push([row[0], 600]);
                }
                const out = tilesAt(0);
                if (out.length) steps.push([out[0], 0]);
            };
            walkOne();
            if (both) walkOne();
        };
        if (name === 'leave1') walkOut(false);
        if (name === 'leave2') walkOut(true);
        if (name === 'enter1') {
            const out = tilesAt(0); if (out.length) steps.push([out[0], 600]);
            for (let d = 1; d <= Math.min(3, D); d++) { const row = tilesAt(d); if (row.length) steps.push([row[0], 600]); }
        }
        if (name === 'shoes') {
            const row = tilesAt(1);
            if (row.length) for (let i = 0; i < 5; i++) steps.push([row[i % row.length], 600]);
        }
        return steps;
    }
    let demoTimers = [];
    function runDemo(name) {
        demoTimers.forEach(clearTimeout); demoTimers = [];
        let at = 0;
        buildScenario(name).forEach(([mat, wait]) => {
            demoTimers.push(setTimeout(() => pressDemo(mat), at));
            at += wait;
        });
    }
    document.querySelectorAll('[data-demo]').forEach(b => b.addEventListener('click', () => runDemo(b.dataset.demo)));

    // ---------------------------------------------------------------
    // 設定面板 / settings panel
    // ---------------------------------------------------------------
    function fillSettings() {
        const c = hub.cfg;
        $('set-auto-unlock').checked = c.autoUnlock;
        $('set-night').checked = c.nightGuard.enabled;
        $('set-night-start').value = c.nightGuard.start;
        $('set-night-end').value = c.nightGuard.end;
        $('set-relock').value = Math.round(c.relockAfterExitMs / 1000);
        $('set-empty').value = Math.round(c.emptyConfirmMs / 1000);
        $('set-people').value = hub.people;
        $('set-layout').value = JSON.stringify(c.layout, null, 2);
    }
    function settingsMsg(text, ok) {
        const m = $('settings-msg');
        m.textContent = text;
        m.className = 'msg ' + (ok ? 'ok' : 'err');
    }
    $('apply-settings').addEventListener('click', () => {
        let layout;
        try { layout = JSON.parse($('set-layout').value); } catch (e) { return settingsMsg('地墊配置不是正確的 JSON：' + e.message, false); }
        const problem = validateLayout(layout);
        if (problem) return settingsMsg('地墊配置有問題：' + problem, false);
        const relock = Number($('set-relock').value), empty = Number($('set-empty').value);
        if (!(relock >= 1 && empty >= 1)) return settingsMsg('秒數必須是 1 以上的數字', false);
        const c = hub.cfg;
        c.autoUnlock = $('set-auto-unlock').checked;
        c.nightGuard = { enabled: $('set-night').checked, start: $('set-night-start').value || '22:00', end: $('set-night-end').value || '06:00' };
        c.relockAfterExitMs = relock * 1000;
        c.emptyConfirmMs = empty * 1000;
        c.layout = layout;
        c.initialPeople = Math.max(0, Math.floor(Number($('set-people').value) || 0));
        hub.track = [];
        hub.setPeople(c.initialPeople, 'manual');
        renderMatMap();
        saveSettings(c);
        settingsMsg('已套用並儲存', true);
    });
    $('reset-settings').addEventListener('click', () => {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
        const d = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
        Object.assign(hub.cfg, d);
        hub.track = [];
        hub.setPeople(d.initialPeople, 'manual');
        renderMatMap(); fillSettings();
        settingsMsg('已恢復預設', true);
    });

    // ---------------------------------------------------------------
    // Firebase：只「讀」mat_presses / read-only listener
    // ---------------------------------------------------------------
    function setConn(state, text) {
        $('conn').className = 'conn is-' + state;
        $('conn-text').textContent = text;
    }
    function connectFirebase() {
        if (typeof firebase === 'undefined' || typeof firebaseConfig === 'undefined') {
            setConn('demo', '示範模式（未連線 Firebase）');
            return;
        }
        try {
            if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
            const db = firebase.database();
            setConn('connecting', 'Firebase 連線中…');
            db.ref('.info/connected').on('value', (snap) => {
                if (snap.val() === true) setConn('connected', 'Firebase 已連線 · 監聽地墊');
                else setConn('disconnected', 'Firebase 未連線');
            });
            const ref = db.ref('mat_presses');
            // 先記住「目前最新一筆」，只處理它之後才發生的踩踏，避免重新整理頁面時把舊紀錄當成新事件
            // Remember the newest existing record and only react to later ones, so a page refresh
            // doesn't replay old steps as if they were happening now.
            ref.orderByKey().limitToLast(1).once('value').then((snap) => {
                let lastKey = null;
                snap.forEach(child => { lastKey = child.key; });
                const query = lastKey ? ref.orderByKey().startAt(lastKey) : ref.orderByKey();
                query.on('child_added', (child) => {
                    if (child.key === lastKey) return;
                    const rec = child.val();
                    if (rec) hub.handlePress(rec);
                }, (err) => {
                    console.error('mat_presses listener failed:', err);
                    setConn('error', 'Firebase 讀取失敗（請檢查資料庫規則）');
                });
            }).catch((err) => {
                console.error('Firebase initial read failed:', err);
                setConn('error', 'Firebase 讀取失敗（請檢查資料庫規則）');
            });
        } catch (err) {
            console.error('Firebase initialization failed:', err);
            setConn('error', 'Firebase 初始化失敗');
        }
    }

    // ---------------------------------------------------------------
    // 啟動 / boot
    // ---------------------------------------------------------------
    function tickClock() { const d = new Date(); $('phone-clock').textContent = `${d.getHours()}:${pad(d.getMinutes())}`; }
    tickClock(); setInterval(tickClock, 20000);
    resetLogPlaceholder();
    renderMatMap(); renderPeople(); renderDoor(); renderDevices(); fillSettings();
    connectFirebase();

    // 讓自動化測試 / 除錯可以直接操作 / handle for tests and debugging
    window.__hub = hub;
})();
