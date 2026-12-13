// ==UserScript==
// @name         Twitch Drop Keeper
// @namespace    twitch-drop-keeper
// @version      1.1.2
// @description  Keeps one Twitch tab mining drops in the background: claims them, switches channels when a stream ends or stalls, watches a list of games for new drop campaigns.
// @match        https://www.twitch.tv/*
// @match        https://twitch.tv/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_notification
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_download
// @grant        GM_addElement
// @grant        GM_info
// @grant        GM_getTab
// @grant        GM_saveTab
// @grant        GM_audio
// @license      MIT
// ==/UserScript==

// Built by dev/build_public.py from the development loader (tdk-loader.user.js) and body (tdk.js). Do not edit the
// built file: edit the sources and build again.
//
// Two layers:
// - This wrapper runs in Tampermonkey's sandbox. It owns the GM_* APIs and passes a few of them to the page over one
//   random DOM event name (the "bridge").
// - BODY runs in the page itself (injected with GM_addElement, which works under Twitch's CSP), because it has to see
//   Twitch's own network traffic (fetch, WebSocket) and its video player. It talks to the wrapper only through the bridge.
(function () {
  'use strict';
  const TOP = window === window.top;
  // Twitch's own iframes: do nothing. Only our hidden work iframes (window.name tdk-*) get the body.
  if (!TOP && !/^tdk-/.test(window.name || '')) return;
  const V = '1.1.2';

  // ---- bridge ----
  const EV = 'tdk' + Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  const reply = (id, ok, result) => {
    try { document.dispatchEvent(new CustomEvent(EV + 'r', { detail: JSON.stringify({ id, ok, result }) })); } catch (e) { /* ignore */ }
  };
  const isKey = k => typeof k === 'string' && k.startsWith('tdk.');
  const menus = {};
  const ops = {
    get: ([k, d]) => isKey(k) ? GM_getValue(k, d) : Promise.reject('key'),
    set: ([k, v]) => { if (!isKey(k)) throw 'key'; GM_setValue(k, v); return true; },
    del: ([k]) => { if (!isKey(k)) throw 'key'; GM_deleteValue(k); return true; },
    list: () => GM_listValues().filter(isKey),
    notify: ([title, text]) => { GM_notification({ title: title || 'Twitch Drop Keeper', text: String(text || ''), silent: false, timeout: 0 }); return true; },
    xhr: () => Promise.reject('public'), // the public build talks to no server
    menu: ([id, name]) => {
      if (!TOP) throw 'frame';
      if (menus[id]) { try { GM_unregisterMenuCommand(menus[id]); } catch (e) { /* ignore */ } }
      menus[id] = GM_registerMenuCommand(name, () => reply('menu', true, id));
      return true;
    },
    tab: () => new Promise(res => GM_getTab(t => {
      if (!t.tdkId) { t.tdkId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); GM_saveTab(t); }
      res(t.tdkId);
    })),
    download: ([name, text]) => { GM_download({ url: 'data:application/json;charset=utf-8,' + encodeURIComponent(text), name, saveAs: false }); return true; },
    loaderLog: () => [],
    started: () => true,
    healthy: () => true,
    // tab-level mute, the same as the tab's own mute button. Unmute only a mute an extension set, never the user's own.
    audio: ([mute]) => new Promise((res, rej) => {
      if (!TOP) return rej('frame');
      if (typeof GM_audio === 'undefined' || !GM_audio.getState) return rej('no-gm-audio');
      const to = setTimeout(() => rej('audio-timeout'), 5000);
      const fin = v => { clearTimeout(to); res(v); };
      GM_audio.getState(s => {
        s = s || {};
        if (mute) {
          if (s.isMuted) return fin({ did: 'already', reason: s.muteReason });
          GM_audio.setMute({ isMuted: true }, () => GM_audio.getState(s2 => fin({ did: 'muted', isMuted: !!(s2 && s2.isMuted), reason: s2 && s2.muteReason })));
        } else if (s.isMuted && s.muteReason === 'extension') GM_audio.setMute({ isMuted: false }, () => fin({ did: 'unmuted' }));
        else fin({ did: 'kept', isMuted: !!s.isMuted, reason: s.muteReason });
      });
    }),
    version: () => ({ running: V, latest: V, good: V, lv: V }),
  };
  document.addEventListener(EV, ev => {
    let m;
    try { m = JSON.parse(ev.detail); } catch (e) { return; }
    if (!m || typeof m.op !== 'string' || !ops.hasOwnProperty(m.op)) return reply(m && m.id, false, 'op');
    Promise.resolve().then(() => ops[m.op](m.args || [])).then(r => reply(m.id, true, r), e => reply(m.id, false, String(e)));
  });

  // ---- inject the body into the page ----
  const boot = { ev: EV, v: V, lv: V, top: TOP, pub: true };
  GM_addElement('script', { textContent: '(' + BODY.toString() + ')(' + JSON.stringify(boot) + ');' });

  // ======================================================================================================
  // BODY (from tdk.js). Runs in the page, not here: only its source text is used above (a function declaration, so it
  // is hoisted and can be read before this point).
  // ======================================================================================================
// Twitch Drop Keeper body (plan 4.1/4.2). Runs in the page realm, injected by the loader
// (or by the Playwright stand-in before install). Called as (BOOT) with
// BOOT = {ev, v, lv, top, pub}. Talks to the loader only through the random event BOOT.ev.
// pub: the public single-file build (dev/build_public.py): no local server, so no log upload, heartbeat or dev config.
function BODY(BOOT) {
  'use strict';
  const VERSION = BOOT.v || 'dev';
  const PUB = !!BOOT.pub;
  const TOP = window === window.top;
  const NAME = window.name || '';
  const ROLE = TOP ? 'top' : NAME.startsWith('tdk-scan') ? 'scan' : NAME.startsWith('tdk-hop') ? 'hop' : NAME.startsWith('tdk-probe') ? 'probe' : NAME.startsWith('tdk-camps') ? 'camps' : 'other';
  if (ROLE === 'other') return;

  // ---------- native references (page may replace these later) ----------
  const N = {
    fetch: window.fetch, WS: window.WebSocket, CE: window.CustomEvent,
    dispatch: EventTarget.prototype.dispatchEvent, on: EventTarget.prototype.addEventListener,
    setTimeout: window.setTimeout.bind(window), setInterval: window.setInterval.bind(window), clearTimeout: window.clearTimeout.bind(window),
    parse: JSON.parse, str: JSON.stringify, now: Date.now,
  };
  const now = () => N.now();
  const sleep = ms => new Promise(r => N.setTimeout(r, ms));
  const MIN = 60000;
  // UI language follows Twitch's own (html lang), else the browser: Chinese -> Traditional Chinese, anything else -> English
  const ZH = () => /^zh/i.test((document.documentElement && document.documentElement.lang) || navigator.language || '');
  const t = (zh, en) => (ZH() ? zh : en);
  const isAnom = s => /^(異常：|Problem: )/.test(String(s || ''));

  // ---------- bridge client ----------
  let reqId = 0;
  const pending = new Map();
  const handlers = { menu: null, update: null };
  N.on.call(document, BOOT.ev + 'r', ev => {
    let m; try { m = N.parse(ev.detail); } catch (e) { return; }
    if (m.id === 'menu') return handlers.menu && safe('menu', () => handlers.menu(m.result));
    // the loader's update check can finish before boot registers the handler (2026-11-26 18:36: the miner kept the old
    // version and, since GM.version() already said latest, never noticed): keep it for the handler
    if (m.id === 'update') return handlers.update ? safe('update', () => handlers.update(m.result)) : (handlers.early = m.result);
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id); m.ok ? p.res(m.result) : p.rej(m.result);
  });
  const call = (op, ...args) => new Promise((res, rej) => {
    const id = ++reqId; pending.set(id, { res, rej });
    N.dispatch.call(document, new N.CE(BOOT.ev, { detail: N.str({ id, op, args }) }));
    N.setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej('bridge-timeout:' + op); } }, 20000);
  });
  const GM = {
    get: (k, d) => call('get', k, d), set: (k, v) => call('set', k, v), del: k => call('del', k), list: () => call('list'),
    notify: (title, text) => call('notify', title, text), xhr: o => call('xhr', o), menu: (id, name) => call('menu', id, name),
    tab: () => call('tab'), download: (name, text) => call('download', name, text), loaderLog: () => call('loaderLog'),
    started: () => call('started', VERSION), healthy: () => call('healthy', VERSION), version: () => call('version'),
    audio: mute => call('audio', mute), // loader 1.0.2+; older loaders answer 'op' (comment touched 11/26 11:22 to reload the miner)
  };
  const SRV = ''; // public build: no server (BOOT.pub)

  // ---------- log ----------
  const LOG = []; let unsent = []; let sending = null; const errCount = {}; let logPruned = false;
  let tabId = null;
  function log(ev, o) {
    const r = Object.assign({ t: now(), ev, v: VERSION, role: ROLE, tab: tabId }, o || {});
    LOG.push(r); if (LOG.length > 2000) LOG.splice(0, 500);
    if (!PUB) { unsent.push(r); if (unsent.length > 3000) unsent.splice(0, 1000); }
    return r;
  }
  function logErr(kind, e, o) {
    const k = kind + '|' + Math.floor(now() / 3600000);
    errCount[k] = (errCount[k] || 0) + 1;
    if (errCount[k] > 20) return;
    log('error', Object.assign({ kind, msg: String(e && e.message || e).slice(0, 300), stack: String(e && e.stack || '').slice(0, 1500), n: errCount[k] }, o || {}));
  }
  function safe(kind, f) { try { return f(); } catch (e) { logErr(kind, e); } }
  async function flush() {
    if (ROLE !== 'top' || !tabId) return;
    try {
      let arr = LOG.slice(-2000);
      while (arr.length > 50 && N.str(arr).length > 500000) arr = arr.slice(Math.floor(arr.length / 4));
      await GM.set('tdk.log.' + tabId, arr);
      // keep only the last 5 tabs' logs (plan; tab ids change on most navigations, so they piled up: review 2026-11-25)
      if (!logPruned) {
        const idx = ((await GM.get('tdk.logidx', [])) || []).filter(x => x !== tabId); idx.push(tabId);
        const keep = idx.slice(-5); await GM.set('tdk.logidx', keep);
        for (const k of await GM.list()) if (k.startsWith('tdk.log.') && !keep.includes(k.slice(8)) && k.slice(8) !== S.tab) await GM.del(k);
        logPruned = true;
      }
    } catch (e) { /* storage failure must not stop the tick */ }
    // one send at a time: two overlapping flushes (tick + reload) sent the same batch twice (2026-11-25)
    if (!unsent.length) return;
    if (sending) return sending;
    const batch = unsent.slice(0, 500);
    sending = (async () => {
      try {
        const r = await GM.xhr({ method: 'POST', url: SRV + '/log', data: N.str(batch), headers: { 'Content-Type': 'application/json' }, timeout: 8000 });
        if (r && r.status === 200) unsent = unsent.slice(batch.length);
      } catch (e) { /* server off: keep for later */ }
    })();
    const mine = sending;
    try { await Promise.race([mine, new Promise(r => N.setTimeout(r, 15000))]); } finally { if (sending === mine) sending = null; }
  }

  // ---------- event bus ----------
  const bus = {};
  const on = (n, f) => (bus[n] = bus[n] || []).push(f);
  const emit = (n, d) => (bus[n] || []).forEach(f => safe('bus:' + n, () => f(d)));

  // ---------- hooks (mining tab and work iframes only) ----------
  const WANT = /^(Inventory|ViewerDropsDashboard|DropCampaignDetails|DirectoryPage_Game|DropsChannelCategory|WithIsStreamLiveQuery|DropsPage_ClaimDropRewards|DropChannelCampaignsProgress|ChannelDropsCampaigns|StreamMetadata|UseLive|ChannelShell)$/;
  // real visibility, read through the native getter (the page sees our override)
  const nativeHidden = (() => { const d = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden'); return () => d && d.get ? d.get.call(document) : document.hidden; })();
  let hooked = false;
  const live_ci = []; // probe iframes: per gql request, did it carry a Client-Integrity header (experiment X5)
  function overrideVisibility() {
    // Twitch's player does not load a new stream while the page is hidden (raid / reload in a
    // background tab stays at currentTime 0). The video really plays; we only stop Twitch from
    // waiting for visibility. Measured 2026-11-24 (実測紀錄 E6/raid).
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(document, 'webkitHidden', { configurable: true, get: () => false });
      Object.defineProperty(document, 'webkitVisibilityState', { configurable: true, get: () => 'visible' });
    } catch (e) { logErr('visibility', e); }
  }
  function installHooks() {
    if (hooked) return; hooked = true;
    overrideVisibility();
    const nf = N.fetch;
    window.fetch = function (input, init) {
      const p = nf.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        // experiment X5 (research/調查-同遊戲多組掉寶與新活動偵測.md): does the integrity request run, and what does it answer?
        if (ROLE === 'probe' && url.indexOf('/integrity') >= 0) p.then(r => emit('probe-net', { op: 'integrity', status: r.status }), e => emit('probe-net', { op: 'integrity', err: String(e).slice(0, 80) }));
        if (ROLE === 'probe' && url.indexOf('gql.twitch.tv/gql') >= 0) {
          const h = init && init.headers; let ci = null;
          try { ci = h ? !!(typeof h.get === 'function' ? h.get('Client-Integrity') : (h['Client-Integrity'] || h['client-integrity'])) : false; } catch (e) { /* ignore */ }
          live_ci.push(ci);
        }
        if (url.indexOf('gql.twitch.tv/gql') >= 0) {
          let names = [];
          const b = init && init.body;
          if (typeof b === 'string' && b.length < 200000) { const j = N.parse(b); names = (Array.isArray(j) ? j : [j]).map(o => (o && o.operationName) || '?'); }
          if (names.some(n => WANT.test(n)) || ROLE === 'probe') {
            p.then(r => {
              if (!r.ok) return logErr('gql-http', 'HTTP ' + r.status, { ops: names.join(',') });
              r.clone().text().then(txt => {
                if (txt.length > 3000000) return;
                const j = N.parse(txt);
                (Array.isArray(j) ? j : [j]).forEach((o, i) => {
                  const n = names[i]; if (!WANT.test(n) && ROLE !== 'probe') return;
                  if (o && o.errors) log('gql-errors', { op: n, errors: N.str(o.errors).slice(0, 400) });
                  emit('gql', { op: n, body: o });
                });
              }).catch(e => logErr('gql-read', e));
            }, () => {});
          }
        }
      } catch (e) { logErr('fetch-hook', e); }
      return p;
    };
    const NWS = N.WS;
    class W extends NWS {
      constructor(u, p) {
        super(u, p);
        try {
          if (String(u).indexOf('hermes.twitch.tv') >= 0) {
            N.on.call(this, 'message', ev => safe('ws-msg', () => onHermes(ev.data)));
            N.on.call(this, 'close', ev => log('ws-close', { code: ev.code }));
          }
        } catch (e) { logErr('ws-hook', e); }
      }
    }
    window.WebSocket = W;
  }
  const seenTypes = {};
  function onHermes(d) {
    if (typeof d !== 'string' || d.indexOf('"notification"') < 0) return;
    const o = N.parse(d);
    const ps = o.notification && o.notification.pubsub;
    if (typeof ps !== 'string') return;
    const m = N.parse(ps);
    if (/drop|claim|stream|raid/i.test(m.type || '') && (seenTypes[m.type] = (seenTypes[m.type] || 0) + 1) <= 2) log('pubsub-sample', { type: m.type, raw: ps.slice(0, 600) });
    emit('pubsub', m);
  }

  // ---------- small DOM helpers ----------
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const mainVideo = () => $('[data-a-target="video-player"] video') || $('video');
  const RESERVED = /^(directory|drops|settings|videos|search|downloads|turbo|subscriptions|wallet|inventory|friends|messages|p|store|jobs|login|signup|u|prime|bits|following|popout|moderator|broadcast|clips|collections)$/;
  function channelFromUrl() {
    const seg = location.pathname.split('/').filter(Boolean);
    if (seg.length !== 1 || RESERVED.test(seg[0].toLowerCase())) return null;
    return seg[0].toLowerCase();
  }
  // >>> navguard
  // pages where the mining tab installs its hooks at document start (channel, /drops...). A reload re-runs that test on
  // the same URL, so reloading for missing hooks only helps where this is true (2026-12-13 14:12: on a category page it
  // reloaded 124 times in 100 s)
  const hookPage = (path, chan) => !!chan || String(path || '').startsWith('/drops');
  const hookReload = (miner, hooked, path, chan) => !!miner && !hooked && hookPage(path, chan);
  // last-resort brake on the tab's own reloads and page changes: at most NAV_MAX in NAV_WIN, then none for NAV_STOP.
  // Normal use: at most 5 boots of one tab in 2 min (dev/live.log 11-24..12-12, user reloads included)
  // NAV_STOP 10 min (user 2026-12-13, was 30): a real loop costs 5 loads per 10 min either way; a false trip costs less mining
  const NAV_MAX = 5, NAV_WIN = 2 * 60000, NAV_STOP = 10 * 60000;
  function navGuard(rec, at) {
    const r = rec && typeof rec === 'object' ? rec : {};
    if (r.stopUntil && at < r.stopUntil) return { ok: false, tripped: false, rec: r };
    const ts = (Array.isArray(r.ts) ? r.ts : []).filter(x => at - x < NAV_WIN && x <= at);
    if (ts.length >= NAV_MAX) return { ok: false, tripped: true, rec: { ts: [], stopUntil: at + NAV_STOP } };
    ts.push(at);
    return { ok: true, tripped: false, rec: { ts, stopUntil: 0 } };
  }
  // <<< navguard
  // >>> bootrole
  // who this tab is at boot, from the tab's hint (sessionStorage tdk.mine), the lock and whether a job is running.
  // own-lock (2026-12-13 14:29): startMining writes the lock first and the state and the hint only after its 5 s check;
  // an F5 inside that window left lock and hint with different tokens and the mining tab came back passive. A fresh lock
  // with this tab's id was written by this tab, so it is still the miner and adopts the lock's token.
  function bootRole(hint, l, tab, mining, navAgo, at) {
    if (!l || !mining) return hint ? 'drop-hint' : 'none';
    const fresh = at - l.hb < 3 * 60000;
    if (hint && l.token === hint) {
      if (l.tab === tab) return 'miner';
      if (!fresh) return 'restored-tab';
      if (navAgo != null && navAgo < 30000) return 'tab-id-changed';
      return 'duplicate';
    }
    if (l.tab === tab && fresh) return 'own-lock';
    return hint ? 'drop-hint' : 'none';
  }
  // <<< bootrole
  const urlParam = k => new URLSearchParams(location.search).get(k);
  const slugify = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/['’:]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  // does a campaign need an account link? (user 2026-11-28; plan T2 in chzzk-drop-keeper/計劃-對齊Twitch版.md) The Twitch
  // Gaming badge campaigns have the Twitch home page as their link URL and isAccountConnected false: nothing to link there.
  // Empty or the home page (twitch.tv / www.twitch.tv, path empty or "/") = no link needed; any other path or host = needed;
  // an unreadable URL = not needed (never warn on data we cannot read). Pure: dev/test_link.js runs it.
  // >>> linkneed
  function linkNeeded(url) {
    if (!url) return false;
    let u; try { u = new URL(String(url)); } catch (e) { return false; }
    return !(/^(www\.)?twitch\.tv$/i.test(u.hostname) && (u.pathname === '' || u.pathname === '/'));
  }
  // a link is needed and not made: only these are warned about and count as "nothing to mine". needLink missing (a catalog
  // stored by an older body) is never counted
  const mustLink = c => !!c && c.connected === false && c.needLink === true;
  // <<< linkneed

  // ================= work iframes (scan / hop) =================
  if (ROLE !== 'top') {
    installHooks();
    const post = (kind, data) => { try { parent.postMessage({ tdk: 1, v: VERSION, name: NAME, kind, data }, location.origin); } catch (e) { /* ignore */ } };
    // never touch volume; only pause any video that starts (inventory/campaign/directory pages should have none)
    N.setInterval(() => safe('iframe-video', () => $$('video').forEach(v => { if (!v.paused) v.pause(); })), 2000);
    const claimMode = NAME.indexOf('-claim') >= 0;
    let claimResolve = null;
    on('gql', g => {
      if (ROLE === 'scan' && g.op === 'Inventory') { post('inventory', g.body); if (claimMode) N.setTimeout(() => safe('claim-run', runClaims), 2500); else post('done', null); }
      if (ROLE === 'scan' && g.op === 'DropsPage_ClaimDropRewards') { const p = g.body && g.body.data && g.body.data.claimDropRewards; post('claim-result', { ok: !!p && !p.error && !(g.body.errors), status: p && p.status, error: p && p.error, gqlErrors: g.body.errors ? N.str(g.body.errors).slice(0, 300) : null, dropId: p && p.dropType && p.dropType.id, campaignId: p && p.dropType && p.dropType.campaign && p.dropType.campaign.id }); if (claimResolve) { claimResolve(); claimResolve = null; } }
      if (ROLE === 'hop' && g.op === 'DirectoryPage_Game') { post('directory', g.body); post('done', null); }
      // campaign catalog (plan 12.2): the list of all campaigns, and the details (channel list) of entries the parent opens
      if (ROLE === 'camps' && g.op === 'ViewerDropsDashboard') {
        const b = g.body || {}, cu = (b.data || {}).currentUser, dc = cu && cu.dropCampaigns, cs = dc || [];
        // what came back when the list is empty (2026-12-12: 0 campaigns every time since 11-29, and iframe logs never reach
        // the server, so a gql error here was invisible)
        const shape = { n: cs.length, errors: b.errors ? N.str(b.errors).slice(0, 300) : null, dataKeys: b.data ? Object.keys(b.data).slice(0, 6) : null,
          cuKeys: cu ? Object.keys(cu).slice(0, 8) : (cu === null ? 'null' : null), dc: dc === null ? 'null' : Array.isArray(dc) ? 'array' : typeof dc, size: N.str(b).length };
        post('dash-shape', shape);
        post('dash', cs.map(c => ({ id: c.id, name: c.name, owner: c.owner && c.owner.name, game: c.game ? { id: c.game.id, name: c.game.displayName } : null, status: c.status, endAt: c.endAt, connected: c.self ? c.self.isAccountConnected : null, needLink: linkNeeded(c.accountLinkURL), watch: (c.timeBasedDrops || []).some(t => t.requiredMinutesWatched > 0 && !t.requiredSubs) })));
      }
      if (ROLE === 'camps' && g.op === 'DropCampaignDetails') {
        const dc = ((((g.body || {}).data || {}).user) || {}).dropCampaign || {}, a = dc.allow || null;
        post('detail', { id: dc.id, game: dc.game && dc.game.id, keys: a ? Object.keys(a) : null, en: a ? a.isEnabled : null,
          ch: a && Array.isArray(a.channels) ? a.channels.map(x => ({ id: String(x.id), login: String(x.name || x.login || x.displayName || '').toLowerCase() })) : null });
      }
      // experiment (plan 12.2): which gql operations does this page run inside our iframe, and do they fail?
      if (ROLE === 'probe') {
        const b = g.body || {}, s = N.str(b), d = b.data || {};
        const camps = g.op === 'ChannelDropsCampaigns' && Array.isArray(d.channelDropCampaigns) ? d.channelDropCampaigns.map(c => ({ id: c.id, game: c.game && c.game.id, brand: c.brandName })) : undefined;
        post('op', { op: g.op, err: b.errors ? N.str(b.errors).slice(0, 200) : null, keys: b.data ? Object.keys(b.data).slice(0, 5) : null, size: s.length, hasAllow: s.indexOf('"allow"') >= 0, camps });
      }
    });
    if (ROLE === 'probe') {
      on('probe-net', d => post('op', d));
      // experiment X3b: on the campaigns page, open a few campaign entries; does that load per-campaign details (allow list)?
      if (NAME.indexOf('-click') >= 0) on('gql', g => {
        if (g.op !== 'ViewerDropsDashboard' || live_ci.clicked) return; live_ci.clicked = true;
        N.setTimeout(() => safe('probe-click', () => {
          const all = $$('main [aria-expanded="false"]');
          post('op', { op: 'click-targets', n: all.length, sample: all.slice(0, 3).map(e => (e.textContent || '').trim().slice(0, 40)) });
          all.slice(0, 3).forEach((e, i) => N.setTimeout(() => safe('probe-click1', () => e.click()), i * 3000));
        }), 4000);
      });
      N.setTimeout(() => { post('op', { op: 'ci-summary', withCI: live_ci.filter(x => x === true).length, without: live_ci.filter(x => x === false).length }); post('done', null); }, 40000);
    }
    async function runClaims() {
      for (let i = 0; i < 30; i++) {
        const b = $$('button').find(x => /立即[領领]取|Claim Now/i.test(x.textContent || '') && !x.disabled);
        if (!b) break;
        const waited = new Promise(r => { claimResolve = r; N.setTimeout(r, 8000); });
        b.click();
        await waited; await sleep(4000);
      }
      post('done', null);
    }
    return;
  }

  // ================= top frame =================
  const S = {};          // persisted mining state  (tdk.state)
  let settings = { dev: false, watch: [], recent: [] }; // watch: [{id, name, slug}] in rank order (plan 12)
  let DEV = false; // set at boot from the dev server, never stored
  // test thresholds count only in dev mode: left-over values must not change normal use (review 2026-11-25)
  const dv = k => (settings.dev || DEV) ? S[k] : undefined;
  let miner = false;     // this tab is the mining tab
  const hint = (() => { try { return sessionStorage.getItem('tdk.mine'); } catch (e) { return null; } })();
  // when this tab last left a page; a copied tab carries an old value (2026-11-25: tab id changed on a hop)
  const navAt = (() => { try { return +sessionStorage.getItem('tdk.navAt') || 0; } catch (e) { return 0; } })();
  if (hint && hookPage(location.pathname, channelFromUrl())) installHooks();

  // live (not persisted) observations
  const live = {
    chId: null, chGame: null, chGameName: null, streamLive: null, streamDownAt: 0,
    lastProg: 0, lastProgMin: null, otherProg: 0, otherProgCh: null, claimAvail: 0,
    vidT: -1, vidTAt: 0, lastTick: 0, maxGap: 0, hiddenSince: nativeHidden() ? now() : 0,
    playClickAt: 0, pausedTicks: 0, job: null, jobQ: [], scanTimeouts: 0, lastScan: 0,
    chanProg: null, inv: null, invAt: 0, startedAt: now(), healthySent: false, errorsAtStart: 0,
    landedAt: 0, notified: {}, updateWaiting: false, summaryAt: now(), visFlips: 0,
  };
  N.on.call(document, 'visibilitychange', () => { live.visFlips++; live.hiddenSince = nativeHidden() ? now() : 0; });
  // diagnostics (2026-11-25, 111-minute stall unexplained): did the browser freeze this page?
  N.on.call(document, 'freeze', () => { live.frozenAt = now(); const v = document.querySelector('video'); live.frozenVid = v ? { paused: v.paused, muted: v.muted, vol: +v.volume.toFixed(2), t: Math.round(v.currentTime), rs: v.readyState } : null; try { sessionStorage.setItem('tdk.frozenAt', String(live.frozenAt)); } catch (e) { /* ignore */ } });
  N.on.call(document, 'resume', () => { const ff = live.frozenAt ? now() - live.frozenAt : null; log('resume', { frozenFor: ff, hidden: nativeHidden(), atFreeze: live.frozenVid || null, hiddenFor: live.hiddenSince ? now() - live.hiddenSince : 0 }); live.frozenAt = 0; live.resumedAt = now(); if (miner && ff > 3 * MIN) notify(t('異常：挖寶分頁被瀏覽器凍結了 ' + Math.round(ff / MIN) + ' 分鐘（網頁鎖應該擋住這件事），現在恢復了', 'Problem: the mining tab was frozen by the browser for ' + Math.round(ff / MIN) + ' min (the web lock should prevent this); it is back now'), 'frozen'); });
  N.on.call(window, 'pagehide', () => { try { if (sessionStorage.getItem('tdk.mine')) sessionStorage.setItem('tdk.navAt', String(now())); } catch (e) { /* ignore */ } });
  // real user input (trusted events only) tells a manual channel change from Twitch carrying us away
  ['pointerdown', 'keydown'].forEach(n => N.on.call(window, n, ev => { if (ev.isTrusted) live.userInputAt = now(); }, true));
  // note at the moment the channel in the URL changes whether a person had just acted; the tick runs only once a
  // minute, too late to tell a click from a raid (2026-11-25: a click was logged as a raid)
  N.setInterval(() => { const l = channelFromUrl(); if (l && l !== live.navLogin) { live.navLogin = l; live.navInput = !!(live.userInputAt && now() - live.userInputAt < 15000); } }, 2000);

  // per-channel facts by channel id, filled from Twitch's own responses (raid = in-page navigation,
  // so DropsChannelCategory is not refetched; StreamMetadata / UseLive / ChannelShell are)
  const chans = {};   // id -> {login, live, gameId, gameName, slug, drops, at}
  const byLogin = l => Object.values(chans).find(c => c.login === l) || null;
  const ch = id => (chans[id] = chans[id] || { id });
  const cur = () => byLogin(channelFromUrl());
  on('gql', g => {
    const d = g.body && g.body.data;
    if (!d) return;
    if (g.op === 'UseLive' && d.user && d.user.login) { const c = ch(d.user.id); c.login = d.user.login.toLowerCase(); c.live = !!d.user.stream; c.at = now(); }
    if (g.op === 'ChannelShell' && d.userOrError && d.userOrError.login) { const c = ch(d.userOrError.id); c.login = d.userOrError.login.toLowerCase(); c.live = !!d.userOrError.stream; c.at = now(); }
    if (g.op === 'StreamMetadata' && d.user && d.user.id) {
      const c = ch(d.user.id); const s = d.user.stream; c.live = !!s && s.type === 'live'; c.at = now();
      if (s && s.game) { c.gameId = s.game.id; c.gameName = s.game.name; c.slug = s.game.slug; }
    }
    if (g.op === 'DropsChannelCategory' && d.user) { const c = ch(d.user.id); const gm = d.user.broadcastSettings && d.user.broadcastSettings.game; if (gm) { c.gameId = gm.id; c.gameName = gm.displayName; } }
    if (g.op === 'WithIsStreamLiveQuery' && d.user) { const c = ch(d.user.id); c.live = !!d.user.stream; c.at = now(); }
    if (g.op === 'ChannelDropsCampaigns') {
      // no channel id in this response: attribute to the channel in the URL
      const c = cur(); const list = d.channelDropCampaigns;
      const info = { drops: !!(list && list.length), dropGames: (list || []).map(x => x.game && x.game.id).filter(Boolean) };
      if (c) Object.assign(c, info); else live.pendingDrops = Object.assign({ login: channelFromUrl() }, info);
    }
    if (g.op === 'Inventory') { live.inv = g.body; live.invAt = now(); }
    if (g.op === 'DropChannelCampaignsProgress' && !g.body.errors && 'channelDropCampaignsProgress' in d) {
      // first one after a page load often fails the integrity check; later refetches succeed
      live.chanProg = { login: channelFromUrl(), at: now(), list: d.channelDropCampaignsProgress || [] };
    }
    // keep the convenience fields for the current channel
    const c = cur();
    if (c) {
      if (live.pendingDrops && live.pendingDrops.login === c.login) { c.drops = live.pendingDrops.drops; c.dropGames = live.pendingDrops.dropGames; live.pendingDrops = null; }
      live.chId = c.id; live.chGame = c.gameId || null; live.chGameName = c.gameName || null; live.streamLive = c.live === undefined ? null : c.live;
      if (c.live === false) live.streamDownAt = live.streamDownAt || now();
    }
  });
  on('pubsub', m => {
    const d = m.data || {};
    if (m.type === 'drop-progress') {
      // only target-game drops count (channels also run creator badge campaigns with their own progress)
      const ids = targetDropIds();
      if (ids.size && !ids.has(d.drop_id)) { if (live.chId && String(d.channel_id) !== String(live.chId)) { live.otherProg = now(); live.otherProgCh = d.channel_id; } return; }
      if (live.chId && String(d.channel_id) === String(live.chId)) { live.lastProg = now(); live.lastProgMin = d.current_progress_min; if (d.current_progress_min >= d.required_progress_min) live.claimAvail = now(); }
      else { live.otherProg = now(); live.otherProgCh = d.channel_id; }
    }
    // ('claim-available' is the channel-points bonus chest, not a drop: live.log 2026-11-25 20:01)
    if (m.type === 'drop-claim') live.claimAvail = now();
    if (m.type === 'stream-down') live.streamDownAt = now();
    if (m.type === 'stream-up') live.streamDownAt = 0;
  });

  function targetDropIds() {
    const s = new Set();
    if (!S.gameId) return s;
    targetCampaigns(live.inv).filter(c => c.game && c.game.id === S.gameId).forEach(c => (c.timeBasedDrops || []).forEach(t => s.add(t.id)));
    return s;
  }

  // ---------- persisted state helpers ----------
  async function loadState() { Object.keys(S).forEach(k => delete S[k]); Object.assign(S, (await GM.get('tdk.state', null)) || {}); }
  async function saveState() { await GM.set('tdk.state', S); }
  async function setHint(v) { try { v ? sessionStorage.setItem('tdk.mine', v) : sessionStorage.removeItem('tdk.mine'); } catch (e) { /* ignore */ } }
  // choice A (user 2026-11-26): a browser notification only for anomalies (text starts with "異常：") and for things the
  // user must act on or just asked for (alert true); everything else only shows in the Tampermonkey menu (recent messages).
  // Since 2026-11-28 also (alert true): a new drops campaign the watcher found itself (seriesCheck), so in-game rewards
  // with a claim deadline do not go unnoticed
  // the same keyed notice at most once per 6 h, also across page loads (2026-12-12: a paused tab reloaded every 3 min and
  // the in-page record started empty each time, so "paused in the background" popped 3 times). Pure: dev/test_notedupe.js
  // >>> notedupe
  const NOTE_TTL = 6 * 3600000;
  const noteSeen = (map, key, at) => !!(map && map[key] && at - map[key] < NOTE_TTL);
  // merge records (newest per key wins), drop the expired ones
  function noteMerge(a, b, at) {
    const m = {};
    for (const src of [a || {}, b || {}]) for (const k of Object.keys(src)) if (at - src[k] < NOTE_TTL && !(m[k] >= src[k])) m[k] = src[k];
    return m;
  }
  // <<< notedupe
  const notify = (text, key, alert, keep = true) => {
    if (key) {
      const at = now();
      if (noteSeen(live.notified, key, at)) return;
      live.notified = noteMerge(live.notified, { [key]: at }, at);
      // written at once (no read first): a reload right after this call must still find it
      GM.set('tdk.notified', live.notified).catch(e => logErr('notified', e));
    }
    const loud = !!alert || isAnom(text);
    log('notify', { text, loud });
    if (loud) GM.notify('Twitch Drop Keeper', text).catch(e => logErr('notify', e));
    if (keep) (async () => { const m = ((await GM.get('tdk.msgs', [])) || []).concat([{ t: now(), text, loud }]).slice(-10); await GM.set('tdk.msgs', m); refreshMenu(); })().catch(e => logErr('msgs', e));
  };

  // ---------- lock ----------
  async function takeLock(token) {
    await GM.set('tdk.lock', { tab: tabId, token, hb: now() });
    await sleep(5000);
    const l = await GM.get('tdk.lock', null);
    return !!l && l.tab === tabId && l.token === token;
  }
  async function heartbeat() {
    const l = await GM.get('tdk.lock', null);
    if (!l || l.tab !== tabId || l.token !== S.token) { log('lock-lost', { holder: l && l.tab }); await becomePassive('lock-lost'); return false; }
    l.hb = now(); await GM.set('tdk.lock', l); return true;
  }

  // every reload or page change this tab makes by itself goes through here (url null = reload); navGuard brakes a loop.
  // false = held back: the caller just carries on in this page
  async function selfNav(url, why) {
    let rec = null; try { rec = JSON.parse(sessionStorage.getItem('tdk.selfNav') || 'null'); } catch (e) { /* none */ }
    const g = navGuard(rec, now());
    try { sessionStorage.setItem('tdk.selfNav', JSON.stringify(g.rec)); } catch (e) { /* ignore */ }
    if (!g.ok) {
      log(g.tripped ? 'nav-loop' : 'nav-blocked', { why, to: url == null ? 'reload' : String(url).slice(0, 60), path: location.pathname.slice(0, 60), until: g.rec.stopUntil || null });
      if (g.tripped) notify(t('異常：挖寶分頁 2 分鐘內自己重新載入或換頁超過 ' + NAV_MAX + ' 次，看起來卡在循環；接下來 ' + NAV_STOP / 60000 + ' 分鐘不再自己換頁', 'Problem: the mining tab reloaded or changed pages by itself more than ' + NAV_MAX + ' times in 2 minutes and looks stuck in a loop; it will not change pages by itself for the next ' + NAV_STOP / 60000 + ' minutes'), 'navloop');
      await flush(); return false;
    }
    await flush();
    if (url == null) location.reload(); else location.assign(url);
    return true;
  }

  // ---------- start / stop ----------
  async function startMining(how) {
    const login = channelFromUrl();
    await reloadSettings();
    // not on a channel page: with a watch list, start parked and let the watch check pick the game (plan 12.2)
    if (!login && !settings.watch.length) { notify(t('請在 Twitch 頻道頁開始挖寶，或先在「看守清單」加入遊戲', 'Open a Twitch channel page to start mining, or add a game to the Watch list first'), null, true); return; }
    const token = now().toString(36) + Math.random().toString(36).slice(2, 7);
    // sent before the lock changes: a reload during takeLock's 5 s check lost the menu click and the start (2026-12-13 14:29)
    log('start-try', { how, path: location.pathname.slice(0, 60), wasMiner: miner }); await flush();
    // a background tab taking over lost the race to another one: nothing for the user to know
    if (!(await takeLock(token))) { if (how === 'takeover' || how === 'auto-watch') { const l = await GM.get('tdk.lock', null); log('takeover-lost', { how, holder: l && l.tab }); return; } notify(t('開始失敗：另一個分頁搶到了挖寶鎖', 'Could not start: another tab took the mining lock'), null, true); return; }
    await loadState();
    // seriesQuiet: started on a channel page = the user chose this channel, so its first campaign batch is only recorded
    Object.assign(S, { mining: true, token, tab: tabId, channel: login || null, startedAt: now(), parked: !login, parkCheckAt: 0, watchAt: 0, watchRetry: false, origin: null, pendingNav: null, how, seriesQuiet: login || null,
      gameId: S.gameId || null, gameName: S.gameName || null, slug: S.slug || null, hops: S.hops || [], fails: S.fails || {}, failStreak: 0, capPauseUntil: 0, capHours: 0, noHop: false, accrued: 0,
      // a fresh start verifies from now: leftovers from the last run made it fail 15 s after start (2026-11-25)
      verifyPending: true, landedAt: now(), lastProgSeen: 0, offlineAt: 0, lastClaimAt: 0 });
    S.gameId = null; S.gameName = null; S.slug = null; S.doneCamps = S.doneCamps || {};
    await saveState(); await setHint(token);
    log('start', { how, login });
    notify(login ? t('開始挖寶：' + login, 'Mining started: ' + login) : t('開始看守清單：' + settings.watch.map(w => w.name).join('、'), 'Watching the list: ' + settings.watch.map(w => w.name).join(', ')), null, how === 'menu');
    await selfNav(login || location.pathname.startsWith('/drops/inventory') ? null : '/drops/inventory', 'start');
  }
  async function stopMining(reason, userStop) {
    log('stop', { reason, userStop: !!userStop });
    // only this tab stops itself (menu, dev, or its own tick); the loader lifts only a mute an extension set, never the user's
    await tabMute(false, 'stop');
    S.mining = false; S.parked = false; S.pendingNav = null; delete S.muteRun; await saveState(); alive(false);
    const l = await GM.get('tdk.lock', null); if (l && l.tab === tabId) await GM.del('tdk.lock');
    await setHint(null); miner = false;
    const anom = /上限|switch limit/i.test(reason || ''); notify(t((anom ? '異常：' : '') + '停止挖寶' + (reason ? '：' + reason : ''), (anom ? 'Problem: ' : '') + 'Mining stopped' + (reason ? ': ' + reason : '')), null, true); // always: the user asked, or must know mining stopped
    await flush();
  }
  // heartbeat to the local server's watchdog (user 2026-11-26, choice B): a discarded tab cannot warn anyone itself
  function alive(mining) {
    if (PUB) return;
    GM.xhr({ method: 'POST', url: SRV + '/alive', data: N.str({ mining, parked: !!S.parked, game: S.gameName || null, v: VERSION, t: now() }), headers: { 'Content-Type': 'application/json' }, timeout: 5000 }).catch(() => {});
  }
  async function becomePassive(reason) {
    miner = false; await setHint(null); log('passive', { reason });
    // mining moved to another tab (menu start there): stop this one playing on (review 2026-11-25)
    if (reason === 'lock-lost') { const v = mainVideo(); if (v && !v.paused) v.pause(); await tabMute(false, 'lock-lost'); }
  }
  // tab mute: on every landing (user 2026-11-28, replacing 11-25's "once per mining run"): a hop or reload while mining,
  // a raid carrying us, the user switching to a channel that qualifies. A user who unmutes is muted again on the next landing.
  async function tabMute(on, why) {
    try { const r = await GM.audio(on); log('tab-mute', Object.assign({ on, why }, r)); return r; }
    catch (e) { log('tab-mute-failed', { on, why, err: String(e).slice(0, 100) }); return null; }
  }

  // ---------- work iframe jobs ----------
  function runJob(kind, url, opt) {
    return new Promise(resolve => { live.jobQ.push({ kind, url, opt: opt || {}, resolve }); pumpJobs(); });
  }
  function pumpJobs() {
    if (live.job || !live.jobQ.length) return;
    const j = live.jobQ.shift(); live.job = j;
    const f = document.createElement('iframe');
    f.name = 'tdk-' + j.kind + (j.opt.claim ? '-claim' : '') + (j.opt.click ? '-click' : '') + '-' + VERSION + '-' + now().toString(36);
    f.src = j.url;
    f.setAttribute('aria-hidden', 'true'); f.tabIndex = -1;
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:900px;border:0;visibility:hidden;pointer-events:none';
    const res = { kind: j.kind, data: {}, claims: [], t0: now() };
    const finish = (status) => {
      if (live.job !== j) return;
      window.removeEventListener('message', onMsg);
      N.clearTimeout(timer); safe('iframe-remove', () => f.remove()); live.job = null;
      res.status = status; res.ms = now() - res.t0;
      j.resolve(res); N.setTimeout(pumpJobs, 0);
    };
    const onMsg = ev => {
      const m = ev.data; if (!m || m.tdk !== 1 || m.name !== f.name || ev.source !== f.contentWindow) return;
      // the miner must not mix versions (claims, scans): reload instead. Other tabs (watch panel, a tab becoming the
      // watcher) only read directory data, whose format is stable: use it (2026-11-26 15:19, an empty watch list)
      if (m.v !== VERSION) {
        // directory reads (hop) are safe across versions even in the miner: refusing them broke "add this game" every time
        // an update landed (2026-11-26 18:42); the miner still reloads soon for the new version
        if (miner && j.kind !== 'hop') { log('version-mismatch', { iframe: m.v }); live.updateWaiting = true; return finish('version-mismatch'); }
        if (miner) live.updateWaiting = true;
        if (!live.mismatchLogged) { live.mismatchLogged = true; log('version-mismatch-passive', { iframe: m.v }); }
      }
      if (j.opt.onMsg) { safe('job-msg', () => j.opt.onMsg(m, f, finish)); return; }
      if (m.kind === 'claim-result') res.claims.push(m.data);
      else if (m.kind === 'op') (res.ops = res.ops || []).push(m.data);
      else if (m.kind === 'done') finish('ok');
      else res.data[m.kind] = m.data;
    };
    window.addEventListener('message', onMsg);
    const timer = N.setTimeout(() => finish('timeout'), j.opt.timeout || (j.opt.claim ? 150000 : 60000));
    (document.body || document.documentElement).appendChild(f);
  }

  // ---------- scan (inventory + claims) ----------
  function targetCampaigns(inv) {
    const list = (inv && inv.data && inv.data.currentUser && inv.data.currentUser.inventory && inv.data.currentUser.inventory.dropCampaignsInProgress) || [];
    return list;
  }
  // >>> parkwake
  // "drops left to mine" for a game in the inventory's campaigns in progress: a drop not claimed, still short of its minutes,
  // in a campaign and drop that have not ended (plan 4.2: daily reset / new campaign started). Earned but unclaimed drops are
  // not counted: the park-check scan claims them. The old test (any unclaimed drop) also counted those and ended campaigns.
  function dropsLeft(camps, gameId, at) {
    const notEnded = x => !(x && x.endAt && Date.parse(x.endAt) <= at);
    return (camps || []).some(c => c && c.game && c.game.id === gameId && notEnded(c) &&
      (c.timeBasedDrops || []).some(d => d && d.self && !d.self.isClaimed && notEnded(d) && (d.self.currentMinutesWatched || 0) < (d.requiredMinutesWatched || 0)));
  }
  // parked, drops left: go back only when the directory shows somewhere to mine (2026-12-13 00:17-14:17: 15 hourly trips to
  // an offline channel). list null (directory unreadable) keeps the old behaviour: wake. cands = pickCands of the list, the
  // channels hop would accept (allow lists, failed channels), plus the channel we mined if it is among them
  function parkWake(left, list, cands) {
    if (!left) return { wake: false, why: 'nothing-left' };
    if (list == null) return { wake: true, why: 'dir-unknown' };
    return cands.length ? { wake: true, why: 'streams' } : { wake: false, why: 'no-streams' };
  }
  // <<< parkwake
  function claimable(inv) {
    return targetCampaigns(inv).some(c => (c.timeBasedDrops || []).some(t => t.self && !t.self.isClaimed && t.self.dropInstanceID && t.self.currentMinutesWatched >= t.requiredMinutesWatched));
  }
  async function scan(reason) {
    if (live.scanTimeouts >= 2) return fallbackScan(reason);
    live.lastScan = now();
    const first = await runJob('scan', '/drops/inventory', {});
    if (first.status === 'timeout') { live.scanTimeouts++; log('scan-timeout', { reason, n: live.scanTimeouts }); if (live.scanTimeouts >= 2) log('scan-fallback', {}); return; }
    if (first.status !== 'ok') return;
    live.scanTimeouts = 0;
    const inv = first.data.inventory; if (inv) { live.inv = inv; live.invAt = now(); }
    trackProgress(inv);
    // invMin: the target game's watched minutes from the inventory, a progress number that does not need drop-progress events
    // (2026-12-12: muted playback sent no events at all, and the inventory number was not in the log)
    log('scan', { reason, ms: first.ms, claimable: claimable(inv), invMin: S.invMin == null ? null : S.invMin });
    if (claimable(inv)) {
      const r = await runJob('scan', '/drops/inventory', { claim: true });
      r.claims.forEach(c => {
        log(c.ok ? 'claimed' : 'claim-failed', c);
        if (c.ok) { notify(t('領到掉寶', 'Drop claimed')); S.lastClaimAt = now(); return; }
        // a drop that keeps failing (e.g. game account not linked) would be retried forever in silence (review 2026-11-25)
        const f = S.claimFails = S.claimFails || {}; const k = c.dropId || '?'; f[k] = (f[k] || 0) + 1;
        if (f[k] === 3) notify(t('異常：有一個掉寶連續 3 次領不到，可能要先到遊戲官網連結 Twitch 帳號', 'Problem: a drop failed to claim 3 times in a row. You may need to link your Twitch account on the game website first'), 'claimfail-' + k);
      });
      if (r.data.inventory) { live.inv = r.data.inventory; live.invAt = now(); }
      if (!r.claims.length) log('claim-none', { status: r.status });
      // read inventory again so "done" decisions use post-claim state
      const after = await runJob('scan', '/drops/inventory', {});
      if (after.data.inventory) { live.inv = after.data.inventory; live.invAt = now(); }
    }
  }
  async function fallbackScan(reason) {
    // iframe route broken: navigate this tab to the inventory, claim there, come back
    log('fallback-scan', { reason });
    S.pendingNav = { to: S.channel, at: now(), reason: 'fallback-return' }; S.fallbackClaim = true; await saveState();
    await selfNav('/drops/inventory', 'fallback-scan');
  }

  // per-game accrual bookkeeping from inventory snapshots
  function trackProgress(inv) {
    if (!S.gameId || !inv) return;
    const mins = targetCampaigns(inv).filter(c => c.game && c.game.id === S.gameId).map(c => Math.max(0, ...(c.timeBasedDrops || []).map(t => (t.self && t.self.currentMinutesWatched) || 0)));
    const m = mins.length ? Math.max(...mins) : null;
    if (m !== null) { if (S.invMin != null && m > S.invMin) S.invProgAt = now(); if (S.invMin == null) S.invProgAt = now(); S.invMin = m; }
  }

  // ---------- "everything claimed" for the target game ----------
  // Source: the channel page's own DropChannelCampaignsProgress (top frame). The campaigns page
  // fails Twitch's integrity check inside our iframe (2026-11-25), so it is not used.
  // Done = the channel lists target-game campaigns and every reward group is CLAIMED, and the
  // inventory has no unclaimed target-game drop.
  function gameDone() {
    if ((settings.dev || DEV) && S.devDone === true) return { done: true, why: 'dev-forced' };
    if ((settings.dev || DEV) && S.devDashBad) return { done: false, why: 'progress-bad' };
    if ((settings.dev || DEV) && S.devOpen && channelFromUrl()) return { done: false, why: 'open:dev' };
    const cp = live.chanProg;
    if (!S.gameId) return { done: false, why: 'no-game' };
    if (!cp || cp.login !== channelFromUrl() || now() - cp.at > 30 * MIN) return { done: false, why: 'no-progress-data' };
    const mine = cp.list.filter(c => c.game && c.game.id === S.gameId);
    if (!mine.length) return { done: false, why: 'no-target-campaigns' };
    const open = [];
    mine.forEach(c => (c.rewardGroups || []).forEach(g => { const st = g.self && g.self.status; if (st !== 'CLAIMED') open.push(st || 'none'); }));
    if (open.length) return { done: false, why: 'open:' + open.slice(0, 3).join(',') };
    const inv = live.inv;
    if (inv && targetCampaigns(inv).some(c => c.game && c.game.id === S.gameId && (c.timeBasedDrops || []).some(t => t.self && !t.self.isClaimed))) return { done: false, why: 'inv-unclaimed' };
    return { done: true, why: 'all-claimed', n: mine.length, ids: mine.map(c => c.id).filter(Boolean) };
  }

  // ---------- new campaign notice (user 2026-11-28; handoff/交接-新活動通知.md section 4) ----------
  // Two lines (user 2026-11-28): the daily reset is not announced; the watcher finding something new is, once per campaign.
  // A daily campaign (48 h or shorter) gets a new id and new numbers in the name every day ("Dragonfire 13 - #3/7" ->
  // "#4/7"): it continues a daily line (game id + name without digits) seen in the last 3 days. Every other campaign id not
  // handled yet is new (weekly series: once per week). The block between the markers is pure: dev/test_series.js runs it.
  // >>> series
  const SERIES_TTL = 3 * 86400000, DAILY_MAX = 48 * 3600000;
  const seriesKey = (gameId, name) => gameId + '|' + String(name || '').replace(/[0-9]+/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  // start or end missing: not daily (rather one notification too many)
  const isDaily = c => { const s = Date.parse(c.startAt), e = Date.parse(c.endAt); return s > 0 && e > 0 && e - s <= DAILY_MAX; };
  // rec: S.series = {keys: {daily line key: last seen}, ids: {campaign id: kept until (the later of its end and last seen, + 3 days)}},
  // null before the first run. seen: [{id, name, game, startAt, endAt}] this batch. quiet: the user chose this channel.
  // -> {rec: the new record, fresh: campaigns to announce, verdicts: one per campaign id not handled before}
  function seriesStep(rec, seen, at, quiet) {
    const keep = (m, ok) => { const o = {}; Object.keys(m || {}).forEach(k => { if (ok(m[k])) o[k] = m[k]; }); return o; };
    const keys = keep(rec && rec.keys, x => at - x <= SERIES_TTL), ids = keep(rec && rec.ids, x => at <= x), known = Object.assign({}, keys);
    const fresh = [], verdicts = [];
    seen.forEach(c => {
      const key = seriesKey(c.game, c.name), daily = isDaily(c);
      if (!ids[c.id]) {
        const v = daily && known[key] ? 'cont' : !rec ? 'first' : quiet ? 'manual' : 'new';
        verdicts.push({ id: c.id, name: c.name, game: c.game, key, daily, v });
        if (v === 'new') fresh.push(c);
      }
      if (daily) keys[key] = at;
      // still listed after its end (the claim deadline is later): kept, so it is not announced again on every batch
      const end = Date.parse(c.endAt);
      ids[c.id] = Math.max(end > 0 ? end : 0, at) + SERIES_TTL;
    });
    return { rec: { keys, ids }, fresh, verdicts };
  }
  // several new campaigns seen at once make one notification
  const seriesText = (t, gameName, fresh) => {
    const zh = fresh.map(c => '「' + c.name + '」').join(''), en = fresh.map(c => '"' + c.name + '"').join(', ');
    return t('看守開始掛新的掉寶活動：' + gameName + ' ' + zh + '。遊戲內的獎勵記得在期限內領', 'The watcher started a new drops campaign: ' + gameName + ' ' + en + '. Remember to claim the in-game rewards before they expire');
  };
  // <<< series
  // what we look at: the target game's campaigns with rewards left, on the channel this tab mines (the account's inventory
  // would also show what the user watches in other tabs). Once per DropChannelCampaignsProgress response.
  async function seriesCheck(login) {
    const cp = live.chanProg;
    if (!S.gameId || !cp || cp.login !== login || cp.at === live.seriesAt) return;
    live.seriesAt = cp.at;
    const seen = cp.list.filter(c => c && c.id && c.game && c.game.id === S.gameId && (c.rewardGroups || []).some(g => !(g.self && g.self.status === 'CLAIMED')))
      .map(c => ({ id: c.id, name: String(c.name || ''), game: c.game.id, startAt: c.startAt, endAt: c.endAt }));
    if (!seen.length) return; // nothing to judge: the "user chose this channel" mark waits for a batch
    const r = seriesStep(S.series || null, seen, now(), S.seriesQuiet === login);
    S.series = r.rec; S.seriesQuiet = null; await saveState(); // record before notifying
    r.verdicts.forEach(v => log('series', v));
    if (r.fresh.length) notify(seriesText(t, S.gameName || cp.list.find(c => c.game && c.game.id === S.gameId).game.name, r.fresh), null, true);
  }

  // ---------- channel hop ----------
  function hopsLastHour() { S.hops = (S.hops || []).filter(t => now() - t < 3600000); return S.hops.length; }
  async function hop(reason) {
    if (S.noHop) { log('hop-skip', { reason, why: 'noHop' }); return; }
    if (S.capPauseUntil && now() < S.capPauseUntil) { log('hop-skip', { reason, why: 'cap-pause' }); return; }
    const last = (S.hops || []).slice(-1)[0] || 0;
    if (now() - last < 2 * MIN) { log('hop-skip', { reason, why: 'cooldown' }); return; }
    if (hopsLastHour() >= (dv('devCap') || 4)) {
      S.capHours = (S.capHours || 0) + 1;
      if (S.capHours >= 3) { await saveState(); return stopMining(t('連續三小時撞到換台上限', 'Hit the channel switch limit for 3 hours in a row')); }
      S.capPauseUntil = now() + (dv('devCapPause') || 3600000); await saveState();
      log('hop-cap', { capHours: S.capHours }); notify(t('換台太頻繁，暫停一小時', 'Switching channels too often, pausing for an hour'), 'cap'); return;
    }
    if (!S.slug) { log('hop-skip', { reason, why: 'no-slug' }); return; }
    const r = await runJob('hop', '/directory/category/' + S.slug + '?filter=drops', {});
    const body = r.data.directory;
    const game = body && body.data && body.data.game;
    if (!game) { log('hop-no-dir', { status: r.status, slug: S.slug }); return; }
    if (game.id !== S.gameId) log('hop-game-mismatch', { dir: game.id, target: S.gameId });
    const fails = S.fails || {};
    Object.keys(fails).forEach(k => { if (now() > fails[k]) delete fails[k]; });
    const all = ((game.streams && game.streams.edges) || []).map(e => e.node).filter(n => n && n.broadcaster && n.type === 'live' && (!n.game || n.game.id === S.gameId))
      .map(n => ({ login: n.broadcaster.login.toLowerCase(), id: String(n.broadcaster.id), viewers: n.viewersCount || 0 })).sort((a, b) => b.viewers - a.viewers);
    const cands = pickCands(S.gameId, all).filter(c => c.login !== S.channel);
    if (!cands.length) {
      // no other stream with drops for this game (plan 12.1-3): next list game / the interrupted run
      const here = all.some(c => c.login === S.channel);
      log('no-candidate', { reason, here });
      if ((settings.watch.length || S.origin) && await nextAfterDone('no-streams')) return;
      // stalled or not verified yet, but this channel still streams the game with drops: stay (the stall check comes back in 20 min)
      if (here && (reason === 'stall' || reason === 'verify-failed')) return;
      // streams ended or the campaign expired: this game is finished for now
      return parkNow({ why: 'no-streams', reason });
    }
    const to = cands[0];
    log('hop', { reason, from: S.channel, to: to.login, viewers: to.viewers, cands: cands.length });
    notify(t('換台：' + to.login + '（' + reason + '）', 'Switched to ' + to.login + ' (' + reason + ')'));
    await hopToLogin(to.login, reason);
  }
  // nothing left to mine for now (all claimed, or no stream with drops: streams ended or the campaign expired): park.
  // Parked, only the watch list is watched (user 2026-11-26: a test game removed from the list kept pulling the parked tab
  // back), so a game off the list is let go here, and the message says how to keep it.
  async function parkNow(g) {
    S.parked = true; S.parkCheckAt = now(); S.watchAt = now(); S.seriesQuiet = null; await saveState();
    log('park', g);
    const name = S.gameName || t('目標遊戲', 'the target game'), off = watchRank(S.gameId) === Infinity;
    const msg = g.why === 'unlinked'
      ? t(name + ' 的掉寶活動沒有連結遊戲帳號，不挖，停在庫存頁', name + '\'s drops campaigns are not linked to your game account; not mining, parked on the Inventory page')
      : g.why === 'no-streams'
      ? t(name + ' 沒有帶掉寶的直播了（直播結束或活動到期），停在庫存頁', 'No live stream has drops for ' + name + ' any more (streams ended or the campaign expired), parked on the Inventory page')
      : t(name + ' 的掉寶都領完了，停在庫存頁', 'All drops for ' + name + ' are claimed, parked on the Inventory page');
    notify(msg + (off ? t('。想在它有新掉寶時自動回來，就從「看守清單…」把它加進去', '. To come back when it has drops again, add it from "Watch list…"') : ''));
    await selfNav('/drops/inventory', 'park');
  }
  // ---------- campaign catalog (plan 12.2; experiment 2026-11-26 17:18) ----------
  // The campaigns page inside our iframe lists every campaign (ViewerDropsDashboard), also never-watched ones; opening an
  // entry loads DropCampaignDetails with the campaign's channel list. Details are cached per campaign id.
  const CATALOG_TTL = 2 * 3600000;
  // One ViewerDropsDashboard answer of the campaigns page (pure: dev/test_catalog.js runs it). In our iframe the page asks
  // twice: the first answer fails the integrity check (errors IntegrityCheckFailed, dropCampaigns null = 0 campaigns), then
  // the page fetches /integrity and asks again with the full list (2026-12-12 16:38, exp catalog0-1212: 0 then 210). The old
  // code took the first answer: 0 campaigns reported as success, every time from 11-29 to 12-12 (sometimes since 11-26).
  // 0 is never a real catalog (Twitch lists 100+): wait for the next answer ('wait'); fetchCatalog fails after 20 s.
  // >>> catalog
  function dashStep(all, want, cache) {
    all = all || [];
    if (!all.length) return { act: 'wait' };
    const stats = { all: all.length, active: all.filter(c => c.status === 'ACTIVE').length, want: all.filter(c => c.game && want.has(c.game.id)).map(c => c.status + ':' + String(c.name).slice(0, 30)),
      // to check later (2026-11-28): campaigns that need no link but say connected false are skipped by the watcher (openCamps)
      noLinkFalse: all.filter(c => c.status === 'ACTIVE' && c.connected === false && c.needLink === false).map(c => c.game ? c.game.name : '?') };
    const list = all.filter(c => c.status === 'ACTIVE' && c.game && want.has(c.game.id));
    const need = list.filter(c => !cache[c.id]);
    return { act: need.length ? 'open' : 'ok', stats, list, need };
  }
  // <<< catalog
  async function fetchCatalog(gameIds) {
    const want = new Set(gameIds.filter(Boolean));
    if (!want.size) return null;
    const cache = S.campDetail = S.campDetail || {};
    let need = [], list = null, emptyTimer = 0;
    const shapes = [];
    const r = await runJob('camps', '/drops/campaigns', { timeout: 150000, onMsg: (m, f, done) => {
      if (m.kind === 'dash-shape') { if (shapes.length < 4) shapes.push(m.data); return; }
      if (m.kind === 'dash') {
        const d = dashStep(m.data, want, cache);
        if (d.act === 'wait') { if (!emptyTimer) emptyTimer = N.setTimeout(() => done('empty'), 20000); return; }
        if (emptyTimer) { N.clearTimeout(emptyTimer); emptyTimer = 0; }
        live.catStats = d.stats; list = d.list; need = d.need;
        if (d.act === 'ok') return done('ok');
        const names = [...new Set(need.map(c => c.game.name))];
        N.setTimeout(() => safe('camps-open', () => {
          const doc = f.contentDocument, els = doc ? Array.from(doc.querySelectorAll('main [aria-expanded="false"]')) : [];
          const hit = els.filter(e => names.some(n => (e.textContent || '').indexOf(n) >= 0));
          log('camps-open', { need: need.length, entries: els.length, hit: hit.length });
          if (!hit.length) return done('no-entries');
          hit.forEach(e => e.click());
        }), 3000);
      } else if (m.kind === 'detail' && m.data && m.data.id) {
        cache[m.data.id] = { ch: m.data.ch, en: m.data.en, at: now() };
        if (!live.detailLogged) { live.detailLogged = true; log('camp-detail-sample', { keys: m.data.keys, en: m.data.en, n: m.data.ch ? m.data.ch.length : null }); }
        if (need.every(c => cache[c.id])) done('ok');
      }
    } });
    if (emptyTimer) N.clearTimeout(emptyTimer);
    if (!list) {
      log('catalog-failed', { status: r.status, ms: r.ms, shapes });
      if (r.status === 'empty') notify(t('異常：讀 Twitch 的掉寶活動頁只讀到 0 個活動，看守清單現在看不到新活動（下次檢查會再試）', 'Problem: the Twitch drops campaigns page returned 0 campaigns, so the Watch list cannot see new campaigns right now (it retries at the next check)'), 'catempty');
      return null;
    }
    Object.keys(cache).forEach(id => { if (now() - cache[id].at > 14 * 86400000) delete cache[id]; });
    S.camps = { at: now(), list: list.map(c => ({ id: c.id, name: c.name, game: c.game.id, gameName: c.game.name, connected: c.connected, needLink: c.needLink, watch: c.watch, endAt: c.endAt })) };
    await saveState();
    log('catalog', { status: r.status, ms: r.ms, camps: S.camps.list.length, stats: live.catStats || null, shapes, wantIds: [...want], newDetails: need.filter(c => cache[c.id]).length, missing: need.filter(c => !cache[c.id]).length });
    return S.camps;
  }
  // campaigns of a game that are running, linked to the user's account, and not finished by us; null = catalog unknown
  function openCamps(gameId) {
    if (!S.camps || now() - S.camps.at > CATALOG_TTL) return null;
    return S.camps.list.filter(c => c.game === gameId && c.connected !== false && c.watch !== false && !(S.campDone || {})[c.id] && (!c.endAt || Date.parse(c.endAt) > now()));
  }
  // every running campaign the catalog lists for this game must be linked to the user's game account and is not: nothing to mine
  // (user 2026-11-28). Catalog unknown, or no campaign listed for the game: false (never decided on missing data)
  function unlinkedOnly(gameId) {
    if (!gameId || !S.camps || now() - S.camps.at > CATALOG_TTL) return false;
    const mine = S.camps.list.filter(c => c.game === gameId && (!c.endAt || Date.parse(c.endAt) > now()));
    return mine.length > 0 && mine.every(mustLink);
  }
  // one browser notification per unlinked campaign of a list game or the game being mined; remembered in S.linkWarned
  // (survives reloads) until the campaign ends. Linking the account makes the catalog say connected: mining resumes by itself
  const whenStr = ms => { const d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hhmm(ms); };
  async function linkWarn() {
    if (!S.camps) return;
    const warned = S.linkWarned = S.linkWarned || {};
    Object.keys(warned).forEach(id => { if (warned[id] && warned[id] < now()) delete warned[id]; });
    const ids = new Set(settings.watch.map(w => w.id).concat(S.parked ? [] : [S.gameId]).filter(Boolean));
    const fresh = S.camps.list.filter(c => mustLink(c) && ids.has(c.game) && !(c.id in warned) && (!c.endAt || Date.parse(c.endAt) > now()));
    if (!fresh.length) return;
    for (const c of fresh) {
      const end = c.endAt ? Date.parse(c.endAt) : 0;
      warned[c.id] = end || now() + 30 * 86400000;
      const listed = watchRank(c.game) < Infinity;
      const endZh = end ? '（' + whenStr(end) + ' 結束）' : '', endEn = end ? ' (ends ' + whenStr(end) + ')' : '';
      const zh = c.gameName + '「' + c.name + '」' + endZh + '沒有連結遊戲帳號，所以不挖。' + (listed ? '連結後會自動開始挖' : '連結帳號並把它加進「看守清單…」後會自動開始挖');
      const en = c.gameName + ' "' + c.name + '"' + endEn + ' is not linked to your game account, so it is not mined. ' + (listed ? 'Once linked, mining starts by itself' : 'Link it and add the game from "Watch list…", and mining starts by itself');
      log('link-warn', { camp: c.id, game: c.game, listed });
      // the time only in the pop-up: menu lines carry their own time
      notify(t('警告：' + zh, 'Warning: ' + en), null, false);
      GM.notify('Twitch Drop Keeper', t('警告：' + hhmm(now()) + ' 發現 ' + zh, 'Warning: found at ' + hhmm(now()) + ': ' + en)).catch(e => logErr('notify', e));
    }
    await saveState();
  }
  const campAllow = c => { const d = (S.campDetail || {})[c.id]; return d && d.en !== false && Array.isArray(d.ch) && d.ch.length ? d.ch : null; };
  // stream choice inside a game: if every open campaign is limited to channels, only those channels; else theirs first
  function pickCands(gameId, list) {
    const fails = S.fails || {};
    let c = list.filter(x => !fails[x.login]);
    const allow = allowFor(gameId);
    const open = openCamps(gameId);
    if (open && open.length && open.every(x => campAllow(x))) return c.filter(x => allow.has(x.id));
    if (allow.size) { const p = c.filter(x => allow.has(x.id)); if (p.length) return p; }
    return c;
  }
  // channels a campaign is limited to ("official" channels): the inventory (started campaigns) plus the catalog details
  function allowFor(gameId) {
    const s = new Set();
    (openCamps(gameId) || []).forEach(c => (campAllow(c) || []).forEach(ch => s.add(ch.id)));
    // the inventory's allow has only {channels}: no isEnabled (inventory1.json, found 2026-11-26), so the old isEnabled test
    // made this always empty. A non-empty channel list = limited; isEnabled false (if Twitch ever sends it) = not limited
    targetCampaigns(live.inv).filter(c => c.game && c.game.id === gameId && c.allow && Array.isArray(c.allow.channels) && c.allow.channels.length && c.allow.isEnabled !== false && (c.timeBasedDrops || []).some(t => t.self && !t.self.isClaimed))
      .forEach(c => (c.allow.channels || []).forEach(ch => ch && ch.id && s.add(String(ch.id))));
    return s;
  }
  const allowList = () => allowFor(S.gameId);

  // ---------- watch list (plan 12, user 2026-11-26) ----------
  // Checked every 25 min while mining and every 55 min while parked: the user's hard limits are 30 min / 1 h.
  const WATCH_MINING = 25 * MIN, WATCH_PARKED = 55 * MIN, WATCH_DONE_TTL = 6 * 3600000;
  async function reloadSettings() { settings = Object.assign(settings, (await GM.get('tdk.settings', null)) || {}); settings.watch = settings.watch || []; settings.recent = settings.recent || []; delete settings.autoStart; return settings; }
  async function saveSettings() { await GM.set('tdk.settings', settings); }
  async function addRecent(g) {
    if (!g || !g.id || !g.slug) return;
    await reloadSettings();
    settings.recent = [{ id: g.id, name: g.name, slug: g.slug, at: now() }].concat(settings.recent.filter(x => x.id !== g.id)).slice(0, 8);
    await saveSettings();
  }
  const watchRank = id => { const i = settings.watch.findIndex(w => w.id === id); return i < 0 ? Infinity : i; };
  const doneRecently = id => { const t = (S.watchDone || {})[id]; return !!t && now() - t < WATCH_DONE_TTL; };
  function canHopNow() {
    if (S.noHop) return 'noHop';
    if (S.capPauseUntil && now() < S.capPauseUntil) return 'cap-pause';
    if (now() - ((S.hops || []).slice(-1)[0] || 0) < 2 * MIN) return 'cooldown';
    if (hopsLastHour() >= (dv('devCap') || 4)) return 'cap';
    return null;
  }
  // live streams with drops for a game, biggest first; list null = directory unreadable. g.id null: any (resolving a slug)
  async function dirStreams(g) {
    const r = await runJob('hop', '/directory/category/' + g.slug + '?filter=drops', {});
    const game = r && r.data && r.data.directory && r.data.directory.data && r.data.directory.data.game;
    if (!game) return { list: null, ms: r && r.ms, status: r && r.status };
    const list = ((game.streams && game.streams.edges) || []).map(e => e.node).filter(n => n && n.broadcaster && n.type === 'live' && (!g.id || !n.game || n.game.id === g.id))
      .map(n => ({ login: n.broadcaster.login.toLowerCase(), id: String(n.broadcaster.id), viewers: n.viewersCount || 0 })).sort((a, b) => b.viewers - a.viewers);
    return { list, ms: r.ms, gameId: game.id, name: game.displayName };
  }
  // a parked tab the user is using (borrowed): take it only while it is in the background (user's choice 2c);
  // in front, tell them and retry every few minutes (watchRetry)
  async function mayTakeTab(what) {
    if (!S.parked || !S.borrowed) return true;
    if (nativeHidden()) { log('borrow-taken', { what, mins: Math.round((now() - S.borrowed) / MIN) }); S.borrowed = 0; await saveState(); await tabMute(true, 'borrow-taken'); return true; }
    log('borrow-wait', { what }); S.watchRetry = true; await saveState();
    notify(t('看守清單的「' + what + '」有掉寶可以挖了。把這個分頁切到背景、或開回庫存頁，就會換過去挖', 'Watch list game "' + what + '" has drops to mine. Move this tab to the background or open the Inventory page to switch to it'), 'borrow-wait', true);
    return false;
  }
  async function hopToLogin(login, reason) {
    // the watcher's own move: a "user chose this channel" mark not used yet must not silence the next channel
    S.hops = S.hops || []; S.hops.push(now()); S.pendingNav = { to: login, at: now(), reason }; S.seriesQuiet = null;
    await saveState(); await selfNav('/' + login, 'hop');
  }
  // mine game w on one of its listed streams (official channels first); remembers the interrupted non-list run (plan 12.1-3)
  async function switchToGame(w, reason, list, keepOrigin) {
    const cands = pickCands(w.id, list);
    if (!cands.length) { log('watch-no-cands', { game: w.name, streams: list.length }); return false; }
    const why = canHopNow(); if (why) { log('watch-defer', { game: w.name, why }); S.watchRetry = true; await saveState(); return 'defer'; }
    if (!(await mayTakeTab(w.name))) return 'defer';
    if (!keepOrigin && !S.parked && S.gameId && watchRank(S.gameId) === Infinity && S.channel) S.origin = { channel: S.channel, gameId: S.gameId, gameName: S.gameName, slug: S.slug, at: now() };
    Object.assign(S, { gameId: w.id, gameName: w.name, slug: w.slug, parked: false, invMin: null, invProgAt: 0, failStreak: 0, noHop: false, watchRetry: false });
    log('watch-switch', { reason, game: w.name, to: cands[0].login, origin: S.origin ? S.origin.channel : null });
    notify(t('換去挖清單上的遊戲：' + w.name + '（' + cands[0].login + '）', 'Switched to a Watch list game: ' + w.name + ' (' + cands[0].login + ')'));
    await hopToLogin(cands[0].login, reason);
    return true;
  }
  // the watch check: higher-ranked list games with drop streams take over; official channels of the current game first
  async function watchCheck() {
    await reloadSettings();
    const limit = S.parked ? 60 * MIN : 30 * MIN, gap = S.watchAt ? now() - S.watchAt : null;
    const excused = !!S.watchAt && ((live.resumedAt || 0) > S.watchAt || (live.bigGapAt || 0) > S.watchAt || live.startedAt > S.watchAt + limit);
    if (gap > limit) {
      if (excused) log('check-late-excused', { gap, limit, resumed: (live.resumedAt || 0) > S.watchAt, sleptGap: (live.bigGapAt || 0) > S.watchAt, pageNew: live.startedAt > S.watchAt + limit });
      else { log('check-late', { gap, limit, parked: !!S.parked, job: !!live.job, q: live.jobQ.length }); notify(t('異常：看守檢查晚了 ' + Math.round((gap - limit) / MIN) + ' 分鐘（上限 ' + Math.round(limit / MIN) + ' 分鐘）', 'Problem: Watch list check was ' + Math.round((gap - limit) / MIN) + ' min late (limit ' + Math.round(limit / MIN) + ' min)'), 'checklate'); }
    }
    S.watchAt = now(); S.watchRetry = false; await saveState();
    const t0 = now(), res = [];
    const cat = await fetchCatalog(settings.watch.map(w => w.id).concat(S.parked ? [] : [S.gameId]));
    if (cat) {
      await linkWarn();
      // the game being mined has only campaigns not linked to the account: nothing to mine (only on a catalog read just now)
      if (!S.parked && unlinkedOnly(S.gameId)) {
        log('game-unlinked', { game: S.gameId, camps: S.camps.list.filter(c => c.game === S.gameId).map(c => c.id) });
        log('watch-check', { gap, ms: now() - t0, res });
        if (await nextAfterDone('unlinked')) return true;
        await parkNow({ why: 'unlinked' }); return true;
      }
    }
    const curRank = S.parked ? Infinity : watchRank(S.gameId);
    for (let i = 0; i < settings.watch.length && i < curRank; i++) {
      const w = settings.watch[i];
      if (!w.slug || (!S.parked && w.id === S.gameId)) continue;
      const skip = watchSkip(w); if (skip) { res.push({ g: w.name, skip }); continue; }
      const d = await dirStreams(w);
      res.push({ g: w.name, n: d.list ? d.list.length : null, ms: d.ms });
      if (d.list && d.list.length) { const r = await switchToGame(w, 'watch', d.list); if (r === true) return true; if (r === 'defer') { log('watch-check', { gap, ms: now() - t0, res }); return false; } }
    }
    // same game: an official channel went live while we watch someone else
    if (!S.parked && S.gameId && S.slug) {
      const allow = allowList();
      if (allow.size && !(live.chId && allow.has(String(live.chId)))) {
        const d = await dirStreams({ id: S.gameId, slug: S.slug });
        const off = (d.list || []).filter(c => allow.has(c.id) && !(S.fails || {})[c.login]);
        res.push({ g: 'official', n: off.length, ms: d.ms });
        if (off.length) {
          const why = canHopNow();
          log('watch-check', { gap, ms: now() - t0, res });
          if (why) { log('watch-defer', { game: 'official', why }); S.watchRetry = true; await saveState(); return false; }
          log('official-switch', { to: off[0].login }); await hopToLogin(off[0].login, 'official'); return true;
        }
      }
    }
    // parked with an interrupted run to go back to
    if (S.parked && S.origin && await backToOrigin()) return true;
    log('watch-check', { gap, ms: now() - t0, res });
    return false;
  }
  // why a list game needs no look now (null = look): the catalog knows its open campaigns; without it, the 6-hour mark
  function watchSkip(w) {
    const open = openCamps(w.id);
    if (open) return open.length ? null : 'no-open';
    return doneRecently(w.id) ? 'done' : null;
  }
  async function backToOrigin() {
    const o = S.origin; if (!o || !o.slug || doneRecently(o.gameId)) { if (o) { S.origin = null; await saveState(); } return false; }
    const d = await dirStreams({ id: o.gameId, slug: o.slug });
    const list = d.list || [], same = list.find(c => c.login === o.channel);
    if (!list.length) return false;
    S.origin = null; // cleared before the switch saves state and navigates
    const ok = await switchToGame({ id: o.gameId, name: o.gameName, slug: o.slug }, 'origin', same ? [same] : list, true);
    if (ok !== true) { S.origin = o; await saveState(); }
    return ok === true;
  }
  // the current game is finished (all claimed, or no stream with drops): next list game by rank, then the interrupted run
  async function nextAfterDone(why) {
    await reloadSettings();
    for (const w of settings.watch) {
      if (!w.slug || w.id === S.gameId || watchSkip(w)) continue;
      const d = await dirStreams(w);
      if (d.list && d.list.length) { log('watch-next', { why, game: w.name, n: d.list.length }); const r = await switchToGame(w, 'watch-next', d.list, true); if (r === true) return true; if (r === 'defer') return false; }
    }
    if (S.origin && S.origin.gameId !== S.gameId) { log('watch-origin', { why, to: S.origin.channel }); if (await backToOrigin()) return true; }
    return false;
  }
  function eligibleHere() {
    // channel is live, plays the target game, and has drops enabled for it
    const c = cur();
    if (!c) return { ok: null, why: 'unknown' };
    if (c.live === false) return { ok: false, why: 'offline' };
    if (S.gameId && c.gameId && c.gameId !== S.gameId) return { ok: false, why: 'other-game' };
    if (c.drops === false) return { ok: false, why: 'no-drops' };
    if (!c.gameId || c.drops === undefined) return { ok: null, why: 'unknown' };
    // channels in the drops directory may only have their own badge campaigns (no game): not eligible
    if (S.gameId && c.dropGames && c.dropGames.indexOf(S.gameId) < 0) return { ok: false, why: 'no-target-drops' };
    return { ok: true };
  }

  // ---------- play guard ----------
  function playGuard() {
    const v = mainVideo();
    if (!v) return { none: true };
    if (S.parked) { if (!S.borrowed && !v.paused) v.pause(); return { parked: true }; }
    // gate: mature content
    const gate = $('[data-a-target="player-overlay-mature-accept"], [data-a-target="content-classification-gate-overlay-start-watching-button"]');
    if (gate) { gate.click(); log('gate-accepted', {}); }
    // undo Twitch auto-mute / volume 0 (never mute ourselves; muted video gets paused in background)
    // dev experiment (2026-11-25, user asked): does volume 0 without mute keep accruing in the background?
    // (an early return here broke minerTick, which reads pg.stalled: found in review 2026-11-25)
    if ((settings.dev || DEV) && S.devVol0) { if (v.muted) v.muted = false; if (v.volume !== 0) v.volume = 0; }
    else {
      if (v.muted) { const b = $('[data-a-target="player-mute-unmute-button"]'); if (b) b.click(); else v.muted = false; log('unmuted', { by: b ? 'button' : 'prop' }); }
      if (!v.muted && v.volume === 0) { let pv = Number(localStorage.getItem('volume')); if (!(pv > 0)) pv = 0.01; v.volume = Math.min(1, pv); log('volume-restored', { to: v.volume }); }
    }
    if (v.paused) {
      live.pausedTicks++;
      if (now() - live.playClickAt > 2 * MIN) {
        live.playClickAt = now();
        const b = $('[data-a-target="player-play-pause-button"]');
        if (b && /播放|Play/i.test(b.getAttribute('aria-label') || '')) b.click(); else v.play().catch(e => log('play-rejected', { msg: String(e).slice(0, 120), hidden: nativeHidden() }));
        log('play-resume', { hidden: nativeHidden(), t: Math.round(v.currentTime) });
      }
      if (live.pausedTicks >= 4) { live.pausedTicks = 0; if (nativeHidden()) { log('bg-paused', {}); /* the reload usually fixes it (2026-11-25): tell the user only when it did not */ if (S.pausedReloadAt && now() - S.pausedReloadAt < 30 * MIN) notify(t('異常：挖寶分頁在背景被暫停了，重新整理也救不回來；點一下分頁就會恢復', 'Problem: the mining tab was paused in the background and reloading did not fix it. Click the tab to resume'), 'bgpause'); } S.pausedReloadAt = now(); return reloadLimited('paused'); }
    } else live.pausedTicks = 0;
    // stalled time while "playing"
    if (!v.paused) {
      if (v.currentTime !== live.vidT) { live.vidT = v.currentTime; live.vidTAt = now(); }
      else if (live.vidTAt && now() - live.vidTAt > 120000) return { stalled: true };
    }
    return { playing: !v.paused, muted: v.muted, vol: v.volume };
  }
  async function reloadLimited(why) {
    S.reloads = (S.reloads || []).filter(t => now() - t < 3600000);
    if (S.reloads.length >= 3) { log('reload-skip', { why }); return {}; }
    S.reloads.push(now()); await saveState(); log('reload', { why }); await selfNav(null, why); return {};
  }

  // ---------- tick ----------
  async function tick() {
    const t = now();
    if (live.lastTick) { const gap = t - live.lastTick; live.maxGap = Math.max(live.maxGap, gap); if (gap > 3 * MIN) { log('gap', { gap }); live.bigGapAt = t; /* no notice: without a freeze event this is usually the computer sleeping (user 2026-11-26: notify real anomalies only) */ } }
    live.lastTick = t;
    if (miner) {
      if (!(await heartbeat())) return;
      await minerTick();
    } else {
      await passiveTick();
    }
    if (miner) alive(true);
    refreshMenu().catch(e => logErr('menu-refresh', e));
    if (t - live.summaryAt >= 30 * MIN) { live.summaryAt = t; summary(); }
    if (miner && !live.healthySent && t - live.startedAt > 30 * MIN && !Object.keys(errCount).some(k => k.startsWith('tick'))) { live.healthySent = true; GM.healthy().catch(() => {}); log('healthy', {}); }
    await flush();
  }
  function summary() {
    const v = mainVideo();
    log('summary', { hidden: nativeHidden(), maxGap: live.maxGap, vidT: v ? Math.round(v.currentTime) : null, paused: v ? v.paused : null, prog: live.lastProgMin, lastProgAgo: live.lastProg ? Math.round((now() - live.lastProg) / 1000) : null, mem: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, miner, parked: !!S.parked });
    live.maxGap = 0;
  }

  async function minerTick() {
    if (!live.updateWaiting && live.bootLatest) {
      const ver = await GM.version().catch(() => null);
      if (ver && ver.latest && ver.latest !== live.bootLatest) { log('update-seen', { v: ver.latest }); live.bootLatest = ver.latest; live.updateWaiting = true; }
    }
    // not through reloadLimited: its 3-per-hour budget is for recovering a stuck player; spent by updates it dropped the
    // update for good (2026-11-26 17:55 reload-skip). A new version is only stored when the body changes, so no loop.
    // not while you are watching another channel in this tab: the reload would cut into it (it waits until the tab is hidden)
    if (live.updateWaiting && !live.job && !S.pendingNav && !(S.borrowed && !nativeHidden())) { live.updateWaiting = false; log('update-reload', {}); await selfNav(null, 'update'); return; }
    const path = location.pathname;
    // ---- parked on the inventory page ----
    if (S.parked) {
      const wake = async why => {
        S.parked = false; S.pendingNav = { to: S.channel, at: now(), reason: 'wake' }; await saveState();
        notify(t('有新的掉寶，回去挖：' + S.channel, 'New drops available, back to mining: ' + S.channel)); log('wake', { why }); await flush();
        if (channelFromUrl() !== S.channel) await selfNav('/' + S.channel, 'wake');
      };
      // We only ever take a parked tab to the inventory. Anywhere else = the user took it
      // ("borrowed", 2026-11-26 18:27: sent back twice): no redirect, no pausing, our mute off. Watching goes on
      // (user's choice 2c): a list game with drops takes the tab only while it is in the background (mayTakeTab).
      if (!path.startsWith('/drops')) {
        if (!S.borrowed) { S.borrowed = now(); await saveState(); log('borrowed', { path: path.slice(0, 40) }); await tabMute(false, 'borrowed'); notify(t('你在挖寶分頁看別的：看守照常。清單上的遊戲有掉寶時，這個分頁在背景就會換過去挖；你正在看時會先通知你', 'You are watching something else in the mining tab: watching continues. When a Watch list game has drops, this tab switches to it if it is in the background, or notifies you first if you are viewing it')); }
      } else {
        if (S.borrowed) { log('borrow-end', { mins: Math.round((now() - S.borrowed) / MIN) }); S.borrowed = 0; await saveState(); await tabMute(true, 'borrow-end'); }
        if (!path.startsWith('/drops/inventory')) { await selfNav('/drops/inventory', 'park-drops'); return; }
        playGuard();
      }
      const retry = S.watchRetry && now() - (S.parkCheckAt || 0) >= 3 * MIN && (!S.borrowed || nativeHidden()); // a switch was held back (hop limits, or the user watching this tab in front)
      if (retry || now() - (S.parkCheckAt || 0) >= (dv('devParkEvery') || WATCH_PARKED)) {
        S.parkCheckAt = now(); await saveState();
        await scan('park-check');
        // inventory shows drops left for the last game (daily reset / new campaign already started), if it is still listed,
        // and the directory has a stream to mine them on (parkWake); otherwise no trip and no message, the watch check runs
        const left = !!S.gameId && watchRank(S.gameId) < Infinity && !unlinkedOnly(S.gameId) && dropsLeft(targetCampaigns(live.inv), S.gameId, now());
        if (left) {
          const d = S.slug ? await dirStreams({ id: S.gameId, slug: S.slug }) : { list: null };
          const pw = parkWake(left, d.list, d.list ? pickCands(S.gameId, d.list) : []);
          log('wake-check', { why: pw.why, n: d.list ? d.list.length : null, here: !!(d.list && d.list.some(c => c.login === S.channel)) });
          if (pw.wake) { if (await mayTakeTab(S.gameName)) return wake('inventory'); return; }
        }
        // a list game whose inventory shows drops left is not "done" any more
        if (S.watchDone) Object.keys(S.watchDone).forEach(id => { if (dropsLeft(targetCampaigns(live.inv), id, now())) delete S.watchDone[id]; });
        await watchCheck();
      }
      return;
    }
    // ---- fallback claim route ----
    if (path.startsWith('/drops/inventory') && S.fallbackClaim) {
      for (let i = 0; i < 30; i++) {
        const b = $$('button').find(x => /立即[領领]取|Claim Now/i.test(x.textContent || '') && !x.disabled);
        if (!b) break; b.click(); log('claim-click-fallback', {}); await sleep(5000);
      }
      S.fallbackClaim = false; await saveState(); await selfNav('/' + (S.channel || ''), 'fallback-return'); return;
    }
    const login = channelFromUrl();
    if (!login) { log('miner-off-channel', { path }); return; }
    // booted on a page without hooks, then moved to a channel inside the page: no channel data would ever come (after 3 min
    // "unknown-timeout" stopped mining or hopped). A reload here starts on the channel with the hooks (3 per hour at most)
    if (!hooked) { log('no-hooks-on-channel', { login }); return reloadLimited('no-hooks'); }
    if (live.urlLogin !== login) { live.urlLogin = login; live.urlAt = now(); live.streamDownAt = 0; live.vidT = -1; live.vidTAt = 0; live.lastProg = 0; live.pausedTicks = 0; }
    // ---- channel changed? ----
    if (login !== S.channel) {
      const pn = S.pendingNav;
      const ours = pn && pn.to === login && now() - pn.at < 5 * MIN;
      // raid param, or no real user input in this tab for 60 s -> Twitch moved us (raid / auto-recommend)
      const byUser = live.navLogin === login ? live.navInput : !!(live.userInputAt && now() - live.userInputAt < 60000);
      const raid = urlParam('referrer') === 'raid' || !byUser;
      let e = eligibleHere();
      if (e.ok === null) { if (now() - live.urlAt < 3 * MIN) return; e = { ok: false, why: 'unknown-timeout' }; } // wait for channel data
      if (ours) { log('landed', { login, reason: pn.reason }); S.channel = login; S.pendingNav = null; live.landedAt = now(); S.landedAt = now(); S.verifyPending = pn.reason !== 'wake' && pn.reason !== 'fallback-return'; await saveState(); }
      else if (raid || (S.offlineAt && now() - S.offlineAt < 10 * MIN)) {
        log('carried', { from: S.channel, to: login, raid, ok: e.ok, why: e.why });
        S.channel = login; S.offlineAt = 0; await saveState();
        if (!e.ok) return hop('carried-ineligible');
        await tabMute(true, 'carried');   // an in-page move: no boot, so the landing mute is here
      } else {
        log('manual-change', { from: S.channel, to: login, ok: e.ok, why: e.why });
        if (e.ok) { S.channel = login; S.seriesQuiet = login; await saveState(); await tabMute(true, 'manual-change'); }
        else return stopMining(t('你換到不符合條件的頻道（' + e.why + '）', 'You switched to a channel that does not qualify (' + e.why + ')'));
      }
    } else if (S.pendingNav && S.pendingNav.to === login) { S.pendingNav = null; S.landedAt = S.landedAt || now(); await saveState(); }
    // ---- learn target game on first data ----
    if (!S.gameId && live.chGame) { S.gameId = live.chGame; S.gameName = live.chGameName; S.slug = (cur() || {}).slug || slugFromDom() || slugify(live.chGameName); await saveState(); log('target-game', { id: S.gameId, name: S.gameName, slug: S.slug }); addRecent({ id: S.gameId, name: S.gameName, slug: S.slug }).catch(e => logErr('recent', e)); }
    if (S.gameId && !S.slug && (cur() || {}).slug) { S.slug = cur().slug; await saveState(); }
    if (live.chId && S.channelId !== live.chId) { S.channelId = live.chId; await saveState(); }
    // ---- play ----
    const pg = playGuard();
    // ---- offline ----
    const e = eligibleHere();
    if (e.ok === false && e.why === 'offline' || live.streamDownAt || pg.stalled) {
      S.offlineAt = now(); await saveState();
      log('offline', { via: pg.stalled ? 'stall' : live.streamDownAt ? 'stream-down' : 'live-query', login });
      return hop('offline');
    }
    if (e.ok === false && e.why === 'other-game') { log('category-changed', { game: live.chGame }); return hop('category'); }
    if (e.ok === false && (e.why === 'no-drops' || e.why === 'no-target-drops')) { log('no-drops-here', { why: e.why }); return hop('no-drops'); }
    // ---- a new drops campaign on the channel we mine? (handoff/交接-新活動通知.md) ----
    await seriesCheck(login);
    // ---- watch list (plan 12): every 25 min, or 3 min after a switch the hop limits held back ----
    if (now() - (S.watchAt || 0) >= WATCH_MINING || (S.watchRetry && now() - (S.watchAt || 0) >= 3 * MIN)) { if (await watchCheck()) return; }
    // ---- done? park ----
    const g = gameDone();
    // diagnostics (2026-11-26 00:12: refresh-progress did not fire after the last claim; which condition blocked it?)
    if (!g.done && S.lastClaimAt && now() - S.lastClaimAt < 2 * 3600000 && now() - (live.refreshDiagAt || 0) > 10 * MIN) {
      live.refreshDiagAt = now();
      log('refresh-check', { why: g.why, claimAgo: now() - S.lastClaimAt, invAgo: live.invAt ? now() - live.invAt : null, progAgo: now() - (live.lastProg || live.startedAt), lastProgMin: live.lastProgMin, ids: targetDropIds().size,
        unclaimed: live.inv ? targetCampaigns(live.inv).filter(c => c.game && c.game.id === S.gameId && (c.timeBasedDrops || []).some(t => t.self && !t.self.isClaimed)).length : null });
    }
    // a raid is an in-page move, so Twitch never sends the new channel's progress: after a claim, once nothing is left to claim
    // and nothing has accrued for 3 min, reload to get it instead of waiting 20 min for the stall hop (2026-11-25)
    if (!g.done && g.why === 'no-progress-data' && S.lastClaimAt && now() - S.lastClaimAt < 2 * 3600000 && live.inv && now() - live.invAt < 15 * MIN && now() - (live.lastProg || live.startedAt) > 3 * MIN
      && !targetCampaigns(live.inv).some(c => c.game && c.game.id === S.gameId && (c.timeBasedDrops || []).some(t => t.self && !t.self.isClaimed))) return reloadLimited('refresh-progress');
    if (g.done) {
      S.campDone = S.campDone || {}; (g.ids || []).forEach(id => { S.campDone[id] = now(); });
      Object.keys(S.campDone).forEach(id => { if (now() - S.campDone[id] > 60 * 86400000) delete S.campDone[id]; });
      const rest = (openCamps(S.gameId) || []).filter(c => campAllow(c));
      if (rest.length && !canHopNow()) {
        const ids = new Set(); rest.forEach(c => campAllow(c).forEach(ch => ids.add(ch.id)));
        const d = await dirStreams({ id: S.gameId, slug: S.slug });
        const to = (d.list || []).filter(x => ids.has(x.id) && x.login !== S.channel && !(S.fails || {})[x.login])[0];
        if (to) { await saveState(); log('game-rest', { open: rest.length, to: to.login }); notify(t('換到這個遊戲的限定頻道：' + to.login, 'Switched to a restricted channel for this game: ' + to.login)); await hopToLogin(to.login, 'rest'); return; }
      }
      S.watchDone = S.watchDone || {}; S.watchDone[S.gameId] = now(); await saveState();
      log('game-done', g);
      if (await nextAfterDone('all-claimed')) return;
      return parkNow(g);
    }
    // ---- accrual: verify after landing, then watch for stall ----
    if (live.lastProg && live.lastProg > (S.lastProgSeen || 0)) { S.accrued = (S.accrued || 0) + Math.max(0, Math.round((live.lastProg - (S.lastProgSeen || live.lastProg)) / MIN)); S.lastProgSeen = live.lastProg; S.failStreak = 0; if (S.verifyPending) { S.verifyPending = false; log('verified', { login }); } await saveState(); }
    const sinceLand = now() - (S.landedAt || live.startedAt);
    if (S.verifyPending && sinceLand > (dv('devVerify') || 6 * MIN)) {
      S.verifyPending = false; S.fails = S.fails || {}; S.fails[login] = now() + 6 * 3600000; S.failStreak = (S.failStreak || 0) + 1; await saveState();
      log('verify-failed', { login, failStreak: S.failStreak });
      if (S.failStreak >= 3) { S.noHop = true; await saveState(); notify(t('異常：連續 3 台都沒有累積進度，停止換台', 'Problem: 3 channels in a row made no progress, switching stopped'), 'nohop'); return; }
      return hop('verify-failed');
    }
    const lastAcc = Math.max(live.lastProg, S.invProgAt || 0, live.startedAt, S.landedAt || 0);
    if (pg.playing && now() - lastAcc > (dv('devStall') || 20 * MIN)) {
      if (live.otherProg && now() - live.otherProg < 10 * MIN) { log('user-elsewhere', { ch: live.otherProgCh }); notify(t('你在別的分頁看掉寶直播，挖寶分頁暫時不換台', 'You are watching a drops stream in another tab, so the mining tab will not switch channels for now'), 'elsewhere'); }
      else { log('stall', { lastAccAgo: Math.round((now() - lastAcc) / 1000) }); live.startedAt = now(); return hop('stall'); }
    }
    // ---- claims ----
    const evOn = !((settings.dev || DEV) && S.devNoEvent); // dev: prove the 10-minute scan alone still claims
    const due = (evOn && live.claimAvail > live.lastScan) || now() - live.lastScan > (dv('devScanEvery') || 10 * MIN);
    if (due && !live.job) await scan(evOn && live.claimAvail > live.lastScan ? 'event' : 'timer');

  }
  function slugFromDom() {
    const a = $('a[data-a-target="stream-game-link"]');
    const m = a && (a.getAttribute('href') || '').match(/\/directory\/(?:category|game)\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]).toLowerCase() : null;
  }

  // A passive tab that may become the miner (pure: dev/test_takeover.js runs it). Two rules, one check:
  // - auto-watch (user 2026-11-26, the watch list replacing the old auto-start): with no watcher anywhere, a Twitch tab left
  //   on a drops page in the background becomes the watcher, even after "Stop mining".
  // - takeover (2026-12-12, the Chzzk rule C3 of 2026-11-28): a mining job nobody runs (Edge closed overnight: the boot paths
  //   need sessionStorage or a heartbeat under 30 min, so nothing took it for 13 days) is taken by a background tab on the
  //   inventory, a watch-list game's category page, or the job's own channel. The stored job must still say mining, so
  //   after "Stop mining" nothing comes back. This replaces 11-25's "never after 30 min" for these pages.
  // Both: the lock without a heartbeat for 5 min, this tab in the background for 5 min. Other channel pages are never
  // taken: the user may be listening there (review 2026-11-25, point 10).
  // st/lock as stored now, hiddenFor = how long this tab has been in the background, chan = this page's channel (or null)
  // >>> takeover
  function takeoverCheck(st, lock, hiddenFor, path, chan, watch, t0) {
    const Q = 5 * 60000;
    if (!(hiddenFor >= Q)) return { ok: false, why: 'not-hidden' };
    if (lock && t0 - lock.hb < Q) return { ok: false, why: 'lock-fresh' };
    const listed = (watch || []).length > 0;
    const drops = path.startsWith('/drops');
    if (!st || !st.mining) return drops && listed ? { ok: true, why: 'auto-watch' } : { ok: false, why: 'not-mining' };
    const m = path.match(/^\/directory\/(?:category|game)\/([^/?#]+)/);
    const slug = m && decodeURIComponent(m[1]).toLowerCase();
    if (slug && watch.some(w => w && w.slug === slug)) return { ok: true, why: 'category' };
    if (st.channel && chan === st.channel) return { ok: true, why: 'own-live' };
    // a start off a channel page needs the watch list (startMining refuses with a loud notice otherwise)
    if (drops && listed) return { ok: true, why: path.startsWith('/drops/inventory') ? 'inventory' : 'auto-watch' };
    return { ok: false, why: drops ? 'no-watch' : 'page' };
  }
  // <<< takeover
  async function passiveTick() {
    const t0 = now();
    if (!live.hiddenSince || t0 - live.hiddenSince < 5 * MIN) return;   // cheap test first: most passive tabs are in front
    if (live.watchClaimAt && t0 - live.watchClaimAt < 5 * MIN) return;  // at most one try per 5 minutes
    live.watchClaimAt = t0;
    await reloadSettings();
    const [st, l] = await Promise.all([GM.get('tdk.state', null), GM.get('tdk.lock', null)]);
    const v = takeoverCheck(st, l, t0 - live.hiddenSince, location.pathname, channelFromUrl(), settings.watch, t0);
    // an orphaned job this tab cannot take: once per page, so the log shows where the Twitch tabs were
    if (!v.ok) { if ((v.why === 'page' || v.why === 'no-watch') && live.takeSkip !== location.pathname) { live.takeSkip = location.pathname; log('takeover-skip', { why: v.why, path: location.pathname.slice(0, 60), hbAgo: l ? t0 - l.hb : null }); } return; }
    // this tab becomes the watcher, so it must run the current body: reload when a newer one is stored (2026-11-26 15:17:
    // a reloaded tab started the previous body, and passive tabs never picked up updates)
    if (live.bootLatest) { const ver = await GM.version().catch(() => null); if (ver && ver.latest && ver.latest !== live.bootLatest && ver.latest !== VERSION) { log('passive-update-reload', { v: ver.latest }); await selfNav(null, 'passive-update'); return; } }
    // two background tabs may try at once: startMining's takeLock keeps only the last writer, and a loser that still
    // started finds the other token at its next heartbeat or boot and turns passive
    log(v.why === 'auto-watch' ? 'auto-watch' : 'takeover', { why: v.why, path: location.pathname.slice(0, 60), from: st && st.tab, hbAgo: l ? t0 - l.hb : null });
    await startMining(v.why === 'auto-watch' ? 'auto-watch' : 'takeover');
  }

  // ---------- menu ----------
  async function setupMenu() {
    await GM.menu('start', t('在這個分頁開始挖寶', 'Start mining in this tab'));
    await GM.menu('stop', t('停止挖寶', 'Stop mining'));
    await GM.menu('watch', t('看守清單…', 'Watch list…'));
    await GM.menu('export', t('匯出紀錄', 'Export log'));
    // async errors here were silent (safe() only catches sync throws): review 2026-11-25
    handlers.menu = id => menuAction(id).catch(e => { logErr('menu-' + id, e); notify(t('異常：操作失敗（' + id + '）：' + String(e && e.message || e).slice(0, 80), 'Problem: action failed (' + id + '): ' + String(e && e.message || e).slice(0, 80))); });
    const menuAction = async id => {
      log('menu', { id });
      if (id === 'start') return startMining('menu');
      if (id === 'stop') { const l = await GM.get('tdk.lock', null); if (l && l.tab === tabId) return stopMining(t('使用者停止', 'Stopped by user'), true); return notify(t('這個分頁沒有在挖寶', 'This tab is not mining'), null, true, false); }
      if (id === 'watch') return openPanel();
      if (id === 'st') return notify(statusText(), null, true, false);
      if (/^m\d$/.test(id)) { const m = live.menuMsgs && live.menuMsgs[+id.slice(1)]; if (m) GM.notify('Twitch Drop Keeper', m.text).catch(() => {}); return; }
      if (id === 'status') return notify(statusText(), null, true);
      if (id === 'export') return exportLogs();
    };
  }
  // ---------- menu status and recent messages, tab title mark (choice A, user 2026-11-26) ----------
  // Fixed items are registered once; these come after them and are re-registered together (in order) when they change.
  const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  async function refreshMenu() {
    const st = (await GM.get('tdk.state', null)) || {}, lock = await GM.get('tdk.lock', null);
    // only the last day: parked tabs rarely post, and an old anomaly would look current (user 2026-11-26)
    const msgs = ((await GM.get('tdk.msgs', [])) || []).filter(m => now() - m.t < 24 * 60 * MIN).slice(-3).reverse();
    const stale = st.mining && (!lock || now() - lock.hb > 5 * MIN);
    const w = settings.watch.length ? t('（看守 ' + settings.watch.length + ' 個遊戲）', ' (watching ' + settings.watch.length + ' games)') : '';
    const line = !st.mining ? t('⏹ 沒有在挖寶', '⏹ Not mining') + w : stale ? t('⚠ 挖寶分頁沒有回應', '⚠ Mining tab not responding') : st.parked && st.borrowed ? t('⏸ 看守中（這個分頁被你拿去看別的）', '⏸ Watching (you are using this tab)') : st.parked ? t('⏸ 停車中', '⏸ Parked') + w : t('⛏ 挖寶中：' + (st.channel || '?') + '（' + (st.gameName || '?') + '）', '⛏ Mining: ' + (st.channel || '?') + ' (' + (st.gameName || '?') + ')');
    const labels = [line].concat(msgs.map(m => (isAnom(m.text) ? '⚠ ' : '· ') + hhmm(m.t) + ' ' + String(m.text).slice(0, 48)));
    live.menuMsgs = msgs;
    if (miner) markTitle(stale ? '⚠' : st.parked ? '⏸' : '⛏', msgs.some(m => m.loud && isAnom(m.text) && now() - m.t < 30 * MIN));
    const key = labels.join('|'); if (key === live.menuKey) return; live.menuKey = key; log('menu-labels', { labels });
    await GM.menu('st', labels[0]);
    for (let i = 0; i < 3; i++) await GM.menu('m' + i, labels[i + 1] || '—');
  }
  function markTitle(mark, anomaly) {
    live.titleMark = (anomaly ? '⚠' : mark) + ' ';
    if (live.titleTimer) return;
    // Twitch rewrites the title on navigation: put the mark back every few seconds
    live.titleTimer = N.setInterval(() => safe('title', () => { const t = document.title.replace(/^[⛏⏸⚠⏹] /, ''); if (document.title !== live.titleMark + t) document.title = live.titleMark + t; }), 3000);
  }
  function statusText() {
    const w = settings.watch.length ? t('；看守清單 ' + settings.watch.length + ' 個遊戲', '; Watch list: ' + settings.watch.length + ' games') : '';
    if (!miner) return t('這個分頁沒有在挖寶', 'This tab is not mining') + w;
    if (S.parked && S.borrowed) return t('看守中，這個分頁被你拿去看別的：清單上的遊戲有掉寶時，分頁在背景就會換過去挖，在前景會先通知你', 'Watching; you are using this tab: when a Watch list game has drops, the tab switches to it if in the background, or notifies you first if in the foreground') + w;
    return t((S.parked ? '停車中（' : '挖寶中：' + S.channel + '（') + (S.gameName || '?') + '），上次進度 ' + (live.lastProgMin == null ? '?' : live.lastProgMin + ' 分') + '，本小時換台 ' + hopsLastHour() + ' 次', (S.parked ? 'Parked (' : 'Mining: ' + S.channel + ' (') + (S.gameName || '?') + '), last progress ' + (live.lastProgMin == null ? '?' : live.lastProgMin + ' min') + ', switches this hour: ' + hopsLastHour()) + w;
  }

  // ---------- watch list panel (plan 12.1-1): opened from the Tampermonkey menu, floats over the Twitch page ----------
  // the game this page shows: a category page (/directory/category/<slug>) or the channel's game link
  function pageGame() {
    const m = location.pathname.match(/^\/directory\/(?:category|game)\/([^/?#]+)/);
    if (m) { const h = $('h1'); return { slug: decodeURIComponent(m[1]).toLowerCase(), name: (h && h.textContent.trim()) || decodeURIComponent(m[1]) }; }
    const slug = slugFromDom(); if (!slug) return null;
    const a = $('a[data-a-target="stream-game-link"]');
    return { slug, name: (a && a.textContent.trim()) || slug };
  }
  let panelHost = null;
  async function openPanel() {
    await reloadSettings();
    if (panelHost) panelHost.remove();
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:64px;right:24px;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const el = (tag, css, text) => { const e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; };
    const box = el('div', 'width:340px;max-height:72vh;overflow:auto;background:#18181b;color:#efeff1;border:1px solid #3a3a3d;border-radius:8px;padding:12px 14px;font:13px/1.6 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.6)');
    root.appendChild(box); document.documentElement.appendChild(host); panelHost = host;
    let msg = '';
    const btn = (text, f, css) => { const b = el('button', 'margin:2px 0 2px 4px;padding:2px 8px;background:#3a3a3d;color:#efeff1;border:0;border-radius:4px;cursor:pointer;font:inherit' + (css || ''), text); b.onclick = () => Promise.resolve(f()).catch(e => { logErr('panel', e); msg = t('出錯了：' + String(e && e.message || e).slice(0, 60), 'Error: ' + String(e && e.message || e).slice(0, 60)); render(); }); return b; };
    const label = t => el('div', 'margin-top:12px;color:#adadb8;font-size:12px', t);
    const save = async () => { await saveSettings(); log('watch-edit', { list: settings.watch.map(g => g.name) }); render(); };
    const move = async (i, d) => { await reloadSettings(); const w = settings.watch, j = i + d; if (j < 0 || j >= w.length) return; [w[i], w[j]] = [w[j], w[i]]; await save(); };
    const removeAt = async i => { await reloadSettings(); const g = settings.watch.splice(i, 1)[0]; msg = g ? t('已移除：' + g.name, 'Removed: ' + g.name) : ''; await save(); };
    const add = async g => { await reloadSettings(); if (!settings.watch.some(x => x.id === g.id)) settings.watch.push({ id: g.id, name: g.name, slug: g.slug }); msg = t('已加入：' + g.name, 'Added: ' + g.name); await save(); };
    const addFromPage = async pg => {
      msg = t('讀取遊戲資料中…', 'Loading game info…'); render();
      const d = await dirStreams({ id: null, slug: pg.slug }); // Twitch's own directory data gives the game id and name
      if (!d.gameId) { msg = t('讀不到這個遊戲的資料，請稍後再試', 'Could not read this game\'s info, please try again later'); log('watch-add-failed', { slug: pg.slug, status: d.status }); return render(); }
      await add({ id: d.gameId, name: d.name || pg.name, slug: pg.slug });
    };
    function render() {
      box.textContent = '';
      const head = el('div', 'display:flex;align-items:center;justify-content:space-between');
      head.append(el('b', 'font-size:14px', t('看守清單', 'Watch list')), btn(t('關閉', 'Close'), () => { host.remove(); panelHost = null; }));
      box.append(head);
      const w = settings.watch;
      if (!w.length) box.append(el('div', 'color:#adadb8', t('清單是空的。上面的遊戲優先；有帶掉寶的直播就自動換過去挖。', 'The list is empty. Games higher up take priority; when a stream with drops is live, it switches to it automatically.')));
      w.forEach((g, i) => {
        const row = el('div', 'display:flex;align-items:center;margin:2px 0');
        row.append(el('span', 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', (i + 1) + '. ' + g.name));
        row.append(btn('↑', () => move(i, -1)), btn('↓', () => move(i, 1)), btn(t('移除', 'Remove'), () => removeAt(i)));
        box.append(row);
      });
      box.append(label(t('加入目前這個遊戲', 'Add the current game')));
      const pg = pageGame();
      if (pg && !w.some(x => x.slug === pg.slug)) box.append(btn(t('加入：' + pg.name, 'Add: ' + pg.name), () => addFromPage(pg), ';margin-left:0'));
      else box.append(el('div', 'color:#adadb8', pg ? t('這個遊戲已經在清單上', 'This game is already on the list') : t('先用 Twitch 的搜尋進到遊戲分類頁，或打開在播這個遊戲的頻道', 'Use Twitch search to open the game category page, or open a channel streaming this game')));
      const rec = settings.recent.filter(r => !w.some(x => x.id === r.id));
      if (rec.length) { box.append(label(t('最近挖過的遊戲', 'Recently mined games'))); rec.forEach(r => box.append(btn(t('加入：' + r.name, 'Add: ' + r.name), () => add(r), ';margin-left:0;display:block'))); }
      if (msg) box.append(el('div', 'margin-top:10px;color:#bf94ff', msg));
    }
    render();
    log('panel-open', { n: settings.watch.length, page: pg0() });
  }
  const pg0 = () => { const g = pageGame(); return g ? g.slug : null; };
  async function exportLogs() {
    const keys = (await GM.list()).filter(k => k.startsWith('tdk.log.'));
    const all = [];
    for (const k of keys) all.push(...((await GM.get(k, [])) || []));
    all.push(...((await GM.loaderLog().catch(() => [])) || []));
    all.sort((a, b) => a.t - b.t);
    await GM.download('tdk-log-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '') + '.json', N.str(all));
  }

  // ---------- dev hooks (only with settings.dev) ----------
  function exposeDev() {
    window.tdk = {
      S, live, LOG, settings, start: () => startMining('dev'), stop: () => stopMining('dev'), scan: r => scan(r || 'dev'), hop: r => hop(r || 'dev'), tick, gameDone,
      set: async (k, v) => { S[k] = v; await saveState(); return S[k]; }, setting: async (k, v) => { settings[k] = v; await GM.set('tdk.settings', settings); return settings; },
      reset: async () => { await GM.del('tdk.state'); await GM.del('tdk.lock'); await GM.del('tdk.stopped'); await setHint(null); return 'reset'; },
    };
  }

  // ---------- boot ----------
  (async () => {
    try {
      GM.started().catch(() => {});
      tabId = await GM.tab();
      live.notified = noteMerge(live.notified, await GM.get('tdk.notified', null), now()); // see notify: once per 6 h across loads
      settings = Object.assign(settings, (await GM.get('tdk.settings', null)) || {});
      await loadState();
      const l = await GM.get('tdk.lock', null);
      const fresh = l && now() - l.hb < 3 * MIN;
      const hb0 = l ? l.hb : 0; // before a takeover refreshes it: how long this tab was gone
      const role = bootRole(hint, l, tabId, !!S.mining, navAt ? now() - navAt : null, now());
      if (role === 'miner') miner = true;
      else if (role === 'restored-tab') { log('takeover', { reason: 'restored-tab' }); l.tab = tabId; l.hb = now(); await GM.set('tdk.lock', l); S.tab = tabId; await saveState(); miner = true; }
      else if (role === 'tab-id-changed') { const old = l.tab; log('tab-id-changed', { old, navAgo: now() - navAt, discarded: !!document.wasDiscarded }); l.tab = tabId; l.hb = now(); await GM.set('tdk.lock', l); S.tab = tabId; await saveState(); miner = true; }
      else if (role === 'own-lock') { log('lock-own', { hint: !!hint, stateToken: S.token === l.token }); S.token = l.token; S.tab = tabId; await saveState(); await setHint(l.token); miner = true; }
      else if (role === 'duplicate') { log('duplicate', { navAgo: navAt ? now() - navAt : null }); await setHint(null); }
      else if (role === 'drop-hint') { await setHint(null); }
      // only shortly after the old tab went quiet (review 2026-11-25). Later than 30 min, a tab in the background takes the
      // job in passiveTick (takeover, 2026-12-12) unless the user stopped it
      else if (S.mining && l && !fresh && now() - l.hb < 30 * MIN && (channelFromUrl() === S.channel || location.pathname.startsWith('/drops/inventory'))) {
        // Edge restart lost sessionStorage: same channel, lock expired -> take over (hooks after reload)
        const token = S.token || now().toString(36);
        if (await takeLock(token)) { S.token = token; S.tab = tabId; await saveState(); await setHint(token); log('takeover', { reason: 'lock-expired' }); if (await selfNav(null, 'lock-expired')) return; }
      }
      // why this tab did or did not become the miner (2026-11-26 14:16: a discarded mining tab came back as passive; cause unknown)
      const why = { as: role, hint: !!hint, lock: !!l, tokenOk: !!(l && hint && l.token === hint), sameTab: !!(l && l.tab === tabId), hbAgo: l ? now() - l.hb : null, mining: !!S.mining };
      log('boot', Object.assign({ miner, hooked, url: location.pathname.slice(0, 60), lv: BOOT.lv, hidden: nativeHidden(), parked: !!S.parked, discarded: !!document.wasDiscarded, act: !!(navigator.userActivation && navigator.userActivation.hasBeenActive) }, why));
      await flush(); // who this tab is, and any lock change above, must reach the log even if the page goes away next
      // discarded twice on 2026-11-26 (13:53-14:16, 16:10-17:08) while parked; nothing runs until the user opens the tab
      if (document.wasDiscarded && miner && hb0 && now() - hb0 > 3 * MIN) { log('discard-recovered', { goneFor: now() - hb0 }); notify(t('異常：挖寶分頁被 Edge 丟棄了約 ' + Math.round((now() - hb0) / MIN) + ' 分鐘，這段時間沒有挖寶也沒有檢查看守清單；已經接回來了', 'Problem: the mining tab was discarded by Edge for about ' + Math.round((now() - hb0) / MIN) + ' min, with no mining or Watch list checks during that time; it has been reconnected'), 'discarded'); }
      if (document.wasDiscarded && !miner && S.mining && l && l.tab === tabId) notify(t('異常：挖寶分頁被 Edge 丟棄後沒有接回來，請在這個分頁從選單按「在這個分頁開始挖寶」', 'Problem: the mining tab was discarded by Edge and not reconnected. In this tab, open the menu and choose "Start mining in this tab"'), 'discarded');
      // dev mode only while Claude's dev server says so (never stored, so normal use never has it)
      let devCfg = {};
      if (!PUB) try { const r = await GM.xhr({ url: SRV + '/dev', timeout: 3000 }); if (r.status === 200) devCfg = JSON.parse(r.text) || {}; if (devCfg.dev === true) DEV = true; } catch (e) { /* server off */ }
      if (settings.dev || DEV) exposeDev();
      // experiments driven by dev/devcfg.json {"dev": true, "exp": "<name>"}, once per name, in the mining tab (plan 12.2)
      // any Twitch tab may run it (no miner needed); its own key, so a passive tab never writes the miner's tdk.state
      if (DEV && devCfg.exp && (await GM.get('tdk.expRan', null)) !== devCfg.exp) {
        await GM.set('tdk.expRan', devCfg.exp);
        if (devCfg.clearMsgs) { await GM.set('tdk.msgs', []); log('exp-clear-msgs', {}); refreshMenu(); }
        if (Array.isArray(devCfg.setWatch)) N.setTimeout(async () => {
          const list = [];
          for (const w of devCfg.setWatch) { const d = await dirStreams({ id: null, slug: w.slug }); if (d.gameId) list.push({ id: d.gameId, name: d.name || w.slug, slug: w.slug }); }
          await reloadSettings(); settings.watch = list; await saveSettings(); log('exp-watch-set', { list: list.map(g => g.name) });
        }, 5000);
        if (devCfg.forceCheck && miner) { S.parkCheckAt = 0; S.watchAt = 0; await saveState(); log('exp-force-check', {}); }
        // probes: load each URL in a hidden iframe and log every gql operation it ran ("{top:<slug>}" = the biggest live
        // stream with drops for that game). invAllow: the allow structure of the current inventory (experiment X0)
        if (Array.isArray(devCfg.probes) || devCfg.invAllow) N.setTimeout(async () => {
          try {
            if (devCfg.invAllow) {
              const r = await runJob('scan', '/drops/inventory', {});
              log('exp-inv-allow', { status: r.status, camps: targetCampaigns(r.data.inventory).map(c => ({ game: c.game && c.game.id, allowKeys: c.allow ? Object.keys(c.allow) : null, nCh: c.allow && Array.isArray(c.allow.channels) ? c.allow.channels.length : (c.allow ? String(c.allow.channels) : null) })) });
            }
            for (let url of devCfg.probes || []) {
              const m = url.match(/\{top:([^}]+)\}/);
              if (m) { const d = await dirStreams({ id: null, slug: m[1] }); if (!d.list || !d.list.length) { log('exp-result', { url, skip: 'no-streams' }); continue; } url = url.replace(m[0], d.list[0].login); }
              const click = url.endsWith('#click'); if (click) url = url.slice(0, -6);
              const r = await runJob('probe', url, { click });
              log('exp-result', { exp: devCfg.exp, url, status: r.status, ms: r.ms, ops: r.ops || [] });
            }
          } catch (e) { logErr('exp', e); }
        }, 20000);
      }
      handlers.update = v => { log('update-available', { v }); if (miner) live.updateWaiting = true; };
      if (handlers.early) { log('update-early', { v: handlers.early }); handlers.update(handlers.early); }
      // the update event only reaches the tab whose loader stored the new body; with a second Twitch tab open the miner
      // never heard of it (2026-11-26 11:30). Compare with the version stored at boot (not with VERSION: after a rollback
      // the stored latest stays the bad one, and comparing with VERSION would reload forever)
      GM.version().then(v => { live.bootLatest = v && v.latest; }).catch(() => {});
      await setupMenu().catch(e => logErr('menu', e));
      refreshMenu().catch(e => logErr('menu-refresh', e));
      // the hooks go in only at document start on a hook page. A reload helps only if the URL became one during boot; on any
      // other page (the user opened a category, the home page... in the mining tab, then pressed F5) the miner runs without
      // them: parked, the tick treats it as a borrowed tab, and our own next page change (wake, hop, park) loads a hook page
      if (miner && !hooked) {
        if (hookReload(miner, hooked, location.pathname, channelFromUrl())) { log('miner-without-hooks', {}); if (await selfNav(null, 'no-hooks')) return; }
        else log('miner-no-hooks-page', { path: location.pathname.slice(0, 60), parked: !!S.parked });
      }
      // keep Edge from freezing the hidden mining tab (2026-11-25 experiment: a silent background tab froze after ~14 min,
      // one holding a Web Lock kept running 37+ min); the lock is never released while this page lives
      if (miner && navigator.locks) { const name = 'tdk-awake-' + tabId + '-' + now(); navigator.locks.request(name, () => { log('awake-lock', { name }); return new Promise(() => {}); }).catch(e => logErr('awake-lock', e)); }
      // every page load of the miner is a landing; not while parked in a tab the user took (the parked tick lifts our mute there)
      if (miner && S.token && !(S.parked && !location.pathname.startsWith('/drops'))) await tabMute(true, 'boot');
      // parked (incl. the wake probe on a channel page): keep the video paused from the start, not only at ticks
      if (miner && S.parked) N.setInterval(() => safe('park-pause', () => { if (!S.parked || S.borrowed || !location.pathname.startsWith('/drops')) return; const v = mainVideo(); if (v && !v.paused) v.pause(); }), 1000);
      N.setInterval(() => { tick().catch(e => logErr('tick', e)); }, 60000);
      N.setTimeout(() => { tick().catch(e => logErr('tick', e)); }, 15000);
      await flush();
    } catch (e) { logErr('boot', e); flush(); }
  })();
}

})();
