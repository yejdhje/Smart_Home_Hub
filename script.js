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
                    b.title = `${t.zone === 'outside' ? 'Outside' : 'Inside'} tile ${t.mat} (click to simulate a step)`;
                    b.addEventListener('click', () => pressDemo(t.mat));
                    tileEls[t.mat] = b;
                    map.appendChild(b);
                }
            });
        };
        place(entries.filter(t => t.zone === 'outside'));
        map.appendChild(el('div', 'door-line', 'DOOR'));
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
    const REASON_UNLOCK = { auto: '🔓 Someone is leaving: door unlocked automatically', manual: '🔓 Unlocked by hand' };
    const REASON_LOCK = { 'after-exit': '🔒 They left: door locked automatically', timeout: '🔒 Nobody went out: door locked again', manual: '🔒 Locked by hand' };
    function formatLog(code, d) {
        switch (code) {
            case 'intent': return `🚶 ${d.people} person walking to the door (${d.from - d.to} rows closer) → about to leave`;
            case 'unlock': return REASON_UNLOCK[d.reason] || '🔓 Unlocked';
            case 'lock': return REASON_LOCK[d.reason] || '🔒 Locked';
            case 'night-guard': return '🌙 Night Guard: door stays locked, family app alerted';
            case 'auto-unlock-off': return 'Someone is about to leave, but auto-unlock is off';
            case 'exit': return `🚪 ${d.people} person left, ${d.left} still home` + (d.night ? ' (night)' : '');
            case 'enter': return `🏠 ${d.people} person came home, ${d.total} home now`;
            case 'people-set': return d.reason === 'presence'
                ? `Steps inside → count corrected to ${d.to}`
                : `Count changed by hand from ${d.from} to ${d.to}`;
            case 'empty-wait': return `Nobody home, checking again in ${Math.round(d.ms / 1000)} seconds`;
            case 'reminder': return `📱 Family app reminded: ${d.count} devices still on`;
            case 'reminder-none': return 'Nobody home and nothing to turn off, no reminder';
            case 'reminder-cancel': return 'Someone came home, reminder cancelled';
            case 'reminder-snooze': return `“Later” pressed, reminding again in ${Math.round(d.ms / 1000)} seconds`;
            case 'devices-off': return `🔌 Turned off: ${d.ids.map(deviceName).join(', ')}`;
            case 'unknown-mat': return `Unknown tile number ${d.matNumber} (check the mat layout)`;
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
        ul.appendChild(el('li', 'empty', 'Waiting for steps…'));
    }

    // ---------------------------------------------------------------
    // 手機 App / phone UI
    // ---------------------------------------------------------------
    function renderPeople() { $('people-count').textContent = String(hub.people); $('people-unit').textContent = hub.people === 1 ? 'person' : 'people'; }
    function renderDoor() {
        $('door-icon').textContent = hub.doorLocked ? '🔒' : '🔓';
        $('door-text').textContent = hub.doorLocked ? 'Locked' : 'Unlocked';
        $('door-toggle').textContent = hub.doorLocked ? 'Unlock' : 'Lock';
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
            keep.appendChild(kc); keep.appendChild(document.createTextNode('Keep on'));
            li.appendChild(keep);
            const sw = el('label', 'switch');
            const input = el('input'); input.type = 'checkbox'; input.checked = d.on;
            input.setAttribute('aria-label', d.name + ' power');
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
            const x = el('button', 'notif-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close notification');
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
            li.appendChild(el('span', '', `Step on tile ${s.mat} (${s.zone === 'outside' ? 'outside' : 'inside row ' + s.depth})`));
            ul.appendChild(li); ul.scrollTop = ul.scrollHeight;
        }
    });
    hub.on('people', renderPeople);
    hub.on('door', renderDoor);
    hub.on('devices', renderDevices);
    hub.on('alert', (a) => {
        if (a.kind === 'night-approach') {
            pushNotif({ id: 'night-approach', kind: 'alert', dismissible: true,
                title: '🌙 Someone is walking to the door',
                body: 'Night Guard is on, so the door will not unlock by itself. Please check if someone is going out.' });
        } else if (a.kind === 'night-exit') {
            pushNotif({ kind: 'alert', dismissible: true,
                title: `🌙 ${a.people} person left home at night`,
                body: `People home now: ${hub.people}. Please check that your elder is safe.` });
        }
    });
    hub.on('reminder', (r) => {
        if (!r) { removeNotif('reminder'); return; }
        const names = r.ids.map(deviceName).join(', ');
        pushNotif({ id: 'reminder', kind: '',
            title: 'Everyone has left home',
            body: `Devices still on (${r.ids.length}): ${names}. Turn them off now?`,
            actions: [
                { label: `Turn all off (${r.ids.length})`, onClick: () => hub.confirmTurnOff() },
                { label: 'Later', ghost: true, onClick: () => hub.snoozeReminder() }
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
        try { layout = JSON.parse($('set-layout').value); } catch (e) { return settingsMsg('The mat layout is not valid JSON: ' + e.message, false); }
        const problem = validateLayout(layout);
        if (problem) return settingsMsg('Problem with the mat layout: ' + problem, false);
        const relock = Number($('set-relock').value), empty = Number($('set-empty').value);
        if (!(relock >= 1 && empty >= 1)) return settingsMsg('Seconds must be 1 or more', false);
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
        settingsMsg('Applied and saved', true);
    });
    $('reset-settings').addEventListener('click', () => {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
        const d = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
        Object.assign(hub.cfg, d);
        hub.track = [];
        hub.setPeople(d.initialPeople, 'manual');
        renderMatMap(); fillSettings();
        settingsMsg('Reset to default', true);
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
            setConn('demo', 'Demo mode (not connected to Firebase)');
            return;
        }
        try {
            if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
            const db = firebase.database();
            setConn('connecting', 'Connecting to Firebase…');
            db.ref('.info/connected').on('value', (snap) => {
                if (snap.val() === true) setConn('connected', 'Firebase connected · listening to the mat');
                else setConn('disconnected', 'Firebase disconnected');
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
                    setConn('error', 'Firebase read failed (check the database rules)');
                });
            }).catch((err) => {
                console.error('Firebase initial read failed:', err);
                setConn('error', 'Firebase read failed (check the database rules)');
            });
        } catch (err) {
            console.error('Firebase initialization failed:', err);
            setConn('error', 'Firebase setup failed');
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
