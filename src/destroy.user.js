// ==UserScript==
// @name         Relay - Bulk Destroy (All Modules)
// @namespace    civicplus.internal
// @version      0.8.0
// @description  Destroy counterpart to the bulk category creator. One XLSX, one sheet per module, same sheet names and "Name" column. For each listed category: clears everything inside it, unpublishes it, then deletes it. Dry run first, then a typed-confirmation Live run.
// @match        *://*/Admin/*
// @match        *://*/admin/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @noframes
// @grant        none
// ==/UserScript==

/*
 * For every listed category it does what a person has to do by hand, in order:
 *   1. Clear the content inside it (unpublish all items, then delete them; repeats until the list is empty)
 *   2. Unpublish the category
 *   3. Delete the category
 * re-reading the module's list after each step to confirm it worked. A category that cannot be emptied
 * is NOT deleted and is reported as "not deleted".
 *
 * Content clearing: News Flash, FAQ, Bids, Jobs, Calendar (events), Agenda Center (agendas, items, default
 * items), Form Center (forms), Facilities (facilities), Quick Links (links), Staff Directory (staff and
 * sub-departments). Document Center / Public Images folders are matched by full path and removed deepest
 * first; documents inside a folder are not cleared (the folder is reported as "not deleted").
 *
 * Safety:
 *   - Only names listed in the workbook are ever touched. Matching is by exact name (ignoring case and
 *     extra spaces). A name that matches more than one category is skipped as ambiguous.
 *   - Optional "Only names starting with" filter: anything that does not start with it is blocked.
 *   - Dry run changes nothing. Live run names the site and the count, and requires typing DELETE.
 *
 * Layout: 1. ENGINE (no UI; moves into the extension unchanged)   2. UI
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.RelayDestroy) return;

  // =====================================================================================
  // 1. ENGINE
  // =====================================================================================
  const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const norm = s => clean(s).toLowerCase();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const parseHtml = t => new DOMParser().parseFromString(t, 'text/html');
  const Q = '?';

  // ---- Requests (shared block: keep identical in create.user.js and destroy.user.js) ----
  // Every request goes through http(). A slow site, an expired session or an error page must never be read
  // as "nothing here". So:
  //   - each request has a time limit; reads (GET) are retried with a growing pause, writes are not;
  //   - a request that lands on a sign-in page (or another host) throws RelayStop, which ends the whole run;
  //   - Central's "Are you still logged in?" prompt is answered (or the user is asked to answer it) first.
  const REQUEST_TIMEOUT_MS = 90000;
  class RelayStop extends Error { constructor(m) { super(m); this.name = 'RelayStop'; this.fatal = true; } }
  let netNotice = () => {}; // the open tool's log; set by the UI
  const isSignInUrl = u => {
    try { const x = new URL(u, location.href); return x.host !== location.host || /log-?in|sign-?in/i.test(x.pathname); }
    catch (e) { return false; }
  };
  async function answerSessionPrompt() {
    const up = () => { const m = document.getElementById('cp-session-timeout-modal'); return !!(m && m.getClientRects().length && getComputedStyle(m).visibility !== 'hidden'); };
    if (!up()) return;
    // Not clicked for the user: Central's "Refresh Session" opens a popup, which Chrome blocks unless a person
    // clicks; the site then shows a native alert that freezes the page (and the run) until someone closes it.
    netNotice('PAUSED: Central is asking whether you are still logged in. Click "Refresh Session" on the page; the run carries on by itself after that (it waits up to 10 minutes).');
    const t0 = Date.now();
    while (up() && Date.now() - t0 < 600000) await sleep(1000);
    if (up()) throw new RelayStop('The "still logged in?" prompt was not answered within 10 minutes. Run stopped.');
  }
  async function http(url, opts) {
    opts = opts || {};
    const tries = opts.retry || ((opts.method || 'GET').toUpperCase() === 'GET' ? 3 : 1); // retry: for read-only POSTs
    for (let attempt = 1; ; attempt++) {
      await answerSessionPrompt();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
      let r, text;
      try {
        r = await fetch(url, Object.assign({ credentials: 'same-origin', redirect: 'follow' }, opts, { signal: ctl.signal }));
        text = await r.text();
      } catch (e) {
        clearTimeout(timer);
        if (attempt < tries) { await sleep(2500 * attempt); continue; }
        throw new Error(e.name === 'AbortError'
          ? 'The site did not answer within ' + (REQUEST_TIMEOUT_MS / 1000) + ' s (' + url + ')' + (tries > 1 ? ' after ' + tries + ' tries' : '')
          : 'Request failed (' + e.message + ') for ' + url + '. If the session ended, sign in again.');
      }
      clearTimeout(timer);
      if (r.status === 401 || isSignInUrl(r.url)) throw new RelayStop('Signed out of Central (a request ended on ' + r.url + '). Sign in again and re-run; nothing after this point was done.');
      if (r.status >= 500 && attempt < tries) { await sleep(2500 * attempt); continue; }
      return { text, url: r.url, status: r.status, ok: r.ok };
    }
  }
  // An HTML page that is Central's error screen rather than the page asked for.
  const isErrorPage = doc => /an error has occurred/i.test([doc.title].concat([...doc.querySelectorAll('h1,h2,h3')].map(h => h.textContent)).join(' '));
  // ---- end shared block ----
  const isClassic = u => /\/Admin\/Classic\.aspx/i.test(u);

  // Legacy (.aspx) pages bounce a plain fetch to Classic.aspx; a real navigation in a hidden frame does not.
  function loadFrame(path) {
    return new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:-9999px;top:0;width:900px;height:700px;visibility:hidden';
      const timer = setTimeout(() => { f.remove(); reject(new Error('Timed out loading ' + path)); }, 20000);
      f.onload = () => {
        clearTimeout(timer);
        let doc;
        try { doc = f.contentDocument; } catch (e) { f.remove(); return reject(e); }
        resolve({ doc, url: f.contentWindow.location.href, close: () => f.remove() });
      };
      f.src = path;
      document.body.append(f);
    });
  }
  // Any page read here must be the page asked for: a sign-in page stops the run, an error page throws.
  // (Otherwise "no rows found" on the wrong page would read as "already gone" / "destroyed".)
  async function getDoc(path) {
    const x = await http(path);
    let p;
    if (x.ok && !isClassic(x.url)) p = { doc: parseHtml(x.text), url: x.url, close() {} };
    else if (x.status === 404) throw new Error('Module not available on this site (404)');
    else p = await loadFrame(path);
    if (p.url && isSignInUrl(p.url)) { p.close(); throw new RelayStop('Signed out of Central (' + path + ' opened the sign-in page). Sign in again and re-run.'); }
    if (isErrorPage(p.doc)) { p.close(); throw new Error('The site showed "An error has occurred" for ' + path); }
    return p;
  }
  // A page fetched for its HTML (not through getDoc) gets the same checks.
  function pageFrom(x, what) {
    if (!x.ok) throw new Error(what + ' did not load (HTTP ' + x.status + ')');
    const doc = parseHtml(x.text);
    if (isErrorPage(doc)) throw new Error('The site showed "An error has occurred" for ' + what);
    return doc;
  }
  // A write the engine sends: an HTTP error is noted (the next pass re-reads and retries), not ignored.
  async function sent(p, notes, what) {
    const r = await p;
    if (r && r.ok === false && notes) notes.push(what + ' request failed (HTTP ' + r.status + ')');
    return r;
  }
  // Run fn(doc) against a freshly loaded page, always closing any frame.
  async function withDoc(path, fn) {
    const p = await getDoc(path);
    try { return await fn(p.doc); } finally { p.close(); }
  }
  const post = (url, body, extraHeaders) => http(url, { method: 'POST', body, headers: extraHeaders });
  const ajaxForm = obj => ({ body: new URLSearchParams(obj).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } });

  // Every module handler returns:
  //   list()            -> [{ id, name, published }]   published: true | false | null (unknown)
  //   unpublish(id)     -> performs the unpublish step
  //   remove(id)        -> performs the delete step
  //   clearItems(id,log)-> optional; empties the category, returns { cleared, remaining }
  // The engine re-lists after each step to verify.

  // Frame that stays open so a page's own scripts can be driven (used where the page posts its own forms).
  function openFrame(path) {
    return new Promise((resolve, reject) => {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:-9999px;top:0;width:1200px;height:900px;visibility:hidden';
      const timer = setTimeout(() => { f.remove(); reject(new Error('Timed out loading ' + path)); }, 25000);
      f.onload = () => { clearTimeout(timer); resolve(f); };
      f.src = path;
      document.body.append(f);
    });
  }
  const afterLoad = (f, ms) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Page did not respond')), ms || 20000);
    f.onload = () => { clearTimeout(t); setTimeout(resolve, 900); };
  });

  // Generic content sweep for modules with a checkbox bulk form. state() -> { pub:[ids], unpub:[ids], bulk(action, field, ids) }.
  // Unpublishes everything published, deletes everything unpublished, re-reads, and repeats until nothing is left.
  // RELAY FIX: item lists can be paged, so the next page can bring back the same NUMBER of rows with different
  // items. A pass only counts as stuck when the very same item ids come back; after three stuck passes (with a
  // growing pause, for a slow site) the loop stops and what is left is reported. "cleared" counts items that
  // were seen and are gone, not requests sent.
  async function clearLoop(state, maxPasses) {
    state.notes = state.notes || [];
    const seen = new Set();
    let prev = '', stuck = 0, s = null;
    for (let pass = 0; pass < (maxPasses || 400); pass++) {
      s = await state();
      const ids = s.pub.concat(s.unpub);
      ids.forEach(i => seen.add(i));
      if (!ids.length) break;
      const key = ids.slice().sort().join(',');
      if (key === prev) { if (++stuck >= 3) break; await sleep(1500 * stuck); }
      else stuck = 0;
      prev = key;
      if (s.pub.length) { await sent(s.bulk('Unpublish', 'cboxPublished', s.pub), state.notes, 'Unpublish'); s = await state(); s.pub.concat(s.unpub).forEach(i => seen.add(i)); }
      if (s.unpub.length) await sent(s.bulk('Delete', 'cboxUnpublished', s.unpub), state.notes, 'Delete');
      await sleep(250);
    }
    const f = s && !(s.pub.length + s.unpub.length) ? s : await state();
    const left = f.pub.length + f.unpub.length;
    return { cleared: Math.max(seen.size - left, 0), remaining: left, why: whyOf(state) };
  }
  // A handler can push human-readable reasons (why an item was left in place) onto state.notes.
  const whyOf = state => [...new Set(state.notes || [])].slice(0, 5).join('; ');
  const stripCbox = fd => { [...new Set([...fd.keys()])].filter(k => /^cbox/.test(k)).forEach(k => fd.delete(k)); return fd; };
  const cboxVals = (root, name) => [...root.querySelectorAll('input[name="' + name + '"]')].map(c => c.value);

  // ---- Agenda Center (MVC) ----
  const agenda = {
    id: 'agenda', label: 'Agenda Center', aliases: ['agendacenter', 'agenda'], pathRe: /\/agendacenter/i,
    async list() {
      // The sidebar only lists published categories, so read the main list: one .item row per category.
      return withDoc('/Admin/AgendaCenter', doc => [...doc.querySelectorAll('input[name=cboxPublishedCategory], input[name=cboxUnpublishedCategory]')].map(c => {
        const a = (c.closest('.item') || c.parentElement).querySelector('h3 a');
        return { id: c.value, name: clean(a ? a.textContent : ''), published: c.name === 'cboxPublishedCategory' };
      }));
    },
    async unpublish(id) { return post('/Admin/AgendaCenter/Category/BulkUnpublish/' + Q + 'categoryIDs=,' + id); },
    async remove(id) { return post('/Admin/AgendaCenter/Category/BulkDelete/' + Q + 'categoryIDs=' + id); },
    // The agenda/item bulk endpoints only work when the page posts its own form, so this drives the category
    // page's own bulk functions in a hidden frame: unpublish agendas, delete agendas (which deletes their
    // items), then delete the loose items and default items.
    // RELAY FIX: progress is judged by which checkboxes (ids) are on the page, not by their counts; a page
    // that does not reload in time is noted and the page is reloaded, instead of silently ending the clear
    // and reporting the count from before the last action.
    async clearItems(id) {
      const url = '/Admin/AgendaCenter/Category/Detail/' + id;
      const f = await openFrame(url);
      const notes = [], seen = new Set();
      let prev = '', stuck = 0, slow = 0;
      const read = () => {
        if (isSignInUrl(f.contentWindow.location.href)) throw new RelayStop('Signed out of Central while clearing Agenda Center. Sign in again and re-run.');
        const d = f.contentDocument;
        if (isErrorPage(d)) throw new Error('The site showed "An error has occurred" on the Agenda category page');
        const boxes = re => [...d.querySelectorAll('input[type=checkbox][name]')].filter(c => re.test(c.name));
        const r = { pubA: boxes(/^cboxPublishedAgenda$/), unpubA: boxes(/^cboxUnpublishedAgenda$/), items: boxes(/^cbox(?!Default)\w*Items$/), defs: boxes(/^cboxDefaultItems$/) };
        r.all = r.pubA.concat(r.unpubA, r.items, r.defs);
        r.all.forEach(c => seen.add(c.name + ':' + c.value));
        return r;
      };
      const reload = async () => { const nav = afterLoad(f, 45000); f.contentWindow.location.href = url; await nav; };
      let b;
      try {
        for (let pass = 0; pass < 300; pass++) {
          await sleep(1200);
          b = read();
          if (!b.all.length) break;
          const key = b.all.map(c => c.name + ':' + c.value).sort().join(',');
          if (key === prev) { if (++stuck >= 3) break; await sleep(1500 * stuck); }
          else stuck = 0;
          prev = key;
          const w = f.contentWindow, d = f.contentDocument;
          w.confirm = () => true; w.alert = () => {};
          const act = async (list, tabId, fn) => {
            if (tabId) { const t = d.getElementById(tabId); if (t) t.click(); }
            list.forEach(c => { c.checked = true; });
            const nav = afterLoad(f, 45000);
            fn();
            await nav;
          };
          try {
            if (b.pubA.length) await act(b.pubA, null, () => w.agendaBulkActionsEx('unpublish', id, true, false, false, 'x'));
            else if (b.unpubA.length) await act(b.unpubA, null, () => w.agendaBulkActionsEx('delete', id, true, false, false, 'x'));
            else if (b.items.length) await act(b.items, 'lnkItems', () => w.itemBulkActionsEx('delete', id, true));
            else await act(b.defs, 'lnkDefaultItems', () => w.itemBulkActionsEx('delete', id, true));
          } catch (e) {
            if (e.fatal) throw e;
            notes.push('the Agenda page did not finish reloading in time (' + e.message + ')');
            if (++slow >= 4) break;
            try { await reload(); } catch (e2) { if (e2.fatal) throw e2; }
          }
        }
        if (b && b.all.length) { try { await reload(); await sleep(1200); } catch (e) { if (e.fatal) throw e; } b = read(); }
      } finally { f.remove(); }
      const remaining = b ? b.all.length : 0;
      return { cleared: Math.max(seen.size - remaining, 0), remaining, why: [...new Set(notes)].slice(0, 3).join('; ') };
    },
  };

  // ---- Form Center (MVC) ----
  const formcenter = {
    id: 'formcenter', label: 'Form Center', aliases: ['formcenter'], pathRe: /\/formcenter/i,
    async list() {
      return withDoc('/Admin/FormCenter', doc => {
        const state = new Map();
        doc.querySelectorAll('input[name=cboxPublishedCategory]').forEach(c => state.set(c.value, true));
        doc.querySelectorAll('input[name=cboxUnpublishedCategory]').forEach(c => state.set(c.value, false));
        const seen = new Map();
        doc.querySelectorAll('h3 a[href*="/Category/Detail/"]').forEach(a => {
          const id = (a.getAttribute('href').match(/Detail\/(\d+)/) || [])[1];
          if (id && !seen.has(id)) seen.set(id, { id, name: clean(a.textContent), published: state.has(id) ? state.get(id) : null });
        });
        return [...seen.values()];
      });
    },
    async unpublish(id) { const a = ajaxForm({ bulkActionCategoryIDList: id + ',' }); return post('/Admin/FormCenter/Category/BulkUnpublish', a.body, a.headers); },
    async remove(id) { const a = ajaxForm({ bulkActionCategoryIDList: id + ',' }); return post('/Admin/FormCenter/Category/BulkDelete', a.body, a.headers); },
    // Forms in the category. The category page lists them with cboxPublishedItem / cboxUnpublishedItem and the
    // page's own bulk buttons post itemActionIDList + categoryID to Item/BulkUnpublish and Item/BulkDelete.
    // Forms in the category's archive are not handled here.
    clearItems(id) {
      const state = async () => {
        const doc = pageFrom(await http('/Admin/FormCenter/Category/Detail/' + id), 'Form Center category page');
        return {
          pub: cboxVals(doc, 'cboxPublishedItem'), unpub: cboxVals(doc, 'cboxUnpublishedItem'),
          bulk: (action, field, ids) => { const a = ajaxForm({ itemActionIDList: ids.join(',') + ',', categoryID: id }); return post('/Admin/FormCenter/Item/Bulk' + action, a.body, a.headers); },
        };
      };
      return clearLoop(state);
    },
  };

  // ---- Facilities (MVC) ----
  // Each row carries a "possible actions" bit value (1 publish, 2 unpublish, 16 delete, ...) that the
  // page posts back with the action.
  const facilities = {
    id: 'facilities', label: 'Facilities', aliases: ['facilities', 'facility'], pathRe: /\/facilities/i,
    async list() {
      return withDoc('/Admin/Facilities', doc => [...doc.querySelectorAll('input[name=categoryBulkActionSelectOne]')].map(c => {
        const row = c.closest('.item') || c.parentElement;
        const flags = parseInt((row.querySelector('input[name=hdnCategoryPossibleBulkActions]') || {}).value, 10);
        const a = row.querySelector('h3 a');
        return { id: c.value, name: clean(a ? a.textContent : ''), published: isNaN(flags) ? null : !!(flags & 2), flags };
      }));
    },
    async act(id, bulkAction) {
      const row = (await this.list()).find(c => c.id === id);
      if (!row) throw new Error('Category not found');
      const q = 'id=&ids=' + id + '&possibleActionsValues=' + row.flags + '&bulkAction=' + bulkAction;
      await http('/Admin/Facilities/Category/CanDoBulkAction' + Q + q + '&_=' + Date.now(), { headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      const a = ajaxForm({ id: '', ids: id, possibleActionsValues: row.flags, bulkAction, refreshOnly: 'false' });
      return post('/Admin/Facilities/Category/DoBulkAction', a.body, a.headers);
    },
    unpublish(id) { return this.act(id, 2); },
    remove(id) { return this.act(id, 16); },
    // Facilities in the category. The category page lists each with categoryBulkActionSelectOne and a
    // possible-actions flag (bit 2 = can unpublish, i.e. published). Per facility the page posts
    // Item/UpdateStatus (statusID 10 = unpublish), then Item/CanBeDeleted and Item/Delete.
    // Facilities with reservations or sub-facilities report Deletable != 0 and are left in place.
    clearItems(id) {
      const notes = [];
      const state = async () => {
        const doc = pageFrom(await http('/Admin/Facilities/Category/Detail/' + id), 'Facilities category page');
        const pub = [], unpub = [];
        doc.querySelectorAll('input[name=categoryBulkActionSelectOne]').forEach(c => {
          const row = c.closest('.item') || c.parentElement;
          const f = parseInt((row.querySelector('input[name=hdnCategoryPossibleBulkActions]') || {}).value, 10);
          ((f & 2) ? pub : unpub).push(c.value);
        });
        return {
          pub, unpub,
          bulk: async (action, field, ids) => {
            for (const fid of ids) {
              if (action === 'Unpublish') {
                const a = ajaxForm({ id: fid, screenFrom: 'ItemList', statusID: 10, categoryID: id, isParentFacility: 'False', seoName: '', isAllCategoriesSearch: 'false', pageNumber: 1 });
                await sent(post('/Admin/Facilities/Item/UpdateStatus/', a.body, a.headers), notes, 'Unpublish facility ' + fid);
              } else {
                const a = ajaxForm({});
                const c = await post('/Admin/Facilities/Item/CanBeDeleted/' + fid, a.body, a.headers);
                let code = 0;
                try { code = JSON.parse(c.text || '{}').Deletable; } catch (e) { code = -1; }
                if (code === 0) await sent(post('/Admin/Facilities/Item/Delete/' + fid, a.body, a.headers), notes, 'Delete facility ' + fid);
                else notes.push('facility ' + fid + ' cannot be deleted (has sub-facilities or reservations; site code ' + code + ')');
              }
            }
          },
        };
      };
      state.notes = notes;
      return clearLoop(state);
    },
  };

  // ---- Jobs (WebForms; checkbox bulk form) ----
  const jobs = {
    id: 'jobs', label: 'Jobs', aliases: ['jobs', 'job', 'jobpostings', 'jobposting'], pathRe: /\/jobs/i,
    async list() {
      return withDoc('/Admin/Jobs.aspx', doc => {
        const state = new Map();
        doc.querySelectorAll('input[name=cboxPublished]').forEach(c => state.set(c.value, true));
        doc.querySelectorAll('input[name=cboxUnpublished]').forEach(c => state.set(c.value, false));
        const seen = new Map();
        doc.querySelectorAll('a[onclick*="displayItemList"]').forEach(a => {
          const id = ((a.getAttribute('onclick') || '').match(/displayItemList\(\s*([1-9]\d*)/) || [])[1];
          if (id && !seen.has(id)) seen.set(id, { id, name: clean(a.textContent), published: state.has(id) ? state.get(id) : null });
        });
        return [...seen.values()];
      });
    },
    async bulk(action, field, id) {
      return withDoc('/Admin/Jobs.aspx', doc => {
        const fd = new FormData(doc.getElementById('aspnetForm'));
        fd.delete('cboxPublished'); fd.delete('cboxUnpublished');
        fd.set('strBulkAction', action); fd.append(field, id);
        return post('/admin/JobsII.aspx', fd);
      });
    },
    unpublish(id) { return this.bulk('UnpublishCat', 'cboxPublished', id); },
    remove(id) { return this.bulk('DeleteCat', 'cboxUnpublished', id); },
    // Job postings in the category: the category's own list page carries the same checkbox bulk form.
    clearItems(id) {
      const state = () => withDoc('/Admin/Jobs.aspx' + Q + 'CID=' + id, doc => {
        const form = doc.getElementById('aspnetForm');
        if (!form) throw new Error('Jobs list did not load');
        const base = new FormData(form);
        return {
          pub: cboxVals(doc, 'cboxPublished'), unpub: cboxVals(doc, 'cboxUnpublished'),
          bulk: (action, field, ids) => { const fd = stripCbox(new FormData(form)); fd.set('strBulkAction', action); ids.forEach(i => fd.append(field, i)); return post('/admin/JobsII.aspx' + Q + 'CID=' + id, fd); },
        };
      });
      return clearLoop(state);
    },
  };

  // ---- Calendar (WebForms; quick-edit postback) ----
  const calendar = {
    id: 'calendar', label: 'Calendar', aliases: ['calendar', 'calendars'], pathRe: /\/calendar/i,
    async list() {
      return withDoc('/Admin/Calendar.aspx', doc => {
        const seen = new Map();
        doc.querySelectorAll('a[onclick*="displayItemList"]').forEach(a => {
          const id = ((a.getAttribute('onclick') || '').match(/displayItemList\(\s*([1-9]\d*)/) || [])[1];
          if (id && !seen.has(id) && clean(a.textContent)) seen.set(id, { id, name: clean(a.textContent), published: null });
        });
        return [...seen.values()];
      });
    },
    async quick(action, id) {
      return withDoc('/Admin/Calendar.aspx', doc => {
        const fd = new FormData(doc.getElementById('aspnetForm'));
        fd.set('quickEditAction', 'calendar' + action); fd.set('eventID', '0'); fd.set('calendarID', id);
        fd.set('ysnArchShowForce', '-1'); fd.set('strBulkAction', '');
        fd.set('__EVENTTARGET', 'ctl00$ctl00$adminContent$pageContent$calendarAdmin$contentUpdatePanel'); fd.set('__EVENTARGUMENT', '');
        return post('/admin/calendar.aspx' + Q + 'CID=' + id, fd);
      });
    },
    unpublish(id) { return this.quick('Unpublish', id); },
    remove(id) { return this.quick('Delete', id); },
    // Events in the calendar. Recurring series may need a series choice the page asks for; anything that
    // cannot be removed this way is left and reported.
    clearItems(id) {
      const url = '/admin/calendar.aspx' + Q + 'CID=' + id;
      // The default list hides past events ("Previous" view option). Posting the view-options form with
      // Previous ticked brings them into the list so they can be cleared too.
      const state = async () => {
        const r = await withDoc('/Admin/Calendar.aspx' + Q + 'CID=' + id, doc => {
          const form = doc.getElementById('aspnetForm');
          if (!form) throw new Error('Calendar list did not load');
          const fd = new FormData(form);
          // A ticked checkbox posts as the pair true,false (checkbox then its hidden companion); a lone true is ignored.
          fd.delete('Previous'); fd.append('Previous', 'true'); fd.append('Previous', 'false'); fd.set('fromViewOptions', '1');
          return post(url, fd);
        });
        const doc = pageFrom(r, 'Calendar event list');
        const form = doc.getElementById('aspnetForm');
        if (!form) throw new Error('Calendar list did not load');
        return {
          pub: cboxVals(doc, 'cboxPublished'), unpub: cboxVals(doc, 'cboxUnpublished'),
          bulk: (action, field, ids) => { const fd = stripCbox(new FormData(form)); fd.delete('Previous'); fd.append('Previous', 'true'); fd.append('Previous', 'false'); fd.set('strBulkAction', action); fd.set('quickEditAction', ''); ids.forEach(i => fd.append(field, i)); return post(url, fd); },
        };
      };
      return clearLoop(state);
    },
  };

  // ---- Legacy list-form modules (Bids, FAQ, News Flash): post the list page's own form ----
  function legacy(cfg) {
    return Object.assign({}, cfg, {
      async list() {
        return withDoc(cfg.path, doc => {
          const seen = new Map();
          doc.querySelectorAll(cfg.rowSel).forEach(a => {
            const id = (a.getAttribute('onclick').match(cfg.idRe) || [])[1];
            if (!id || seen.has(id)) return;
            const sel = a.closest('li, tr, div') && [...a.closest('li, tr, div').querySelectorAll('select')].find(s => [...s.options].some(o => /^(un)?publish$/i.test(o.text.trim())));
            const published = sel ? [...sel.options].some(o => /^unpublish$/i.test(o.text.trim())) : null;
            seen.set(id, { id, name: clean(a.textContent).replace(/^\*\s*/, ''), published });
          });
          return [...seen.values()];
        });
      },
      async step(strPage, id) {
        return withDoc(cfg.path, doc => {
          const form = doc.querySelector(cfg.form);
          if (!form) throw new Error('Module page did not load as expected');
          const fd = new FormData(form);
          Object.entries(cfg.fields(strPage, id)).forEach(([k, v]) => fd.set(k, v));
          return post(cfg.post, fd);
        });
      },
      unpublish(id) { return this.step(cfg.unpublishPage, id); },
      remove(id) { return this.step(cfg.deletePage, id); },
      // Items in the category: post the list page's form to open the category's item list, which carries
      // its own bulk-action form (strBulkAction + cboxPublished / cboxUnpublished).
      clearItems(id) {
        const state = async () => {
          const r = await withDoc(cfg.path, doc => {
            const form = doc.querySelector(cfg.form);
            if (!form) throw new Error('Module page did not load as expected');
            const fd = new FormData(form);
            Object.entries(cfg.itemList(id)).forEach(([k, v]) => fd.set(k, v));
            return post(cfg.post, fd);
          });
          const doc = pageFrom(r, cfg.label + ' item list');
          const bf = [...doc.forms].find(f => f.querySelector('input[name^=cbox]'));
          // No checkboxes is only 'empty' when this is really the module's page; anything else is an error.
          if (!bf) {
            if (!doc.querySelector('input[name=strPage], input[name=strAction], input[name=strBulkAction]')) throw new Error(cfg.label + ' item list did not load as expected');
            return { pub: [], unpub: [], bulk: null };
          }
          return {
            pub: cboxVals(bf, 'cboxPublished'), unpub: cboxVals(bf, 'cboxUnpublished'),
            bulk: (action, field, ids) => { const fd = stripCbox(new FormData(bf)); fd.set('strBulkAction', action); ids.forEach(i => fd.append(field, i)); return post(cfg.post, fd); },
          };
        };
        return clearLoop(state);
      },
    });
  }

  const bids = legacy({
    id: 'bids', label: 'Bids', aliases: ['bids', 'bid', 'bidpostings', 'bidposting'], pathRe: /\/bids/i,
    path: '/Admin/Bids.aspx', post: '/admin/Bids.aspx', form: 'form[name="frmBidCategory"]',
    rowSel: 'a[onclick*="BidCategoryModifyDelete"]', idRe: /BidCategoryModifyDelete\(\s*false\s*,\s*(\d+)/,
    unpublishPage: 'BidCategoryUnpublish', deletePage: 'BidCategoryDelete',
    fields: (page, id) => ({ strPage: page, ysnSave: '1', lngBidCategoryID: id }),
    itemList: id => ({ strPage: 'BidItemList', lngBidCategoryID: id }),
  });
  const faq = legacy({
    id: 'faq', label: 'FAQ', aliases: ['faq', 'faqs'], pathRe: /\/faq/i,
    path: '/Admin/FAQ.aspx', post: '/admin/FAQ.aspx', form: 'form[name="frmFAQTopicList"]',
    rowSel: 'a[onclick*="FAQTopicModifyDelete"]', idRe: /FAQTopicModifyDelete\(\s*(\d+)/,
    unpublishPage: 'CategoryUnpublish', deletePage: 'CategoryDelete',
    fields: (page, id) => ({ strPage: page, ysnSave: '1', lngFAQTopicID: id }),
    itemList: id => ({ strPage: 'ItemList', lngFAQTopicID: id }),
  });
  const newsflash = legacy({
    id: 'newsflash', label: 'News Flash', aliases: ['newsflash', 'news', 'civicalerts'], pathRe: /\/civicalerts|\/newsflash/i,
    path: '/Admin/CivicAlerts.aspx', post: '/admin/CivicAlerts.aspx', form: 'form[name="frmAlertDetail"]',
    rowSel: 'a[onclick*="CallAlertCategoryDetail"]', idRe: /CallAlertCategoryDetail\(\s*(\d+)/,
    unpublishPage: 'CivicAlertCategoryUnpublish', deletePage: 'CivicAlertCategoryDelete',
    fields: (page, id) => ({ strPage: page, ysnSave: '1', ysnDeleted: '0', lngCivicAlertCategoryID: id }),
    itemList: id => ({ strPage: 'CivicAlertItemList', lngCivicAlertCategoryID: id }),
  });

  // ---- Staff Directory (legacy tree) ----
  // Departments are the categories and staff are the items. Everything is posted through one form
  // (frmCityDepartmentDetail) to /admin/Directory.aspx with strPage = CategoryUnpublish / CategoryDelete /
  // ItemUnpublish / ItemDelete. Children of a department (staff and sub-departments) come from a loader
  // endpoint. Status codes in the tree: 40 published, 10 unpublished.
  const SD_IMAGES = '/common/images/StaffDirectory/';
  const staffdirectory = {
    id: 'staffdirectory', label: 'Staff Directory', aliases: ['staffdirectory', 'staff', 'directory', 'departments', 'department'], pathRe: /\/directory/i,
    _base: null,
    async base() {
      if (this._base && Date.now() - this._base.at < 240000) return this._base;
      const b = await withDoc('/Admin/Directory.aspx', doc => {
        const form = doc.querySelector('form[name="frmCityDepartmentDetail"]');
        if (!form) throw new Error('Staff Directory page did not load as expected');
        return { entries: [...new FormData(form).entries()], moduleId: (form.elements.lngResourceID || {}).value || '4', at: Date.now() };
      });
      return (this._base = b);
    },
    async act(o) {
      const b = await this.base();
      const fd = new FormData();
      b.entries.forEach(([k, v]) => fd.append(k, v));
      Object.entries(o).forEach(([k, v]) => fd.set(k, String(v)));
      return post('/admin/Directory.aspx', fd);
    },
    async children(parent, level) {
      const b = await this.base();
      const u = '/Common/Admin/CityDirectory/AJAX-Loader.ashx' + Q + new URLSearchParams({
        nodeParent: parent, level: level || 3, moduleID: b.moduleId, imagesPath: SD_IMAGES, usageFlag: 3,
        extraParam1: 0, extraParam2: 0, nodeName: 'DIV', hasItems: 1, isPersonal: 0,
      });
      const x = await http(u);
      if (!x.ok) throw new Error('Staff Directory list did not load (' + x.status + ')');
      if (/an error has occurred/i.test(x.text)) throw new Error('The site showed "An error has occurred" for the Staff Directory list');
      const doc = parseHtml('<div>' + x.text + '</div>');
      return [...doc.querySelectorAll('div[id^=div]')].map(e => {
        const a = e.querySelector('a[onmouseover]');
        const m = (a ? a.getAttribute('onmouseover') : '').match(/add(?:Item)?SubMenus\(\s*1,\s*\d+,\s*'((?:[^'\\]|\\.)*)'/);
        const st = parseInt(e.getAttribute('cnstatus'), 10);
        return { id: e.id.replace(/^div(Item)?/, ''), item: /^divItem/.test(e.id), name: m ? clean(m[1].replace(/\\'/g, "'")) : '', published: st === 40 ? true : st === 10 ? false : null };
      });
    },
    async list() { this._base = null; return (await this.children(0, 1)).filter(c => !c.item).map(c => ({ id: c.id, name: c.name, published: c.published })); },
    unpublish(id) { return this.act({ strPage: 'CategoryUnpublish', lngCityDepartmentID: id, intParentID: 0, intMenuItemType: 1, ysnSave: 1, lngContainerID: '' }); },
    remove(id) { return this.act({ strPage: 'CategoryDelete', lngCityDepartmentID: id, intParentID: 0, ysnSave: 1, lngContainerID: '' }); },
    // Staff and sub-departments inside a department. Sub-departments are emptied and removed first
    // (depth first); staff are unpublished, then deleted.
    // RELAY FIX: up to three passes (with a pause) while anything is left, and failed requests are reported.
    async clearItems(id) {
      let cleared = 0;
      const notes = [];
      const clearDept = async (dept, depth) => {
        if (depth > 8) return;
        for (const k of await this.children(dept)) {
          if (k.item) {
            if (k.published !== false) await sent(this.act({ strPage: 'ItemUnpublish', lngCityEmployeeID: k.id, lngCityDepartmentID: dept, intParentID: dept, lngContainerID: '', intTriggeredFrom: 0, intMenuItemType: 2, ysnSave: 1 }), notes, 'Unpublish staff ' + k.id);
            await sent(this.act({ strPage: 'ItemDelete', lngCityEmployeeID: k.id, lngCityDepartmentID: dept, intParentID: dept, lngContainerID: '', intTriggeredFrom: 0, ysnSave: 1 }), notes, 'Delete staff ' + k.id);
          } else {
            await clearDept(k.id, depth + 1);
            if (k.published !== false) await sent(this.act({ strPage: 'CategoryUnpublish', lngCityDepartmentID: k.id, intParentID: dept, intMenuItemType: 1, ysnSave: 1, lngContainerID: '' }), notes, 'Unpublish sub-department ' + k.id);
            await sent(this.act({ strPage: 'CategoryDelete', lngCityDepartmentID: k.id, intParentID: dept, ysnSave: 1, lngContainerID: '' }), notes, 'Delete sub-department ' + k.id);
          }
          cleared++;
        }
      };
      let remaining = 0;
      for (let pass = 0; pass < 3; pass++) {
        await clearDept(id, 0);
        remaining = (await this.children(id)).length;
        if (!remaining) break;
        await sleep(1500 * (pass + 1));
      }
      return { cleared, remaining, why: [...new Set(notes)].slice(0, 5).join('; ') };
    },
  };

  // Quick Links: same legacy list-form pattern, but the form uses strAction / intQLCategoryID.
  // A category cannot be deleted while it holds links, so contents are cleared first.
  const quicklinks = legacy({
    id: 'quicklinks', label: 'Quick Links', aliases: ['quicklinks', 'quicklink'], pathRe: /\/quicklinks/i,
    path: '/Admin/QuickLinks.aspx', post: '/admin/quicklinks.aspx', form: 'form[name="frmQLCategoryList"]',
    rowSel: 'a[onclick*="categoryDetails"]', idRe: /categoryDetails\(\s*(\d+)/,
    unpublishPage: 'qlCategoryUnpublish', deletePage: 'qlCategoryDelete',
    fields: (page, id) => ({ strAction: page, ysnSave: '1', intQLCategoryID: id, lngContainerID: '' }),
    itemList: id => ({ strAction: 'qlLinkList', intQLCategoryID: id, ysnSave: '0', lngContainerID: '' }),
  });

  // ---- Document Center / Public Images folders ----
  // The folder tree is served by POST /admin/DocumentCenter/Folder/_AjaxLoadingReact?type=0 with a JSON body
  // {value: parentId, expandTree, loadSource, selectedFolder}; it returns the direct children
  // (Text, Value, LoadOnDemand, ParentID). Folder/Unpublish/{id} and Folder/Delete/{id} are the page's own
  // calls. Delete answers {Children, Successful}; Children=true means the folder still has contents and was
  // kept. Names are full paths below the root ("A/B/C"), so folders are matched by path, and the engine
  // removes the deepest paths first. Documents inside a folder are not cleared (a folder with documents is
  // reported as not deleted).
  const FOLDER_JSON = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json; charset=UTF-8' };
  async function folderKids(parent, loadSource) {
    const r = await http('/admin/DocumentCenter/Folder/_AjaxLoadingReact?type=0', {
      method: 'POST', headers: FOLDER_JSON,
      body: JSON.stringify({ value: String(parent), expandTree: false, loadSource, selectedFolder: Number(parent) || 1 }),
    });
    if (!r.ok) throw new Error('Folder tree request failed (' + r.status + ')');
    let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('Folder tree returned an unexpected response'); }
    return (j.Data || []).map(d => ({ id: String(d.Value), name: clean(d.Text), more: !!d.LoadOnDemand }));
  }
  function folderModule(cfg) {
    return {
      id: cfg.id, label: cfg.label, aliases: cfg.aliases, pathRe: /\/documentcenter/i, deepestFirst: true,
      async root() {
        if (cfg.loadSource === 0) return '1';
        try {
          const r = await http('/admin/DocumentCenter/Folder/_AjaxLoadingReact?root=1&type=1', { method: 'POST', headers: FOLDER_JSON, body: JSON.stringify({ value: '1', expandTree: false, loadSource: cfg.loadSource, selectedFolder: 1 }) });
          const d = JSON.parse(r.text).Data || [];
          if (d[0]) return String(d[0].Value);
        } catch (e) {}
        return '56';
      },
      async list() {
        const root = await this.root();
        const out = [];
        let level = [{ id: root, path: '' }];
        while (level.length && out.length < 20000) {
          const next = [];
          for (let i = 0; i < level.length; i += 6) {
            const got = await Promise.all(level.slice(i, i + 6).map(async p => ({ p, kids: await folderKids(p.id, cfg.loadSource) })));
            got.forEach(({ p, kids }) => kids.forEach(k => {
              const path = p.path ? p.path + '/' + k.name : k.name;
              out.push({ id: k.id, name: path, published: null, parent: p.id });
              if (k.more) next.push({ id: k.id, path });
            }));
          }
          level = next;
        }
        return out;
      },
      // Cheap existence check (one request) so a run does not re-crawl the whole tree after every step.
      async findOne(cat) {
        const kids = await folderKids(cat.parent, cfg.loadSource);
        return kids.some(k => k.id === cat.id) ? cat : undefined;
      },
      // The page asks "is this folder referenced by published links?" before unpublish / delete / archive and
      // shows a confirmation. Here a referenced folder is never removed: it is reported as blocked.
      async guardFolder(id) {
        const u = (cfg.loadSource === 4 ? '/Admin/DocumentCenter/ImageRepositoryReferenceLinks/GetFolderLinks' : '/Admin/DocumentCenter/LinkedFolders/GetLinks') + '?id=' + id;
        const r = await http(u, { headers: { 'X-Requested-With': 'XMLHttpRequest' } });
        const txt = clean(r.text.replace(/<[^>]+>/g, ' '));
        if (r.ok && txt) { const e = new Error('Folder is referenced by published links, so it was left in place: ' + txt.slice(0, 200)); e.blocked = true; throw e; }
      },
      // Documents / images in a folder. Listing: Folder/Document_AjaxBinding (paged). Per item the page checks
      // "referenced on pages?" (LinkedDocuments/GetLinks or ImageRepositoryReferenceLinks/GetLinks), then
      // Document/Unpublish/{id} and Document/Delete/{id}. A referenced item is never removed.
      async clearItems(id) {
        const img = cfg.loadSource === 4;
        const H = { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json', Accept: 'application/json' };
        const list = async () => {
          const r = await http('/Admin/DocumentCenter/Folder/Document_AjaxBinding?renderMode=0&loadSource=' + cfg.loadSource + (img ? '&root=1' : ''), {
            method: 'POST', headers: H,
            body: JSON.stringify({ folderId: Number(id), getDocuments: 1, imageRepo: img, renderMode: 0, loadSource: cfg.loadSource, requestingModuleID: 75, searchString: '', pageNumber: 1, rowsPerPage: 100, sortColumn: 'LastModifiedDate', sortOrder: 1 }),
          });
          if (!r.ok) throw new Error('Could not list documents (' + r.status + ')');
          let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('Document list returned an unexpected response'); }
          return j.Documents || [];
        };
        const refCheck = async d => {
          const r = await http(img ? '/Admin/DocumentCenter/ImageRepositoryReferenceLinks/GetLinks' : '/Admin/DocumentCenter/LinkedDocuments/GetLinks', {
            method: 'POST', body: new URLSearchParams({ documentId: d.ID, listIDs: d.ID }).toString(),
            headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          });
          return r.ok ? clean(r.text.replace(/<[^>]+>/g, ' ')) : '';
        };
        const notes = [], skip = new Set();
        let cleared = 0;
        for (let pass = 0; pass < 200; pass++) {
          const docs = (await list()).filter(d => !skip.has(d.ID));
          if (!docs.length) break;
          for (const d of docs) {
            const label = (d.DisplayName || d.Name || d.ID);
            const refs = await refCheck(d);
            if (refs) { skip.add(d.ID); notes.push('"' + label + '" is referenced by published pages (' + refs.slice(0, 120) + ')'); continue; }
            const act = '?folderID=' + id;
            const h = { 'X-Requested-With': 'XMLHttpRequest' };
            if ((d.Actions || []).includes('Unpublish') || d.StringStatus === 'Published') await post('/Admin/DocumentCenter/Document/Unpublish/' + d.ID + act, '', h);
            const r = await post('/Admin/DocumentCenter/Document/Delete/' + d.ID + act, '', h);
            let ok = r.ok;
            try { const j = JSON.parse(r.text); if (j && j.Successful === false) ok = false; } catch (e) {}
            if (!ok) { skip.add(d.ID); notes.push('"' + label + '" could not be deleted (HTTP ' + r.status + ', status ' + (d.StringStatus || '?') + ')'); continue; }
            cleared++;
          }
          await sleep(250);
        }
        const left = (await list()).length;
        return { cleared, remaining: left, why: [...new Set(notes)].slice(0, 5).join('; ') + (notes.length > 5 ? '; and ' + (notes.length - 5) + ' more' : '') };
      },
      async unpublish(id) { await this.guardFolder(id); return post('/Admin/DocumentCenter/Folder/Unpublish/' + id, '', { 'X-Requested-With': 'XMLHttpRequest' }); },
      async remove(id) {
        await this.guardFolder(id);
        const r = await post('/Admin/DocumentCenter/Folder/Delete/' + id, '', { 'X-Requested-With': 'XMLHttpRequest' });
        try { const j = JSON.parse(r.text); if (j && (j.Children || j.Successful === false)) return { ok: true, kept: true, status: r.status }; } catch (e) {}
        return r;
      },
    };
  }
  const docfolders = folderModule({ id: 'docfolders', label: 'Document Center folders', loadSource: 0, aliases: ['docsallfolders', 'docsfolders', 'documentcenterfolders', 'docfolders', 'documentcenter'] });
  const imgfolders = folderModule({ id: 'imgfolders', label: 'Public Images folders', loadSource: 4, aliases: ['imgsallfolders', 'imgsfolders', 'publicimagesfolders', 'imgfolders', 'publicimages'] });

  const MODULES = [agenda, bids, calendar, faq, facilities, formcenter, jobs, newsflash, quicklinks, staffdirectory, docfolders, imgfolders];
  const byId = id => MODULES.find(m => m.id === id);

  // ---- Workbook parsing (same sheet-name rules as the creator) ----
  const sheetKey = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(categories|category)$/, '');
  const moduleForSheet = sn => MODULES.find(m => m.aliases.includes(sheetKey(sn))) || null;
  const NAME_HEADERS = ['name', 'category', 'categoryname', 'title', 'categorytitle', 'calendarname', 'calendartitle', 'fullpath'];

  function parseWorkbook(buffer, opts) {
    opts = opts || {};
    const wb = XLSX.read(buffer, { type: 'array' });
    const sections = [], ignored = [];
    for (const sn of wb.SheetNames) {
      const mod = opts.forceModule ? byId(opts.forceModule) : moduleForSheet(sn);
      if (!mod) { ignored.push(sn); continue; }
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: false });
      const head = (rows[0] || []).map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));
      const nameIdx = head.findIndex(h => NAME_HEADERS.includes(h));
      const items = [], problems = [];
      if (nameIdx < 0) problems.push('No "Name" column in row 1');
      else for (let i = 1; i < rows.length; i++) {
        let name = clean(rows[i][nameIdx]);
        // Folder sheets give full paths that start with the root ("Home/A/B"); the root row itself is never touched.
        if (mod.deepestFirst) name = clean(name.split('/').map(clean).slice(1).join('/'));
        if (name) items.push({ name, row: i + 1 });
      }
      sections.push({ mod, sheetName: sn, items, problems, live: [], error: '', include: true });
    }
    return { sections, ignored };
  }

  // ---- Planning ----
  // status: delete (found, will be removed) | missing (not on site) | blocked (prefix filter) |
  //         ambiguous (more than one category has this name) | repeat (listed twice in the file)
  function classify(section, prefix) {
    // Sections built from the "Pick from this site" list are bound by category id, not by name,
    // so two categories that share a name can still be picked individually.
    if (section.byId) {
      const pre0 = norm(prefix || '');
      for (const it of section.items) {
        const m = section.live.find(c => c.id === it.id) || null;
        it.match = m; it.detail = '';
        if (m) it.name = m.name;
        it.status = !m ? 'missing' : (pre0 && !norm(m.name).startsWith(pre0)) ? 'blocked' : 'delete';
      }
      const cnt = s => section.items.filter(i => i.status === s).length;
      section.counts = { delete: cnt('delete'), missing: cnt('missing'), blocked: cnt('blocked'), ambiguous: 0, repeat: 0 };
      return section;
    }
    const by = new Map();
    section.live.forEach(c => { const k = norm(c.name); by.set(k, (by.get(k) || []).concat(c)); });
    const seen = new Set();
    const pre = norm(prefix || '');
    for (const it of section.items) {
      const k = norm(it.name);
      const matches = by.get(k) || [];
      it.match = null; it.detail = '';
      if (seen.has(k)) { it.status = 'repeat'; continue; }
      seen.add(k);
      if (pre && !k.startsWith(pre)) it.status = 'blocked';
      else if (!matches.length) it.status = 'missing';
      else if (matches.length > 1) it.status = 'ambiguous';
      else { it.status = 'delete'; it.match = matches[0]; }
    }
    const count = s => section.items.filter(i => i.status === s).length;
    section.counts = { delete: count('delete'), missing: count('missing'), blocked: count('blocked'), ambiguous: count('ambiguous'), repeat: count('repeat') };
    return section;
  }

  async function loadLive(section, prefix) {
    section.error = '';
    try { section.live = await section.mod.list(); } catch (e) { if (e.fatal) throw e; section.error = e.message; section.live = []; }
    return classify(section, prefix);
  }

  // ---- Running ----
  // live=false: dry run (reads only).
  // opts.clearContents (default true): empty each category before unpublishing and deleting it.
  async function runSection(section, live, prefix, log, opts) {
    opts = opts || {};
    const supported = typeof section.mod.clearItems === 'function';
    const clearable = opts.clearContents !== false && supported;
    const results = [];
    const push = (it, status, detail) => {
      results.push({ module: section.mod.label, name: it.name, status, detail: detail || '' });
      if (live && it.status === 'delete') log('  => ' + status + (detail ? ' (' + detail + ')' : ''));
    };
    await loadLive(section, prefix);
    if (section.error) { log(section.mod.label + ': cannot read module - ' + section.error); section.items.forEach(it => push(it, 'error', section.error)); return results; }
    const c = section.counts;
    log(section.mod.label + ': ' + c.delete + ' to destroy, ' + c.missing + ' not found' + (c.blocked ? ', ' + c.blocked + ' blocked by prefix' : '') + (c.ambiguous ? ', ' + c.ambiguous + ' ambiguous' : '') + (c.repeat ? ', ' + c.repeat + ' repeated' : ''));
    for (const it of section.items) {
      if (it.status === 'missing') push(it, 'skipped', 'not found on this site');
      else if (it.status === 'blocked') push(it, 'blocked', 'does not start with "' + prefix + '"');
      else if (it.status === 'ambiguous') push(it, 'blocked', 'more than one category has this name');
      else if (it.status === 'repeat') push(it, 'skipped', 'listed twice in the file');
    }
    const todo = section.items.filter(i => i.status === 'delete');
    // Folders: remove the deepest paths first so parents are empty by the time they are reached.
    if (section.mod.deepestFirst) todo.sort((a, b) => b.name.split('/').length - a.name.split('/').length);
    let n = 0;
    for (const it of todo) {
      n++;
      const cat = it.match;
      if (!live) {
        const base = cat.published === true ? 'unpublish, then delete' : cat.published === false ? 'delete (already unpublished)' : 'unpublish, then delete';
        push(it, 'would destroy', (clearable ? 'clear contents, then ' : supported ? 'contents NOT cleared (option off); ' : 'contents NOT cleared (not supported for this module yet); ') + base);
        continue;
      }
      log(section.mod.label + ' ' + n + '/' + todo.length + ': ' + it.name);
      try {
        const find = async () => section.mod.findOne ? section.mod.findOne(cat) : (await section.mod.list()).find(x => x.id === cat.id);
        let cur = await find();
        if (!cur) { push(it, 'skipped', 'already gone'); continue; }
        let note = '';
        if (clearable) {
          log('  clearing contents...');
          const cr = await section.mod.clearItems(cat.id, log);
          log('  ' + (cr.cleared ? 'removed ' + cr.cleared + ' item(s)' : 'no items found') + (cr.remaining ? ', ' + cr.remaining + ' could not be removed' : '') + (cr.why ? ' - ' + cr.why : ''));
          if (cr.remaining > 0) { push(it, 'not deleted', cr.remaining + ' item(s) could not be cleared' + (cr.cleared ? ' (' + cr.cleared + ' cleared)' : '') + (cr.why ? ' - ' + cr.why : '') + '. Left in place.'); continue; }
          note = cr.cleared ? 'cleared ' + cr.cleared + ' item(s), ' : 'was empty, ';
          cur = await find();
          if (!cur) { push(it, 'destroyed', note + 'removed'); continue; }
        }
        // RELAY FIX: a slow site can show the old state for a moment, so re-check a few times (about 6 s in
        // all) before deciding an unpublish or delete did not take.
        const settle = async done => { let c; for (let i = 0; i < 4; i++) { await sleep(i ? 1000 * i : 300); c = await find(); if (done(c)) break; } return c; };
        if (cur.published !== false) {
          const r = await section.mod.unpublish(cat.id);
          if (!r.ok) throw new Error('Unpublish failed (' + r.status + ')');
          cur = await settle(c => !c || c.published !== true);
          if (!cur) { push(it, 'destroyed', note + 'removed during unpublish'); continue; }
          if (cur.published === true) throw new Error('Still published after unpublish');
        }
        const r2 = await section.mod.remove(cat.id);
        if (!r2.ok) throw new Error('Delete failed (' + r2.status + ')');
        cur = r2.kept ? await find() : await settle(c => !c);
        if (cur) push(it, 'not deleted','Unpublished, but the category is still there. It probably still contains items' + (clearable ? '.' : supported ? ' (contents were not cleared because that option is off).' : ' (content clearing is not supported for this module yet).'));
        else push(it, 'destroyed', note + (cat.published === false ? 'deleted' : 'unpublished, then deleted'));
      } catch (e) { if (e.fatal) { e.partial = results; throw e; } push(it, e.blocked ? 'blocked' : 'failed', e.message); }
      await sleep(250);
    }
    return results;
  }

  const toCsv = rows => {
    const q = v => /[",\r\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    return ['Module,Name,Status,Detail'].concat(rows.map(r => [r.module, r.name, r.status, r.detail].map(q).join(','))).join('\r\n');
  };

  window.RelayDestroy = { MODULES, byId, parseWorkbook, classify, loadLive, runSection, toCsv, moduleForSheet };

  // =====================================================================================
  // 2. UI
  // =====================================================================================
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    if (props) Object.entries(props).forEach(([k, v]) => k === 'style' ? (e.style.cssText = v) : (e[k] = v));
    kids.forEach(k => k != null && e.append(k));
    return e;
  }
  // In-page confirmation (instead of the browser's confirm/prompt, which freeze the page and any automation).
  // requireText: the user must type this exact word to continue.
  function askInPage(message, requireText) {
    return new Promise(resolve => {
      const ov = el('div', { style: 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100002;display:flex;align-items:center;justify-content:center' });
      const bx = el('div', { style: 'background:#fff;color:#222;padding:18px;border-radius:6px;width:480px;max-width:92vw;max-height:80vh;overflow:auto;font:14px Arial,sans-serif' });
      const txt = el('div', { style: 'white-space:pre-wrap;margin-bottom:12px', textContent: message });
      const inp = requireText ? el('input', { type: 'text', placeholder: 'Type ' + requireText, style: 'width:100%;box-sizing:border-box;margin-bottom:10px', 'aria-label': 'Type ' + requireText + ' to continue' }) : null;
      const ok = el('button', { type: 'button', textContent: requireText ? 'Run' : 'OK', disabled: !!requireText, style: 'background:#b3261e;color:#fff;border:0;padding:5px 14px;border-radius:3px;cursor:pointer' });
      const no = el('button', { type: 'button', textContent: 'Cancel', style: 'margin-left:8px;padding:5px 12px' });
      const done = v => { ov.remove(); resolve(v); };
      if (inp) inp.oninput = () => { ok.disabled = inp.value !== requireText; };
      ok.onclick = () => done(true); no.onclick = () => done(false);
      bx.append(txt, inp, el('div', {}, ok, no)); ov.append(bx); document.body.append(ov);
      (inp || ok).focus();
    });
  }
  const BADGE = { delete: '#b3261e', missing: '#777', blocked: '#b36b00', ambiguous: '#b36b00', repeat: '#777' };
  const LABEL = { delete: 'DESTROY', missing: 'NOT FOUND - skip', blocked: 'BLOCKED', ambiguous: 'AMBIGUOUS - skip', repeat: 'REPEAT - skip' };

  function openModal() {
    const overlay = el('div', { style: 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:100000;display:flex;align-items:center;justify-content:center' });
    const box = el('div', { style: 'background:#fff;color:#222;padding:20px;border-radius:6px;width:760px;max-width:94vw;max-height:90vh;overflow:auto;font:14px Arial,sans-serif' });
    overlay.append(box); document.body.append(overlay);
    const close = () => overlay.remove();

    let plan = null, results = [], busy = false;
    const sectionsEl = el('div');
    const logEl = el('div', { style: 'margin-top:10px;font-size:13px;white-space:pre-wrap;max-height:160px;overflow:auto;background:#f6f6f6;padding:6px;display:none' });
    const summaryEl = el('div', { style: 'margin-top:8px' });
    const prefixInp = el('input', { type: 'text', placeholder: 'e.g. ZZ', style: 'width:140px;margin-left:6px' });
    const prefixRow = el('div', { style: 'margin:8px 0' }, 'Only names starting with (optional safeguard): ', prefixInp);
    const clearCb = el('input', { type: 'checkbox', checked: true, onchange: () => reclassify() });
    const clearRow = el('label', { style: 'display:block;margin:8px 0' }, clearCb, ' Also delete everything inside each category (uncheck to remove the categories only; a category that still has items will not delete)');
    const guess = MODULES.find(m => m.pathRe.test(location.pathname));

    // ---- "Pick from this site" mode: list one module's categories and tick the ones to destroy ----
    let mode = 'site', siteMod = guess || MODULES[0], siteCats = [];
    const checked = new Set();
    const TAB_ON = 'padding:7px 16px;border:1px solid #b3261e;background:#b3261e;color:#fff;cursor:pointer;font:13px Arial,sans-serif';
    const TAB_OFF = 'padding:7px 16px;border:1px solid #b3261e;background:#fff;color:#b3261e;cursor:pointer;font:13px Arial,sans-serif';
    const tabSite = el('button', { type: 'button', textContent: 'Pick from this site', style: TAB_ON + ';border-radius:4px 0 0 4px' });
    const tabFile = el('button', { type: 'button', textContent: 'Upload a file', style: TAB_OFF + ';border-radius:0 4px 4px 0;border-left:0' });
    const siteMsel = el('select');
    MODULES.forEach(m => siteMsel.append(el('option', { value: m.id, textContent: m.label, selected: m === siteMod })));
    const filterInp = el('input', { type: 'text', placeholder: 'Filter by name...', style: 'margin-left:8px;width:170px' });
    const pickList = el('div', { style: 'max-height:260px;overflow:auto;border:1px solid #ccc;padding:4px 6px;margin:6px 0' });
    const selAllBtn = el('button', { type: 'button', textContent: 'Select all shown', style: 'margin-left:8px' });
    const selNoneBtn = el('button', { type: 'button', textContent: 'Select none', style: 'margin-left:4px' });
    const siteBox = el('div', { style: 'margin:6px 0' }, 'Module: ', siteMsel, filterInp, selAllBtn, selNoneBtn, pickList);
    const shown = () => { const f = norm(filterInp.value); return siteCats.filter(c => !f || norm(c.name).includes(f)); };
    function renderPick() {
      pickList.textContent = '';
      const rows = shown();
      rows.forEach(c => {
        const cb = el('input', { type: 'checkbox', checked: checked.has(c.id), onchange: () => { cb.checked ? checked.add(c.id) : checked.delete(c.id); syncPlan(); } });
        const tag = c.published === true ? 'published' : c.published === false ? 'unpublished' : '';
        pickList.append(el('label', { style: 'display:block;padding:2px 0' }, cb, ' ' + c.name, tag ? el('span', { style: 'color:#777;font-size:12px', textContent: '  (' + tag + ')' }) : null));
      });
      if (!rows.length) pickList.textContent = siteCats.length ? 'No categories match the filter.' : 'No categories found.';
    }
    function syncPlan() {
      const picked = siteCats.filter(c => checked.has(c.id));
      plan = picked.length ? { sections: [{ mod: siteMod, sheetName: 'picked from site', items: picked.map(c => ({ id: c.id, name: c.name, row: 0 })), problems: [], live: siteCats, error: '', include: true, byId: true }], ignored: [] } : null;
      if (plan) classify(plan.sections[0], prefixInp.value);
      refreshSummary();
    }
    // Each read gets a ticket; a slower earlier read (e.g. the module guessed on open, or the refresh after a
    // run) that finishes after the user switched modules is thrown away instead of replacing the list.
    let siteTicket = 0;
    async function loadSite() {
      const ticket = ++siteTicket, mod = siteMod;
      summaryEl.textContent = 'Reading ' + mod.label + ' categories...';
      pickList.textContent = ''; checked.clear(); plan = null; siteCats = []; refreshSummary();
      let cats;
      try { cats = await mod.list(); }
      catch (e) {
        if (ticket !== siteTicket) return;
        siteCats = []; pickList.textContent = 'Cannot read this module: ' + e.message; refreshSummary(); return;
      }
      if (ticket !== siteTicket || mod !== siteMod || mode !== 'site') return;
      siteCats = cats;
      renderPick(); syncPlan();
    }
    function setMode(m) {
      if (busy || m === mode) return;
      mode = m; results = []; dlBtn.disabled = true; logEl.textContent = ''; logEl.style.display = 'none';
      tabSite.style.cssText = (mode === 'site' ? TAB_ON : TAB_OFF) + ';border-radius:4px 0 0 4px';
      tabFile.style.cssText = (mode === 'file' ? TAB_ON : TAB_OFF) + ';border-radius:0 4px 4px 0;border-left:0';
      siteBox.style.display = mode === 'site' ? 'block' : 'none';
      fileBox.style.display = mode === 'site' ? 'none' : 'block';
      plan = null;
      if (mode === 'site') loadSite(); else { file.value = ''; csvRow.style.display = 'none'; renderAll(); }
    }
    tabSite.onclick = () => setMode('site');
    tabFile.onclick = () => setMode('file');
    siteMsel.onchange = () => { siteMod = byId(siteMsel.value); filterInp.value = ''; loadSite(); };
    filterInp.oninput = renderPick;
    selAllBtn.onclick = () => { shown().forEach(c => checked.add(c.id)); renderPick(); syncPlan(); };
    selNoneBtn.onclick = () => { checked.clear(); renderPick(); syncPlan(); };
    const sel = el('select');
    MODULES.forEach(m => sel.append(el('option', { value: m.id, textContent: m.label, selected: guess && guess.id === m.id })));
    const csvRow = el('div', { style: 'display:none;margin:6px 0' }, 'CSV is for module: ', sel);
    const file = el('input', { type: 'file', accept: '.xlsx,.xls,.csv' });
    const fileBox = el('div', { style: 'display:none;margin:6px 0' },
      el('div', { style: 'color:#555;font-size:13px;margin-bottom:6px', textContent: 'Same XLSX as the creator: one sheet per module, a "Name" column in row 1. Only listed names are touched.' }),
      file, csvRow);
    const modeRow = el('div', { style: 'margin:10px 0' }, tabSite, tabFile);
    const dryBtn = el('button', { type: 'button', textContent: 'Dry run', disabled: true });
    const liveBtn = el('button', { type: 'button', textContent: 'Live run (destroys)', disabled: true, style: 'margin-left:6px;background:#b3261e;color:#fff;border:0;padding:3px 8px' });
    const dlBtn = el('button', { type: 'button', textContent: 'Download results CSV', disabled: true, style: 'margin-left:6px' });
    const closeBtn = el('button', { type: 'button', textContent: 'Close', style: 'margin-left:6px', onclick: close });
    const log = msg => { logEl.style.display = 'block'; logEl.textContent += msg + '\n'; logEl.scrollTop = logEl.scrollHeight; };
    const included = () => plan ? plan.sections.filter(s => s.include && !s.error && s.problems.length === 0) : [];

    function refreshSummary() {
      const inc = included();
      const n = inc.reduce((a, s) => a + s.counts.delete, 0);
      const blk = inc.reduce((a, s) => a + s.counts.blocked, 0);
      summaryEl.textContent = (mode === 'site' ? (inc.length ? siteMod.label + ': ' : 'Tick the categories to destroy.') : inc.length + ' module(s) selected: ') + (mode === 'site' && !inc.length ? '' : n + ' categor' + (n === 1 ? 'y' : 'ies') + ' to destroy.') + (blk ? ' ' + blk + ' blocked by the name filter.' : '');
      dryBtn.disabled = busy || !inc.length;
      liveBtn.disabled = busy || n === 0;
    }
    function renderSection(s) {
      const card = el('div', { style: 'border:1px solid #ccc;border-radius:4px;margin:10px 0;padding:8px' });
      const cb = el('input', { type: 'checkbox', checked: s.include, onchange: () => { s.include = cb.checked; refreshSummary(); } });
      const counts = s.error ? '' : s.counts.delete + ' to destroy, ' + s.counts.missing + ' not found' + (s.counts.blocked ? ', ' + s.counts.blocked + ' blocked' : '') + (s.counts.ambiguous ? ', ' + s.counts.ambiguous + ' ambiguous' : '');
      card.append(el('div', {}, cb, el('strong', { textContent: ' ' + s.mod.label }), el('span', { style: 'color:#777', textContent: '  (sheet "' + s.sheetName + '", ' + s.items.length + ' rows)  ' + counts })));
      if (s.error) card.append(el('div', { style: 'color:#b3261e', textContent: s.error }));
      s.problems.forEach(p => card.append(el('div', { style: 'color:#b36b00', textContent: p })));
      const list = el('div', { style: 'max-height:180px;overflow:auto;margin-top:6px' });
      s.items.forEach(it => {
        const m = it.match;
        const st = m ? (m.published === true ? ' (published)' : m.published === false ? ' (unpublished)' : '') + (typeof s.mod.clearItems === 'function' ? ': clear contents, then delete' : ': delete only if empty') : '';
        list.append(el('div', { style: 'padding:1px 0' }, el('span', { style: 'display:inline-block;min-width:120px;font-size:11px;font-weight:bold;color:' + BADGE[it.status], textContent: LABEL[it.status] }), el('span', { textContent: it.name + st })));
      });
      card.append(list);
      return card;
    }
    function renderAll() {
      sectionsEl.textContent = '';
      if (mode === 'site') { refreshSummary(); return; }
      if (plan) {
        plan.sections.forEach(s => sectionsEl.append(renderSection(s)));
        if (plan.ignored.length) sectionsEl.append(el('div', { style: 'color:#777', textContent: 'Sheets not recognised as a module and ignored: ' + plan.ignored.join(', ') }));
        if (!plan.sections.length) sectionsEl.append(el('div', { style: 'color:#b3261e', textContent: 'No sheet in this file matches a module name.' }));
      }
      refreshSummary();
    }
    async function reclassify() { if (plan) { plan.sections.forEach(s => classify(s, prefixInp.value)); renderAll(); } else if (mode === 'site') refreshSummary(); }
    prefixInp.oninput = reclassify;

    file.addEventListener('change', async () => {
      results = []; dlBtn.disabled = true; logEl.textContent = ''; logEl.style.display = 'none'; plan = null; renderAll();
      const f = file.files[0]; if (!f) return;
      const isCsv = /\.csv$/i.test(f.name);
      csvRow.style.display = isCsv ? 'block' : 'none';
      try { plan = parseWorkbook(await f.arrayBuffer(), isCsv ? { forceModule: sel.value } : {}); }
      catch (e) { sectionsEl.textContent = 'Could not read the file: ' + e.message; return; }
      summaryEl.textContent = 'Reading what exists on the site...';
      try { for (const s of plan.sections) await loadLive(s, prefixInp.value); }
      catch (e) { plan = null; renderAll(); summaryEl.textContent = 'STOPPED: ' + e.message; return; }
      renderAll();
    });
    sel.onchange = () => { if (file.files[0]) file.dispatchEvent(new Event('change')); };

    async function run(live) {
      const inc = included();
      if (live) {
        const names = inc.flatMap(s => s.items.filter(i => i.status === 'delete').map(i => s.mod.label + ': ' + i.name));
        const okToRun = await askInPage('LIVE RUN on ' + location.host + '\n\nThis will ' + (clearCb.checked ? 'DELETE EVERYTHING INSIDE and then delete ' : 'delete (categories only, contents untouched) ') + names.length + ' categor' + (names.length === 1 ? 'y' : 'ies') + ':\n' + names.slice(0, 12).join('\n') + (names.length > 12 ? '\n...and ' + (names.length - 12) + ' more' : '') + '\n\nType DELETE to continue.', 'DELETE');
        if (!okToRun) return;
      }
      busy = true; refreshSummary(); results = []; logEl.textContent = ''; dlBtn.disabled = true;
      netNotice = log;
      log((live ? 'LIVE RUN' : 'DRY RUN') + ' on ' + location.host);
      try {
        for (const s of inc) results.push(...await runSection(s, live, prefixInp.value, log, { clearContents: clearCb.checked }));
        const c = k => results.filter(r => r.status === k).length;
        log('\nDone. ' + (live ? 'Destroyed ' + c('destroyed') + ', not deleted ' + c('not deleted') + ', failed ' + c('failed') : 'Would destroy ' + c('would destroy')) + ', skipped ' + c('skipped') + ', blocked ' + c('blocked') + '.');
      } catch (e) {
        if (e.partial) results.push(...e.partial);
        log('\nSTOPPED: ' + e.message + '\nThe log above (and the results CSV) show what finished before the stop.');
      }
      busy = false; dlBtn.disabled = !results.length;
      // A dry run changed nothing: keep the ticked list so the Live run can follow straight away.
      if (!live) { refreshSummary(); return; }
      try {
        if (mode === 'site') await loadSite();
        else { for (const s of inc) await loadLive(s, prefixInp.value); renderAll(); }
      } catch (e) { summaryEl.textContent = 'STOPPED: ' + e.message; }
    }
    dryBtn.onclick = () => run(false);
    liveBtn.onclick = () => run(true);
    dlBtn.onclick = () => {
      const a = el('a', { href: URL.createObjectURL(new Blob([toCsv(results)], { type: 'text/csv' })), download: 'relay-destroy-results.csv' });
      document.body.append(a); a.click(); a.remove();
    };

    box.append(
      el('h2', { textContent: 'Bulk Destroy (Categories and Contents)', style: 'margin:0 0 4px;color:#b3261e' }),
      el('div', { style: 'color:#555', textContent: 'Site: ' + location.host }),
      modeRow, fileBox, siteBox, prefixRow, clearRow, summaryEl, sectionsEl,
      el('div', { style: 'margin-top:12px' }, dryBtn, liveBtn, dlBtn, closeBtn),
      logEl
    );
    loadSite();
  }

  document.body.append(el('button', { type: 'button', textContent: 'Relay: Bulk Destroy', onclick: openModal,
    style: 'position:fixed;right:20px;bottom:64px;z-index:99999;padding:8px 14px;background:#b3261e;color:#fff;border:0;border-radius:4px;cursor:pointer;font:13px Arial,sans-serif' }));
})();
