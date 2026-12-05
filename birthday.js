/*
 * birthday.js - quiet birthday event for the aleaf site.
 *
 * Instead of adding party props, the site marks the day in its own language:
 *   - the live-signal panel receives an "incoming signal" card with a message
 *     and a way into the guestbook ("leave a little signal")
 *   - the 25:00 crest, status bar, scrapbook stamp and "on repeat" slot are rewritten
 *   - the AGE row in profile notes is highlighted ("new today")
 *   - sakura petals (the site's own #i-petal symbol) drift down slowly
 *   - a few stars in the signal panel turn warm, the frame breathes in sakura pink
 *   - the mp3 is replaced by a music-box Happy Birthday synthesised with Web Audio
 *     (no audio file), controlled by the existing music button
 *
 * Triggers on site.birthDate (month + day, Asia/Jakarta / GMT+7) and switches by
 * itself when midnight passes while the page is open.
 *
 * Testing: ?birthday=1 forces on, ?birthday=0 forces off, ?bdaydebug=1 logs.
 * Console API: window.ALEAF_BIRTHDAY.{isActive(), isPlaying(), start(), stop(), evaluate()}
 */
(function () {
    'use strict';

    const CONFIG = {
        forceParam: 'birthday',
        timeZone: 'Asia/Jakarta',
        debugParam: 'bdaydebug',
        checkIntervalMs: 15000,
        name: 'a leaf',
        tempoBpm: 100,
        volume: 0.26,
        loopGapBeats: 3,
        lookaheadSec: 1.25,
        petalCount: 5,
        petalCountSmall: 2,
        starWarmRatio: 0.35,
        warmStar: '#ffe3a8',
        muteKey: 'aleaf-bday-muted'
    };

    const params = new URLSearchParams(window.location.search);
    const DEBUG = params.has(CONFIG.debugParam);
    const log = (...args) => { if (DEBUG) console.log('[birthday]', ...args); };
    const warn = (...args) => console.warn('[birthday]', ...args);
    const reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const byId = (id) => document.getElementById(id);
    const rand = (min, max) => min + Math.random() * (max - min);
    const pad = (n) => String(n).padStart(2, '0');

    const store = {
        get(key) { try { return sessionStorage.getItem(key); } catch (_) { return null; } },
        set(key, value) { try { sessionStorage.setItem(key, value); } catch (_) { /* storage can be blocked */ } }
    };

    /* ---------- date logic ---------- */

    function forcedState() {
        const value = (params.get(CONFIG.forceParam) || '').toLowerCase();
        if (['1', 'true', 'on'].includes(value)) return true;
        if (['0', 'false', 'off'].includes(value)) return false;
        return null;
    }

    function parseBirth(text) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '').trim());
        if (!match) return null;
        const birth = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
        if (birth.month < 1 || birth.month > 12 || birth.day < 1 || birth.day > 31) return null;
        return birth;
    }

    function isLeap(year) { return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0; }

    function getBirthdayClock(now = new Date()) {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: CONFIG.timeZone,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric'
        }).formatToParts(now);
        const value = (type) => Number(parts.find((part) => part.type === type).value);
        return { year: value('year'), month: value('month'), day: value('day') };
    }

    function isBirthdayToday(birth, now) {
        const today = getBirthdayClock(now);
        if (birth.month === today.month && birth.day === today.day) return true;
        // Feb 29 birthdays are marked on Feb 28 in non-leap years.
        return birth.month === 2 && birth.day === 29 && today.month === 2 && today.day === 28 && !isLeap(today.year);
    }

    function currentBirth() {
        return parseBirth(window.ALEAF_CONTENT && window.ALEAF_CONTENT.site && window.ALEAF_CONTENT.site.birthDate);
    }

    /* ---------- music-box Happy Birthday (Web Audio, no audio file) ---------- */

    const Jingle = (function () {
        const NOTE_OFFSETS = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
        // [note, beats]; 3/4 time with a one-beat pickup, 25 beats total.
        const MELODY = [
            ['G4', 0.75], ['G4', 0.25], ['A4', 1], ['G4', 1], ['C5', 1], ['B4', 2],
            ['G4', 0.75], ['G4', 0.25], ['A4', 1], ['G4', 1], ['D5', 1], ['C5', 2],
            ['G4', 0.75], ['G4', 0.25], ['G5', 1], ['E5', 1], ['C5', 1], ['B4', 1], ['A4', 1],
            ['F5', 0.75], ['F5', 0.25], ['E5', 1], ['C5', 1], ['D5', 1], ['C5', 3]
        ];
        const C = { bass: 'C3', chord: ['E3', 'G3', 'C4'] };
        const G = { bass: 'G2', chord: ['B3', 'D4', 'G3'] };
        const BARS = [C, G, G, C, C, G, C, C];
        const MELODY_BEATS = MELODY.reduce((sum, item) => sum + item[1], 0);

        let ctx = null;
        let master = null;
        let comp = null;
        let timer = 0;
        let playing = false;
        let nextStart = 0;
        const active = new Set();

        function freq(name) {
            const match = /^([A-G])(\d)$/.exec(name);
            if (!match) throw new Error(`invalid note name: ${name}`);
            return 440 * Math.pow(2, (NOTE_OFFSETS[match[1]] + (Number(match[2]) - 4) * 12) / 12);
        }

        function ensureContext() {
            if (ctx) return ctx;
            const AudioCtor = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtor) throw new Error('Web Audio API is not supported in this browser');
            ctx = new AudioCtor();
            return ctx;
        }

        function track(osc) {
            active.add(osc);
            osc.onended = () => { active.delete(osc); try { osc.disconnect(); } catch (_) { /* already gone */ } };
        }

        // Lightweight bell: one oscillator per note instead of three.
        function bell(f, t, ring, level) {
            const osc = ctx.createOscillator();
            const env = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(f, t);
            osc.connect(env);
            env.connect(master);
            const len = Math.min(ring, 1.35);
            env.gain.setValueAtTime(0.0001, t);
            env.gain.exponentialRampToValueAtTime(Math.max(level * 0.42, 0.0002), t + 0.012);
            env.gain.exponentialRampToValueAtTime(0.0001, t + len);
            track(osc);
            osc.start(t);
            osc.stop(t + len + 0.03);
        }

        function scheduleLoop(requestedStart) {
            const startAt = Math.max(requestedStart, ctx.currentTime + 0.05);
            const beat = 60 / CONFIG.tempoBpm;
            let t = startAt;
            MELODY.forEach(([name, beats]) => {
                const dur = beats * beat;
                bell(freq(name), t, Math.max(dur * 1.9, 0.9), 0.8);
                t += dur;
            });
            BARS.forEach((bar, index) => {
                const barStart = startAt + (1 + index * 3) * beat;
                bell(freq(bar.bass), barStart, beat * 1.8, 0.28);
                // One soft chord tone per bar instead of six extra voices.
                bell(freq(bar.chord[0]), barStart + beat, beat * 1.1, 0.075);
            });
            nextStart = startAt + (MELODY_BEATS + CONFIG.loopGapBeats) * beat;
            log('loop scheduled, next at', nextStart.toFixed(2));
        }

        function tick() {
            if (!playing) return;
            try {
                if (ctx.currentTime > nextStart - CONFIG.lookaheadSec) scheduleLoop(nextStart);
            } catch (error) {
                warn('scheduler error:', error.message);
            }
        }

        async function start() {
            if (playing) return true;
            let c;
            try {
                c = ensureContext();
            } catch (error) {
                warn(error.message);
                return false;
            }
            if (c.state !== 'running') {
                try {
                    await Promise.race([c.resume(), new Promise((resolve) => setTimeout(resolve, 500))]);
                } catch (_) { /* resume can reject before a user gesture */ }
            }
            if (c.state !== 'running') {
                log('audio blocked until a user gesture');
                return false;
            }
            if (playing) return true;
            master = c.createGain();
            master.gain.setValueAtTime(0.0001, c.currentTime);
            master.gain.exponentialRampToValueAtTime(CONFIG.volume, c.currentTime + 0.4);
            comp = c.createDynamicsCompressor();
            master.connect(comp);
            comp.connect(c.destination);
            playing = true;
            scheduleLoop(c.currentTime + 0.1);
            timer = window.setInterval(tick, 400);
            log('jingle started');
            return true;
        }

        function stop() {
            if (!playing) return;
            playing = false;
            window.clearInterval(timer);
            const c = ctx;
            const m = master;
            const cm = comp;
            const nodes = Array.from(active);
            try {
                m.gain.cancelScheduledValues(c.currentTime);
                m.gain.setValueAtTime(Math.max(m.gain.value, 0.0001), c.currentTime);
                m.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.35);
            } catch (_) { /* node may already be torn down */ }
            window.setTimeout(() => {
                nodes.forEach((osc) => { try { osc.stop(); } catch (_) { /* already stopped */ } });
                try { m.disconnect(); cm.disconnect(); } catch (_) { /* already disconnected */ }
            }, 450);
            log('jingle stopped');
        }

        return { start, stop, isPlaying: () => playing };
    })();

    /* ---------- styles: only the site's own colours and fonts ---------- */

    const STYLE_ID = 'bdayStyles';
    const CSS = `
/* Birthday treatment: nightcord plum + sakura + warm paper */
/* Temporary birthday palette: warm sakura, rose-plum and candlelight.
   Scoped to body.bday-on so the original site theme returns when the day ends. */
body.bday-on {
    --canvas: #1b1420;
    --surface: #302034;
    --surface-raised: #49304a;
    --window: #fff7f5;
    --window-soft: #ffedf0;
    --ink: #422b3c;
    --muted: #8b687a;
    --primary: #f0b6c8;
    --secondary: #ffe5e9;
    --accent: #a04d79;
    --accent-dark: #78375f;
    --background: #fff7f5;
    --sakura: #ffc1ce;
    --line: #e6b6c8;
    --night-text: #fff9f7;
    --night-muted: #e4c6d0;
    --focus: #ffc1ce;
    --shadow: rgba(20, 8, 17, .48);
}
body.bday-on .browser { background: var(--window); border-color: var(--line); }
body.bday-on .browser-chrome {
    border-color: rgba(240,182,200,.48);
    background: linear-gradient(105deg, #24182b, #3a2439 55%, #4b2c43);
}
body.bday-on .page-panel,
body.bday-on .archive-panel,
body.bday-on .signal-panel,
body.bday-on .notes-panel,
body.bday-on .scrapbook-panel,
body.bday-on .links-panel {
    border-color: rgba(160,77,121,.28);
}
body.bday-on .archive-panel,
body.bday-on .signal-panel,
body.bday-on .notes-panel,
body.bday-on .scrapbook-panel,
body.bday-on .links-panel {
    background-color: var(--window);
}
body.bday-on .statusbar {
    color: #765265;
    border-color: #e8c1d0;
    background: linear-gradient(90deg, #fff0f2, #f8dfe8 55%, #f5e5e9);
}
body.bday-on .tab-strip button[aria-selected="true"],
body.bday-on .bookmark-item[aria-selected="true"] {
    color: #fff7f5;
    border-color: #e9a9c0;
    background: linear-gradient(135deg, #874365, #b96b8d);
}
body.bday-on .music-button {
    color: #fff9f7;
    border-color: #e8a9c0;
    background: linear-gradient(145deg, #d17b9e, #81456f);
    box-shadow: 0 8px 24px rgba(111,48,79,.28), inset 0 1px rgba(255,255,255,.38);
}
body.bday-on :is(button, a, input, textarea, select):focus-visible {
    outline-color: var(--focus);
}

.bday-signal { position: relative; z-index: 1; isolation: isolate; overflow: hidden; margin-top: 10px; padding: 11px 13px 12px; border: 1px solid rgba(221,170,204,.42); border-radius: 13px; background: linear-gradient(125deg, rgba(221,170,204,.12), rgba(136,68,153,.12)), var(--surface); box-shadow: inset 0 1px rgba(255,248,252,.05), 0 5px 16px rgba(7,4,10,.16); }
.bday-signal::before { content: ''; position: absolute; z-index: -1; inset: 0 0 auto; height: 2px; background: linear-gradient(90deg, var(--accent-dark), var(--primary) 42%, var(--sakura) 72%, transparent); }
.bday-signal::after { content: '✿'; position: absolute; z-index: -1; right: 13px; bottom: -19px; color: var(--sakura); opacity: .075; font: 400 76px/1 'Cormorant Garamond', serif; pointer-events: none; }
@media (min-width: 641px) { .bday-signal { padding: 12px 15px 13px; } }
.bday-signal-label { display: flex; align-items: center; gap: 7px; color: var(--primary); text-transform: uppercase; letter-spacing: .14em; font: 700 8px 'Montserrat', sans-serif; }
.bday-signal-label svg { width: 12px; height: 12px; fill: currentColor; stroke: none; }
.bday-signal-label::after { content: ''; width: 5px; height: 5px; margin-left: auto; border-radius: 50%; background: var(--sakura); box-shadow: 0 0 0 3px rgba(243,183,200,.10); }
.bday-signal h3 { margin: 5px 0 0; color: var(--night-text); font: 600 italic 21px/1.12 'Cormorant Garamond', serif; letter-spacing: -.01em; }
.bday-signal p { margin: 5px 0 0; max-width: 38em; color: var(--night-muted); font: 500 11px/1.45 'Nunito', sans-serif; }
.bday-signal button { margin-top: 9px; min-height: 29px; padding: 0 13px; display: inline-flex; align-items: center; gap: 7px; border: 1px solid rgba(221,170,204,.48); border-radius: 999px; color: var(--secondary); background: rgba(221,170,204,.08); text-transform: uppercase; letter-spacing: .11em; font: 700 8px 'Montserrat', sans-serif; cursor: pointer; transition: background-color .18s ease, border-color .18s ease, transform .18s ease; }
.bday-signal button:hover, .bday-signal button:focus-visible { border-color: var(--sakura); background: rgba(243,183,200,.16); }
.bday-signal button:active { transform: translateY(1px); }
.bday-signal button svg { width: 11px; height: 11px; fill: currentColor; stroke: none; }
.profile-row.bday-age { border-color: rgba(221,170,204,.75); box-shadow: inset 2px 0 var(--sakura); }
.profile-row.bday-age .profile-value::after { content: '\\2191 new today'; margin-left: 8px; color: var(--primary); text-transform: uppercase; letter-spacing: .1em; font: 700 8px 'Montserrat', sans-serif; }
.bday-petals { position: fixed; inset: 0; z-index: 40; overflow: hidden; pointer-events: none; contain: layout paint; isolation: isolate; }
.bday-petal { position: absolute; top: -24px; left: var(--x); width: var(--size); height: var(--size); opacity: 0; color: var(--tint); fill: currentColor; stroke: none; animation: bdayFall var(--dur) linear var(--delay) infinite; will-change: transform, opacity; backface-visibility: hidden; }
.bday-petal-shape { display: block; width: 100%; height: 100%; overflow: visible; animation: bdayFlutter var(--flutter) ease-in-out var(--delay) infinite alternate; transform-origin: 50% 50%; backface-visibility: hidden; }
body.bday-on .celestial-frame { border-color: rgba(221,170,204,.7); }
body.bday-on .mizuki-cutout { opacity: .15; }
body.bday-on .music-button { border-color: rgba(221,170,204,.45); }
@keyframes bdayFall { 0% { opacity: 0; transform: translate3d(0,0,0); } 7% { opacity: var(--alpha); } 93% { opacity: var(--alpha); } 100% { opacity: 0; transform: translate3d(0,112vh,0); } }
@keyframes bdayFlutter { 0% { transform: translate3d(-13px,0,0) rotate(-32deg); } 100% { transform: translate3d(13px,0,0) rotate(32deg); } }
@media (prefers-reduced-motion: reduce) { .bday-signal, .bday-signal-label::after, .profile-row.bday-age, body.bday-on .celestial-frame, body.bday-on .music-button { animation: none !important; } .bday-petals { display: none; } }
`;

    function injectStyles() {
        if (byId(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS;
        document.head.append(style);
    }

    /* ---------- reversible text swaps ---------- */

    const swaps = [];

    function swapText(node, text) {
        if (!node) return;
        swaps.push({ node, original: node.nodeType === 3 ? node.data : node.textContent });
        if (node.nodeType === 3) node.data = text; else node.textContent = text;
    }

    function restoreSwaps() {
        while (swaps.length) {
            const { node, original } = swaps.pop();
            if (node.nodeType === 3) node.data = original; else node.textContent = original;
        }
    }

    function firstTextNode(el) {
        return el ? Array.from(el.childNodes).find((n) => n.nodeType === 3 && n.data.trim()) : null;
    }

    /* ---------- the message, written in the site's own voice ---------- */

    function mountSignalCard(birth, age) {
        const panel = document.querySelector('.signal-panel');
        if (!panel) return;
        const card = document.createElement('section');
        card.className = 'bday-signal';
        card.id = 'bdaySignal';
        card.setAttribute('role', 'status');

        const label = document.createElement('div');
        label.className = 'bday-signal-label';
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', '#i-sakura');
        icon.append(use);
        const labelText = document.createElement('span');
        labelText.textContent = birth ? `incoming signal \u00B7 ${pad(birth.month)}.${pad(birth.day)}` : 'incoming signal';
        label.append(icon, labelText);

        const title = document.createElement('h3');
        title.textContent = age > 0 ? `${CONFIG.name} turns ${age} today.` : `it's ${CONFIG.name}'s birthday.`;

        const body = document.createElement('p');
        body.textContent = 'another lap around the sun, still awake at 25:00. leave a little signal?';

        card.append(label, title, body);

        const guestbookTab = document.querySelector('[data-page="guestbook"]');
        if (guestbookTab && !guestbookTab.hidden && !guestbookTab.closest('[hidden]')) {
            const button = document.createElement('button');
            button.type = 'button';
            const buttonIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            buttonIcon.setAttribute('aria-hidden', 'true');
            const buttonUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
            buttonUse.setAttribute('href', '#i-comment');
            buttonIcon.append(buttonUse);
            const buttonText = document.createElement('span');
            buttonText.textContent = 'open guestbook';
            button.append(buttonIcon, buttonText);
            button.addEventListener('click', () => guestbookTab.click());
            card.append(button);
        }

        // The Discord presence block is the exact anchor in index.html.
        // Insert after the whole account/activity card, not after the panel heading.
        const discordPresence = document.getElementById('discordPresence');
        if (discordPresence && panel.contains(discordPresence)) {
            discordPresence.after(card);
        } else {
            // Keep it at the end of the live-signal panel if the Discord widget is unavailable.
            panel.append(card);
        }
    }

    function rewriteChrome(age) {
        swapText(document.querySelector('.frame-crest strong'), '25:00 BIRTHDAY');
        swapText(firstTextNode(document.querySelector('.statusbar > span:last-child')), `25:00 \u00B7 happy birthday, ${CONFIG.name}`);
        swapText(byId('scrapbookStamp'), 'updated at 25:00 \u00B7 birthday edition');
        swapText(document.querySelector('[data-content="guestbook-intro"]'), `it's ${CONFIG.name}'s birthday. leave a little signal.`);
        document.querySelectorAll('.scrapbook-item').forEach((item) => {
            const label = item.querySelector('span');
            if (label && label.textContent.trim().toLowerCase() === 'on repeat') {
                swapText(item.querySelector('strong'), 'happy birthday (music box)');
            }
        });
        document.querySelectorAll('.profile-row').forEach((row) => {
            const label = row.querySelector('.profile-label');
            if (label && label.textContent.trim() === 'AGE' && age > 0) row.classList.add('bday-age');
        });
    }

    let warmedStars = [];
    function warmStars() {
        const stars = Array.from(document.querySelectorAll('.signal-stars i'));
        stars.forEach((star) => {
            if (Math.random() > CONFIG.starWarmRatio) return;
            const saved = {
                star,
                color: star.style.getPropertyValue('--star-color'),
                size: star.style.getPropertyValue('--star-size'),
                glow: star.style.getPropertyValue('--star-glow'),
                opacity: star.style.getPropertyValue('--star-opacity')
            };
            warmedStars.push(saved);
            star.style.setProperty('--star-color', CONFIG.warmStar);
            star.style.setProperty('--star-size', `${rand(2.2, 3.2).toFixed(1)}px`);
            star.style.setProperty('--star-glow', `${rand(6, 9).toFixed(0)}px`);
            star.style.setProperty('--star-opacity', '0.95');
        });
    }

    function restoreStars() {
        warmedStars.forEach(({ star, color, size, glow, opacity }) => {
            star.style.setProperty('--star-color', color);
            star.style.setProperty('--star-size', size);
            star.style.setProperty('--star-glow', glow);
            star.style.setProperty('--star-opacity', opacity);
        });
        warmedStars = [];
    }

    function mountPetals() {
        if (reducedMotion || !document.getElementById('i-petal')) return;
        const layer = document.createElement('div');
        layer.className = 'bday-petals';
        layer.id = 'bdayPetals';
        layer.setAttribute('aria-hidden', 'true');
        const small = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
        const count = small ? CONFIG.petalCountSmall : CONFIG.petalCount;
        const tints = ['var(--sakura)', 'var(--primary)', 'var(--secondary)', 'var(--sakura)'];
        for (let i = 0; i < count; i += 1) {
            // Separate vertical travel from gentle flutter to avoid transform conflicts.
            const petal = document.createElement('div');
            petal.className = 'bday-petal';
            const shape = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            shape.setAttribute('class', 'bday-petal-shape');
            shape.setAttribute('viewBox', '0 0 24 24');
            const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
            use.setAttribute('href', '#i-petal');
            shape.append(use);
            petal.append(shape);
            petal.style.setProperty('--x', rand(4, 96).toFixed(1) + '%');
            petal.style.setProperty('--size', rand(9, 14).toFixed(1) + 'px');
            petal.style.setProperty('--tint', tints[i % tints.length]);
            petal.style.setProperty('--alpha', rand(0.38, 0.68).toFixed(2));
            petal.style.setProperty('--dur', rand(22, 34).toFixed(1) + 's');
            petal.style.setProperty('--flutter', rand(3.8, 6.2).toFixed(1) + 's');
            petal.style.setProperty('--delay', '-' + rand(0, 28).toFixed(1) + 's');
            layer.append(petal);
        }
        document.body.append(layer);
    }

    let titleObserver = null;
    function prefixTitle() {
        const mark = '\u273F ';
        const apply = () => { if (!document.title.startsWith(mark)) document.title = mark + document.title; };
        apply();
        const titleEl = document.querySelector('title');
        if (!titleEl || !window.MutationObserver) return;
        titleObserver = new MutationObserver(apply);
        titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }

    function mountVisuals() {
        injectStyles();
        const birth = currentBirth();
        const age = birth ? getBirthdayClock().year - birth.year : 0;
        mountSignalCard(birth, age);
        rewriteChrome(age);
        warmStars();
        mountPetals();
        prefixTitle();
    }

    function unmountVisuals() {
        if (titleObserver) titleObserver.disconnect();
        titleObserver = null;
        document.title = document.title.replace(/^\u273F /, '');
        restoreSwaps();
        restoreStars();
        document.querySelectorAll('.profile-row.bday-age').forEach((row) => row.classList.remove('bday-age'));
        ['bdaySignal', 'bdayPetals'].forEach((id) => { const el = byId(id); if (el) el.remove(); });
    }

    /* ---------- music button integration ---------- */

    function syncToggleUI() {
        const toggle = byId('musicToggle');
        const status = byId('musicStatus');
        if (!toggle) return;
        const playing = Jingle.isPlaying();
        const label = modeOn
            ? (playing ? 'Pause birthday song' : 'Play birthday song')
            : 'Play background music';
        toggle.setAttribute('aria-pressed', String(playing));
        toggle.setAttribute('aria-label', label);
        if (status) status.textContent = modeOn ? `Birthday song ${playing ? 'playing' : 'paused'}` : 'Background music paused';
    }

    function musicAllowed() {
        const toggle = byId('musicToggle');
        return !!toggle && !toggle.hidden;
    }

    let gestureArmed = false;
    function armGesture() {
        if (gestureArmed) return;
        gestureArmed = true;
        const events = ['pointerup', 'mousedown', 'keydown', 'touchend', 'click'];
        const handler = (event) => {
            if (event.target && event.target.closest && event.target.closest('#musicToggle')) return;
            events.forEach((name) => window.removeEventListener(name, handler, true));
            gestureArmed = false;
            if (modeOn && !userMuted) Jingle.start().then(syncToggleUI);
        };
        events.forEach((name) => window.addEventListener(name, handler, { capture: true, passive: true }));
        log('waiting for first user gesture to start audio');
    }

    async function startMusicFlow() {
        if (userMuted || !musicAllowed()) { syncToggleUI(); return; }
        const ok = await Jingle.start();
        if (ok) syncToggleUI(); else armGesture();
    }

    function onToggleClick(event) {
        const target = event.target && event.target.closest ? event.target.closest('#musicToggle') : null;
        if (!target || !modeOn) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (Jingle.isPlaying()) {
            userMuted = true;
            store.set(CONFIG.muteKey, '1');
            Jingle.stop();
            syncToggleUI();
        } else {
            userMuted = false;
            store.set(CONFIG.muteKey, '0');
            Jingle.start().then(syncToggleUI);
        }
    }

    /* ---------- controller ---------- */

    let modeOn = false;
    let userMuted = store.get(CONFIG.muteKey) === '1';

    function activate() {
        if (modeOn) return;
        modeOn = true;
        document.body.classList.add('bday-on');
        try { mountVisuals(); } catch (error) { warn('visuals failed:', error.message); }
        const bg = byId('backgroundMusic');
        if (bg && !bg.paused) bg.pause();
        startMusicFlow();
        window.setTimeout(syncToggleUI, 80);
        log('birthday mode ON');
    }

    function deactivate() {
        if (!modeOn) return;
        modeOn = false;
        document.body.classList.remove('bday-on');
        Jingle.stop();
        unmountVisuals();
        syncToggleUI();
        log('birthday mode OFF');
    }

    function evaluate() {
        let shouldRun = forcedState();
        if (shouldRun === null) {
            const birth = currentBirth();
            shouldRun = birth ? isBirthdayToday(birth, new Date()) : false;
        }
        if (shouldRun && !modeOn) activate();
        else if (!shouldRun && modeOn) deactivate();
    }

    function init() {
        document.addEventListener('click', onToggleClick, true);
        const bg = byId('backgroundMusic');
        if (bg) bg.addEventListener('pause', () => { if (modeOn) window.setTimeout(syncToggleUI, 0); });
        document.addEventListener('visibilitychange', () => { if (!document.hidden) evaluate(); });
        evaluate();
        window.setInterval(evaluate, CONFIG.checkIntervalMs);
    }

    window.ALEAF_BIRTHDAY = {
        isActive: () => modeOn,
        isPlaying: () => Jingle.isPlaying(),
        start: () => Jingle.start().then((ok) => { syncToggleUI(); return ok; }),
        stop: () => { Jingle.stop(); syncToggleUI(); },
        evaluate
    };

    (window.ALEAF_CONTENT_READY || Promise.resolve())
        .then(init)
        .catch((error) => warn('init failed:', error && error.message));
})();
