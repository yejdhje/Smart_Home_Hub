/*
 * Matify Home: the live phone app.
 * All decisions come from engine.js. This file only draws them and listens to
 * Firebase `mat_presses` (read-only, same as script.js).
 */
(function () {
    'use strict';
    const { HomeController, validateLayout } = window.HomeEngine;
    const $ = (id) => document.getElementById(id);
    const SETTINGS_KEY = 'smartHomeHub.settings.v1';   // shared with index.html
    const STATE_KEY = 'matifyPhone.state.v1';

    const read = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
    let settings = read(SETTINGS_KEY);
    if (settings.layout && validateLayout(settings.layout)) settings = {};
    const hub = new HomeController({ config: settings });

    // ---------- remember people, devices and activity after a reload ----------
    let log = [];
    const saved = read(STATE_KEY);
    if (Number.isInteger(saved.people) && saved.people >= 0) hub.people = saved.people;
    if (Array.isArray(saved.devices)) {
        if (saved.ownList) {
            // The list was saved in full, with added devices in it and removed ones gone.
            hub.devices = saved.devices.filter(s => s && s.id && s.name)
                .map(s => ({ id: String(s.id), type: String(s.type || s.id), name: String(s.name), on: !!s.on, keepOn: !!s.keepOn }));
        } else {
            saved.devices.forEach(s => {
                const d = hub.devices.find(x => x.id === s.id);
                if (d) { d.on = !!s.on; d.keepOn = !!s.keepOn; }
            });
        }
    }
    if (Array.isArray(saved.log)) log = saved.log.slice(0, 20);
    function save() {
        try {
            localStorage.setItem(STATE_KEY, JSON.stringify({
                people: hub.people, log, ownList: true,
                devices: hub.devices.map(d => ({ id: d.id, type: d.type || d.id, name: d.name, on: d.on, keepOn: d.keepOn }))
            }));
        } catch (e) { /* private mode: nothing is remembered */ }
    }

    const pad = (n) => String(n).padStart(2, '0');
    const hm = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    const persons = (n) => n === 1 ? '1 person' : n + ' people';

    // ---------- devices ----------
    // Every icon is drawn 18 x 14 or 14 x 18, centred in a 24 x 24 box, so they look the same size.
    const ICONS = {
        lamp: '<path d="M8.5 3h7L19 12H5zM12 12v9M8 21h8"/>',
        tv: '<rect x="3" y="5" width="18" height="11" rx="1.5"/><path d="M8 19h8"/>',
        ac: '<rect x="3" y="5" width="18" height="7" rx="1.5"/><path d="M7 15v2.5M12 15v4M17 15v2.5"/>',
        purifier: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="9.5" r="3.5"/><path d="M9 17h6"/>',
        kettle: '<path d="M5 7.5h10L17 19H3zM7.5 7.5a2.5 2.5 0 0 1 5 0M15.6 10.5H21V16h-4.5"/>',
        strip: '<path d="M8.5 3v5M15.5 3v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v3"/>',
        fan: '<circle cx="12" cy="10" r="7"/><circle cx="12" cy="10" r="1.5"/><path d="M12 17v4M8 21h8"/>',
        heater: '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M7.5 8.5v5M12 8.5v5M16.5 8.5v5M6 17v2M18 17v2"/>',
        iron: '<path d="M3 19c0-5 3-8 8-8h8l2 8zM8 5h8.5a2 2 0 0 1 2 1.7L19 11"/>'
    };
    const iconSvg = (type) => `<svg viewBox="0 0 24 24" aria-hidden="true">${Object.hasOwn(ICONS, type) ? ICONS[type] : ICONS.strip}</svg>`;
    let keeping = false;                     // true while "Edit" is on
    const devEls = {};
    function buildDevices() {
        $('devs').textContent = '';
        Object.keys(devEls).forEach(id => delete devEls[id]);
        hub.devices.forEach(d => {
            const cell = document.createElement('div'), b = document.createElement('button'), x = document.createElement('button');
            cell.className = 'cell';
            b.type = x.type = 'button';
            b.innerHTML = `<span class="top">${iconSvg(d.type || d.id)}<span class="state"></span></span><span class="name"></span>`;
            b.querySelector('.name').textContent = d.name;
            b.addEventListener('click', () => keeping ? hub.setKeepOn(d.id, !d.keepOn) : hub.setDevice(d.id, !d.on));
            x.className = 'remove';
            x.textContent = '×';
            x.setAttribute('aria-label', 'Remove ' + d.name);
            x.addEventListener('click', () => setDevices(hub.devices.filter(o => o.id !== d.id)));
            cell.append(b, x);
            $('devs').appendChild(cell);
            devEls[d.id] = b;
        });
    }
    function setDevices(list) {
        hub.devices = list;
        buildDevices();
        hub.emit('devices', hub.devices);    // saves, redraws and updates an open reminder
    }
    buildDevices();

    // ---------- add a device ----------
    const TYPES = [['lamp', 'Light'], ['tv', 'TV'], ['ac', 'Air con'], ['purifier', 'Purifier'], ['kettle', 'Kettle'],
        ['strip', 'Smart plug'], ['fan', 'Fan'], ['heater', 'Heater'], ['iron', 'Iron']];
    let addType = 'lamp', nameTouched = false;
    const nameTaken = (name) => hub.devices.some(d => d.name.toLowerCase() === name.toLowerCase());
    function freeName(base) {
        let name = base;
        for (let n = 2; nameTaken(name); n++) name = base + ' ' + n;
        return name;
    }
    function pickType(type) {
        addType = type;
        [...$('types').children].forEach(b => b.setAttribute('aria-pressed', String(b.dataset.type === type)));
        if (!nameTouched) $('add-name').value = freeName(TYPES.find(t => t[0] === type)[1]);
        $('add-error').textContent = '';
    }
    TYPES.forEach(([type, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.type = type;
        b.innerHTML = iconSvg(type) + `<span>${label}</span>`;
        b.addEventListener('click', () => pickType(type));
        $('types').appendChild(b);
    });
    function showSheet(open) {
        $('sheet').hidden = !open;
        document.querySelectorAll('.hero,.body').forEach(e => { e.inert = open; });
        if (open) { nameTouched = false; pickType('lamp'); $('types').firstChild.focus({ preventScroll: true }); }
        else $('add').focus({ preventScroll: true });
    }
    $('add').addEventListener('click', () => showSheet(true));
    $('add-cancel').addEventListener('click', () => showSheet(false));
    $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) showSheet(false); });
    $('sheet').addEventListener('keydown', (e) => { if (e.key === 'Escape') showSheet(false); });
    $('add-name').addEventListener('input', (e) => { nameTouched = e.target.value.trim() !== ''; $('add-error').textContent = ''; });
    $('add-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const name = $('add-name').value.trim();
        if (!name || nameTaken(name)) {
            $('add-error').textContent = name ? 'You already have a device with this name.' : 'Give the device a name.';
            $('add-name').focus();
            return;
        }
        setDevices(hub.devices.concat({ id: 'added-' + Date.now(), type: addType, name, on: false, keepOn: false }));
        showSheet(false);
        devEls[hub.devices[hub.devices.length - 1].id].scrollIntoView({ block: 'nearest' });
    });

    // ---------- draw everything from the engine's current state ----------
    let doorReason = null, alertNow = null;
    function subText(leftOn) {
        if (hub.reminder) return hub.doorLocked ? 'The door is locked.' : 'The door locks again soon.';
        if (!hub.doorLocked) {
            return doorReason === 'exit' ? '1 person left. Locking soon.'
                : doorReason === 'enter' ? 'Someone came home. Locking soon.'
                : doorReason === 'auto' ? 'Someone is leaving.' : 'Unlocked by hand. Locks again soon.';
        }
        if (hub.people === 0) {
            if (hub.t.snooze !== undefined) return 'We’ll remind you again in 1 minute.';
            if (leftOn) return `${leftOn} ${leftOn === 1 ? 'device' : 'devices'} still on.`;
            if (!hub.devices.length) return 'No devices added yet.';
            return hub.devices.some(d => d.on) ? 'Only “Keep on” devices running.' : 'All devices are off.';
        }
        if (hub.isNight()) return 'Night Guard on, no auto-unlock.';
        return hub.cfg.autoUnlock ? 'Unlocks when someone walks out.' : 'Auto-unlock is off.';
    }
    const setText = (e, text) => { if (e.textContent !== text) e.textContent = text; };
    function draw() {
        const leftOn = hub.devicesToTurnOff().length;
        const remind = !!hub.reminder, night = hub.isNight();
        $('phone').className = 'phone' + (night ? ' night' : '') + (remind ? ' remind' : '');
        setText($('status'), remind
            ? `Everyone left, ${leftOn} ${leftOn === 1 ? 'device' : 'devices'} still on`
            : `${hub.people ? persons(hub.people) : 'Nobody'} home, door ${hub.doorLocked ? 'locked' : 'unlocked'}`);
        setText($('sub'), subText(leftOn));
        $('remind-box').hidden = !remind;
        setText($('count'), String(hub.people));
        setText($('lock'), hub.doorLocked ? 'Unlock door' : 'Lock door');
        hub.devices.forEach(d => {
            const b = devEls[d.id];
            b.className = 'dev' + (d.on ? ' on' : '') + (d.keepOn ? ' keep' : '');
            b.setAttribute('aria-pressed', String(keeping ? d.keepOn : d.on));
            setText(b.querySelector('.state'), d.on ? (d.keepOn ? 'Keep on' : 'On') : 'Off');
        });
        $('devs').classList.toggle('keeping', keeping);
        $('keep-tip').hidden = !keeping;
        setText($('keep-mode'), keeping ? 'Done' : 'Edit');
        $('keep-mode').setAttribute('aria-pressed', String(keeping));

        const wasHidden = $('alert').hidden;
        $('alert').hidden = !alertNow;
        if (alertNow) {
            setText($('alert-when'), hm(alertNow.at) + ', Night Guard');
            setText($('alert-title'), alertNow.title);
            setText($('alert-text'), alertNow.text);
            if (wasHidden) $('alert-ok').focus({ preventScroll: true });
        }
        document.querySelector('meta[name="theme-color"]').content =
            alertNow ? '#b3261e' : remind ? '#f2b544' : night ? '#132b3a' : '#34697e';
    }
    function drawLog() {
        const ul = $('log');
        ul.textContent = '';
        if (!log.length) {
            const li = document.createElement('li');
            li.className = 'none';
            li.textContent = 'Nothing yet. Steps on the mat show up here.';
            ul.appendChild(li);
        }
        log.slice(0, 8).forEach(x => {
            const li = document.createElement('li'), t = document.createElement('time'), s = document.createElement('span');
            t.textContent = hm(x.t); s.textContent = x.text;
            li.append(t, s); ul.appendChild(li);
        });
    }
    function addLog(text) { log.unshift({ t: Date.now(), text }); log = log.slice(0, 20); drawLog(); save(); }

    // ---------- engine events ----------
    hub.on('exit', () => { if (!hub.doorLocked) doorReason = 'exit'; addLog('Someone left home'); });
    hub.on('enter', () => { if (!hub.doorLocked) doorReason = 'enter'; addLog('Someone came home'); draw(); });
    hub.on('people', () => { save(); draw(); });
    hub.on('door', (d) => {
        doorReason = d.locked ? null : d.reason;
        if (d.reason === 'manual') addLog(d.locked ? 'Door locked by hand' : 'Door unlocked by hand');
        draw();
    });
    hub.on('devices', () => {
        // Keep an open reminder in step with devices changed by hand.
        if (hub.reminder) {
            const ids = hub.devicesToTurnOff().map(d => d.id);
            if (ids.length) hub.reminder.ids = ids; else hub.reminder = null;
        }
        save(); draw();
    });
    hub.on('reminder', (r) => { if (r) addLog('Everyone left, devices still on'); draw(); });
    hub.on('log', (e) => { if (e.code === 'devices-off') addLog('Devices turned off'); });
    hub.on('alert', (a) => {
        alertNow = a.kind === 'night-exit'
            ? { at: Date.now(), title: `${persons(a.people)} left home`, text: `${hub.people ? persons(hub.people) : 'Nobody'} home now. Please check that your elder is safe.` }
            : { at: Date.now(), title: 'Someone is walking to the door', text: 'The door will not unlock by itself. Please check if someone is going out.' };
        if (a.kind === 'night-approach') addLog('Someone walked to the door');
        try { if (navigator.vibrate) navigator.vibrate([400, 200, 400]); } catch (e) { /* not supported */ }
        draw();
    });

    // ---------- buttons ----------
    $('minus').addEventListener('click', () => hub.setPeople(hub.people - 1, 'manual'));
    $('plus').addEventListener('click', () => hub.setPeople(hub.people + 1, 'manual'));
    $('lock').addEventListener('click', () => hub.doorLocked ? hub.unlockDoor('manual') : hub.lockDoor('manual'));
    $('turn-off').addEventListener('click', () => hub.confirmTurnOff());
    $('later').addEventListener('click', () => { hub.snoozeReminder(); draw(); });
    $('keep-mode').addEventListener('click', () => { keeping = !keeping; draw(); });
    $('alert-ok').addEventListener('click', () => { alertNow = null; draw(); });

    // ---------- test buttons (computer only, never sent to Firebase) ----------
    let timers = [];
    const tileAt = (depth) => Object.keys(hub.cfg.layout.tiles).map(Number)
        .filter(k => hub.cfg.layout.tiles[k].depth === depth)
        .sort((a, b) => a - b).pop();
    function walk(name) {
        timers.forEach(clearTimeout);
        const deep = [...new Set(Object.values(hub.cfg.layout.tiles).map(t => t.depth))].filter(d => d > 0).sort((a, b) => a - b);
        const path = name === 'leave' ? [...deep].reverse().concat(0)
            : name === 'enter' ? [0].concat(deep.slice(0, 3)) : [1, 1, 1, 1];
        timers = path.map((d, i) => setTimeout(() =>
            hub.handlePress({ groupId: hub.cfg.layout.groupId, matNumber: tileAt(d), pressedZones: [] }), i * 750));
    }
    document.querySelectorAll('[data-demo]').forEach(b => b.addEventListener('click', () => walk(b.dataset.demo)));
    $('force-night').addEventListener('change', (e) => { hub.forceNight = e.target.checked; draw(); });
    $('reset').addEventListener('click', () => { try { localStorage.removeItem(STATE_KEY); } catch (e) { /* ignore */ } location.reload(); });

    // ---------- the real mat: read-only ----------
    function setConn(text, ok) { $('conn').classList.toggle('ok', !!ok); setText($('conn-text'), text); }
    let resumedAt = 0;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { resumedAt = Date.now(); draw(); } });
    function onRecord(rec) {
        if (!rec) return;
        // A phone that was asleep gets all missed steps at once. Skip those, they aren't happening now.
        const age = Date.now() - Date.parse(rec.date);
        if (Date.now() - resumedAt < 5000 && age > 20000) return;
        hub.handlePress(rec);
    }
    function connect() {
        if (typeof firebase === 'undefined') return setConn('No internet');
        if (typeof firebaseConfig === 'undefined') return setConn('Mat not set up');
        const failed = (err) => { console.error('Mat connection failed:', err); setConn('Mat error'); };
        try {
            if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
            const db = firebase.database();
            db.ref('.info/connected').on('value', (s) => {
                if (s.val() === true) { resumedAt = Date.now(); setConn('Mat connected', true); } else setConn('Connecting');
            });
            const ref = db.ref('mat_presses');
            // Start after the newest old record, so a reload doesn't replay earlier steps.
            ref.orderByKey().limitToLast(1).once('value').then((snap) => {
                let last = null;
                snap.forEach(c => { last = c.key; });
                (last ? ref.orderByKey().startAt(last) : ref.orderByKey())
                    .on('child_added', (c) => { if (c.key !== last) onRecord(c.val()); }, failed);
            }).catch(failed);
        } catch (err) { failed(err); }
    }

    // ---------- start ----------
    function fit() { $('device').style.zoom = Math.min(1, (window.innerHeight - 40) / 898); }
    window.addEventListener('resize', fit);
    fit(); draw(); drawLog();
    if (hub.people === 0) hub.scheduleEmptyCheck();
    setInterval(draw, 10000);                // switches the night look on and off at the right time
    connect();
    window.__hub = hub;                      // for testing
})();
