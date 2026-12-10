// ==UserScript==
// @name         Relay - Bulk Create Categories and Folders
// @namespace    civicplus.internal
// @version      0.8.0
// @description  One XLSX, one sheet per module. Previews new vs duplicate categories, offers a Dry run, then a Live run. Covers Agenda Center, Bids, Calendar, FAQ, Facilities, Form Center, Jobs and News Flash, plus Document Center / Public Images folders (CivicPlus Bulk Folder Importer v1.1.0 logic, embedded).
// @match        *://*/Admin/*
// @match        *://*/admin/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @noframes
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// ==/UserScript==

/*
 * Layout
 *   1. ENGINE   - category module handlers, workbook parsing, planning, running. No UI. This is the
 *                 part that moves into the Chrome extension unchanged (exposed as window.RelayCategories).
 *   2. FOLDERS  - started from the CivicPlus Bulk Folder Importer (v1.1.0). Integration edits are marked
 *                 "RELAY EDIT" (3 of them); 0.8.0 rewrote the existence check, parent lookup and save
 *                 confirmation (see the section 2 header).
 *   3. UI       - floating button + modal. Replaced by the extension popup later.
 *
 * Workbook rules (same idea as the AMMS import): sheets are found by NAME, in any order. A sheet that
 * is not in the file is simply not run. Category sheets: row 1 is the header, required column "Name",
 * optional "Description". Folder sheets: "Docs - All Folders" and "Imgs - All Folders" in the importer's
 * own format (Full Path, Folder Name, Parent Folder, Grandparent Folder, Depth Level).
 *
 * Folders reload the page for every step, so they run AFTER categories and only when the popup is opened
 * from a Document Center admin page.
 */
(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.RelayCategories) return;

  // =====================================================================================
  // 1. ENGINE (categories)
  // =====================================================================================
  const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const norm = s => clean(s).toLowerCase();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const parseHtml = t => new DOMParser().parseFromString(t, 'text/html');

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

  // Legacy (.aspx) admin pages bounce a plain fetch to Classic.aspx. A real navigation in a hidden
  // frame does not, and it gives us the live page with its forms and resource IDs.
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

  const anchorNames = (doc, sel, onclickRe) =>
    [...new Set([...doc.querySelectorAll(sel)]
      .filter(a => !onclickRe || onclickRe.test(a.getAttribute('onclick') || ''))
      .map(a => clean(a.textContent).replace(/^\*\s*/, ''))
      .filter(Boolean))];

  // ---- Family 1: MVC category pages (Agenda Center, Facilities, Form Center) ----
  function mvcModule(cfg) {
    return Object.assign({}, cfg, {
      async open() {
        const page = await getDoc(cfg.listPath);
        // The sidebar (listSel) shows published categories only; mainNames adds the main list, which also
        // has the unpublished ones, so an unpublished category is not created a second time.
        const existing = [...new Set(anchorNames(page.doc, cfg.listSel).concat(cfg.mainNames ? cfg.mainNames(page.doc) : []))];
        page.close();
        const editUrl = cfg.base + '/Category/Edit/0';
        async function blankForm() {
          const x = await http(editUrl);
          const form = parseHtml(x.text).getElementById('aspnetForm');
          if (!form || !form.elements[cfg.nameField]) throw new Error('Add Category form did not load');
          return form;
        }
        return {
          existing,
          async probe() { await blankForm(); return true; },
          async create(it) {
            const form = await blankForm();
            const fd = new FormData(form);
            fd.set(cfg.nameField, it.name);
            const x = await http(editUrl + cfg.saveQuery, { method: 'POST', body: fd });
            const m = x.url.match(/\/Category\/Detail\/(\d+)/i);
            if (!x.ok || !m) throw new Error('Unexpected response (' + x.status + ') at ' + x.url);
            return m[1];
          },
          close() {},
        };
      },
    });
  }

  // ---- Family 2: WebForms with postbacks (Calendar, Jobs) ----
  const wfPrefix = (form, leaf) => {
    const el = [...form.elements].find(e => e.name && e.name.endsWith('$' + leaf));
    return el ? el.name.slice(0, el.name.length - leaf.length) : null;
  };

  const calendarModule = {
    id: 'calendar', label: 'Calendar', maxLen: 50, hasDescription: true,
    pathRe: /\/calendar/i, aliases: ['calendar', 'calendars'],
    async open() {
      const page = await getDoc('/Admin/Calendar.aspx');
      const existing = anchorNames(page.doc, 'a[onclick*="displayItemList"]', /displayItemList\(\s*[1-9]/);
      page.close();
      const url = '/admin/calendar.aspx?action=editCat&CID=0';
      async function editForm() {
        const p = await getDoc('/Admin/Calendar.aspx');
        const f = p.doc.getElementById('aspnetForm');
        const fd = new FormData(f);
        fd.set('quickEditAction', '');
        p.close();
        const s1 = await http(url, { method: 'POST', body: fd });
        const f2 = parseHtml(s1.text).getElementById('aspnetForm');
        const pre = f2 && wfPrefix(f2, 'txtCalendarTitle');
        if (!pre) throw new Error('Add Calendar form did not load');
        return { f2, pre };
      }
      return {
        existing,
        async probe() { await editForm(); return true; },
        async create(it) {
          const { f2, pre } = await editForm();
          const fd = new FormData(f2);
          fd.set(pre + 'txtCalendarTitle', it.name);
          if (it.description) fd.set(pre + 'txtDescription', it.description);
          fd.set('__EVENTTARGET', pre + 'btnPublish');
          fd.set('__EVENTARGUMENT', '');
          const s2 = await http(url, { method: 'POST', body: fd });
          const m = s2.url.match(/[?&]CID=(\d+)/i);
          if (!s2.ok || !m || m[1] === '0') throw new Error('Save did not return a new calendar ID (' + s2.status + ')');
          return m[1];
        },
        close() {},
      };
    },
  };

  const jobsModule = {
    id: 'jobs', label: 'Jobs', maxLen: null, hasDescription: true,
    pathRe: /\/jobs/i, aliases: ['jobs', 'job', 'jobpostings', 'jobposting'],
    async open() {
      const page = await getDoc('/Admin/Jobs.aspx');
      const existing = anchorNames(page.doc, 'a[onclick*="displayItemList"]', /displayItemList\(\s*[1-9]/);
      page.close();
      async function editForm() {
        const x = await http('/admin/Jobs.aspx?action=newCategory');
        const f = parseHtml(x.text).getElementById('aspnetForm');
        const pre = f && wfPrefix(f, 'txtTitle');
        if (!pre) throw new Error('Add Category form did not load');
        return { f, pre, post: new URL(f.getAttribute('action'), location.origin + '/admin/').pathname + '?action=newCategory' };
      }
      return {
        existing,
        async probe() { await editForm(); return true; },
        async create(it) {
          const { f, pre, post } = await editForm();
          const fd = new FormData(f);
          fd.set(pre + 'txtTitle', it.name);
          if (it.description) fd.set(pre + 'txtDescription', it.description);
          fd.set('__EVENTTARGET', pre + 'btnPublish');
          fd.set('__EVENTARGUMENT', '');
          const s2 = await http(post, { method: 'POST', body: fd });
          const m = s2.url.match(/[?&]CID=(\d+)/i);
          if (!s2.ok || !m || m[1] === '0') throw new Error('Save did not return a new category ID (' + s2.status + ')');
          return m[1];
        },
        close() {},
      };
    },
  };

  // ---- Staff Directory (legacy tree: departments are the categories, staff are the items) ----
  // The tree is posted through one form (frmCityDepartmentDetail) and its children are listed by a small
  // loader endpoint. A department is created by opening a blank form (strPage=CategoryForm) and posting it
  // back with strPage=CategoryInsertModify and ysnTryPublish=1 (published).
  const SD_IMAGES = '/common/images/StaffDirectory/';
  async function sdChildren(parent, level, moduleId) {
    const u = '/Common/Admin/CityDirectory/AJAX-Loader.ashx?' + new URLSearchParams({
      nodeParent: parent, level, moduleID: moduleId, imagesPath: SD_IMAGES, usageFlag: 3,
      extraParam1: 0, extraParam2: 0, nodeName: 'DIV', hasItems: 1, isPersonal: 0,
    });
    const x = await http(u);
    const doc = parseHtml('<div>' + x.text + '</div>');
    return [...doc.querySelectorAll('div[id^=div]')].map(e => {
      const a = e.querySelector('a[onmouseover]');
      const m = (a ? a.getAttribute('onmouseover') : '').match(/add(?:Item)?SubMenus\(\s*1,\s*\d+,\s*'((?:[^'\\]|\\.)*)'/);
      return { id: e.id.replace(/^div(Item)?/, ''), item: /^divItem/.test(e.id), name: m ? clean(m[1].replace(/\\'/g, "'")) : '', status: parseInt(e.getAttribute('cnstatus'), 10) };
    });
  }
  const staffModule = {
    id: 'staffdirectory', label: 'Staff Directory', maxLen: null, hasDescription: false,
    pathRe: /\/directory/i, aliases: ['staffdirectory', 'staff', 'directory', 'departments', 'department'],
    async open() {
      const page = await getDoc('/Admin/Directory.aspx');
      const baseForm = page.doc.querySelector('form[name="frmCityDepartmentDetail"]');
      if (!baseForm) { page.close(); throw new Error('Staff Directory page did not load as expected'); }
      const moduleId = (baseForm.elements.lngResourceID || {}).value || '4';
      const entries = [...new FormData(baseForm).entries()];
      page.close();
      const fresh = () => { const fd = new FormData(); entries.forEach(([k, v]) => fd.append(k, v)); return fd; };
      const existing = (await sdChildren(0, 1, moduleId)).filter(c => !c.item).map(c => c.name);
      async function blankForm() {
        const fd = fresh();
        Object.entries({ strPage: 'CategoryForm', ysnSave: '0', lngCityDepartmentID: '0', intParentID: '-1', intSibling: '-1', intDirection: '1' }).forEach(([k, v]) => fd.set(k, v));
        const s1 = await http('/admin/Directory.aspx', { method: 'POST', body: fd });
        const f2 = parseHtml(s1.text).querySelector('form[name="frmCityDepartmentInfo"]');
        if (!f2 || !f2.elements.txtDepartmentName) throw new Error('Add Department form did not load');
        return f2;
      }
      return {
        existing,
        async probe() { await blankForm(); return true; },
        async create(it) {
          const f2 = await blankForm();
          const fd = new FormData(f2);
          fd.set('txtDepartmentName', it.name);
          Object.entries({ ysnSave: '1', strPage: 'CategoryInsertModify', ysnTryPublish: '1', ysnTrySubmit: '0' }).forEach(([k, v]) => fd.set(k, v));
          const s2 = await http('/admin/Directory.aspx', { method: 'POST', body: fd });
          if (!s2.ok) throw new Error('Save failed (' + s2.status + ')');
          const names = (await sdChildren(0, 1, moduleId)).filter(c => !c.item).map(c => norm(c.name));
          if (!names.includes(norm(it.name))) throw new Error('Saved, but the name was not found in the department list afterwards');
          return '';
        },
        close() {},
      };
    },
  };

  // ---- Family 3: legacy form modules (Bids, FAQ, News Flash) ----
  // Step 1 posts the list page's own form to open a blank category form (saves nothing).
  // Step 2 posts that blank form back with the name and a publish flag set.
  function legacyModule(cfg) {
    return Object.assign({}, cfg, {
      async open() {
        const page = await getDoc(cfg.path);
        const baseForm = page.doc.querySelector(cfg.baseForm);
        if (!baseForm) { page.close(); throw new Error('Module page did not load as expected'); }
        const existing = anchorNames(page.doc, cfg.listSel);
        async function blankForm() {
          const fd = new FormData(baseForm);
          Object.entries(cfg.step1).forEach(([k, v]) => fd.set(k, v));
          const s1 = await http(cfg.post, { method: 'POST', body: fd });
          const f2 = parseHtml(s1.text).querySelector(cfg.editForm);
          if (!f2 || !f2.elements[cfg.nameField]) throw new Error('Add Category form did not load');
          return f2;
        }
        return {
          existing,
          async probe() { await blankForm(); return true; },
          async create(it) {
            const f2 = await blankForm();
            const fd = new FormData(f2);
            fd.set(cfg.nameField, it.name);
            if (cfg.descField && it.description) fd.set(cfg.descField, it.description);
            Object.entries(cfg.save).forEach(([k, v]) => fd.set(k, v));
            const s2 = await http(cfg.post, { method: 'POST', body: fd });
            if (!s2.ok) throw new Error('Save failed (' + s2.status + ')');
            // These pages do not redirect to the new item, so confirm by finding the name in the list.
            let names = anchorNames(parseHtml(s2.text), cfg.listSel);
            if (!names.map(norm).includes(norm(it.name))) {
              const p2 = await getDoc(cfg.path);
              names = anchorNames(p2.doc, cfg.listSel);
              p2.close();
            }
            if (!names.map(norm).includes(norm(it.name))) throw new Error('Saved, but the name was not found in the category list afterwards');
            return '';
          },
          close() { page.close(); },
        };
      },
    });
  }

  const MODULES = [
    mvcModule({
      id: 'agenda', label: 'Agenda Center', maxLen: null, hasDescription: false,
      pathRe: /\/agendacenter/i, aliases: ['agendacenter', 'agenda'],
      listPath: '/Admin/AgendaCenter', base: '/Admin/AgendaCenter',
      listSel: 'a[id^="sideCat"]', nameField: 'Category.Name', saveQuery: '?saveAction=publish',
      mainNames: doc => [...doc.querySelectorAll('input[name=cboxPublishedCategory], input[name=cboxUnpublishedCategory]')]
        .map(c => { const a = (c.closest('.item') || c.parentElement).querySelector('h3 a'); return clean(a ? a.textContent : ''); }).filter(Boolean),
    }),
    legacyModule({
      id: 'bids', label: 'Bids', maxLen: null, hasDescription: true,
      pathRe: /\/bids/i, aliases: ['bids', 'bid', 'bidpostings', 'bidposting'],
      path: '/Admin/Bids.aspx', post: '/admin/Bids.aspx',
      listSel: 'a[onclick*="BidCategoryModifyDelete"]',
      baseForm: 'form[name="frmBidCategory"]',
      step1: { strPage: 'BidCategoryForm', ysnSave: '0', lngBidCategoryID: '0', lngContainerID: '' },
      editForm: '#frmBidCategoryInfo', nameField: 'txtBidCategoryName', descField: 'txtBidCategoryDescription',
      save: { ysnSaveAndPublish: '1' },
    }),
    calendarModule,
    legacyModule({
      id: 'faq', label: 'FAQ', maxLen: null, hasDescription: false,
      pathRe: /\/faq/i, aliases: ['faq', 'faqs'],
      path: '/Admin/FAQ.aspx', post: '/admin/FAQ.aspx',
      listSel: 'a[onclick*="FAQTopicModifyDelete"]',
      baseForm: 'form[name="frmFAQTopicList"]',
      step1: { strPage: 'CategoryAdd', ysnSave: '0' },
      editForm: 'form[name="FAQFormInfo"]', nameField: 'txtTitle', descField: null,
      save: { ysnSave: '1', ysnPublishDetail: '1' },
    }),
    mvcModule({
      id: 'facilities', label: 'Facilities', maxLen: null, hasDescription: false,
      pathRe: /\/facilities/i, aliases: ['facilities', 'facility'],
      listPath: '/Admin/Facilities', base: '/Admin/Facilities',
      listSel: 'a[id^="sideCat"]', nameField: 'Category.CategoryName', saveQuery: '?saveType=SavePublish',
      mainNames: doc => [...doc.querySelectorAll('input[name=categoryBulkActionSelectOne]')]
        .map(c => { const a = (c.closest('.item') || c.parentElement).querySelector('h3 a'); return clean(a ? a.textContent : ''); }).filter(Boolean),
    }),
    mvcModule({
      id: 'formcenter', label: 'Form Center', maxLen: null, hasDescription: false,
      pathRe: /\/formcenter/i, aliases: ['formcenter'],
      listPath: '/Admin/FormCenter', base: '/Admin/FormCenter',
      listSel: 'h3 a[href*="/Category/Detail/"]', nameField: 'Category.Name', saveQuery: '?saveAction=publish',
    }),
    jobsModule,
    legacyModule({
      id: 'newsflash', label: 'News Flash', maxLen: null, hasDescription: true,
      pathRe: /\/civicalerts|\/newsflash/i, aliases: ['newsflash', 'news', 'civicalerts'],
      path: '/Admin/CivicAlerts.aspx', post: '/admin/CivicAlerts.aspx',
      listSel: 'a[onclick*="CallAlertCategoryDetail"]',
      baseForm: 'form[name="frmAlertDetail"]',
      step1: { lngContainerID: '', lngCivicAlertCategoryID: '0', strPage: 'CivicAlertCategoryAdd', ysnSave: '0' },
      editForm: '#frmAlertCategoryInfo', nameField: 'txtName', descField: 'txtDescription',
      save: { ysnPublishCategory: '1' },
    }),
    legacyModule({
      id: 'quicklinks', label: 'Quick Links', maxLen: null, hasDescription: false,
      pathRe: /\/quicklinks/i, aliases: ['quicklinks', 'quicklink'],
      path: '/Admin/QuickLinks.aspx', post: '/admin/quicklinks.aspx',
      listSel: 'a[onclick*="categoryDetails"]',
      baseForm: 'form[name="frmQLCategoryList"]',
      step1: { strAction: 'qlCategoryAdd', ysnSave: '0', lngContainerID: '' },
      editForm: 'form[name="qlFormInfo"]', nameField: 'txtName', descField: null,
      save: { ysnSave: '1', ysnPublishDetail: '1', lngContainerID: '' },
    }),
    staffModule,
  ];
  const byId = id => MODULES.find(m => m.id === id);

  // ---- Workbook parsing: sheets found by name, any order ----
  const sheetKey = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(categories|category)$/, '');
  function moduleForSheet(sheetName) {
    const k = sheetKey(sheetName);
    return MODULES.find(m => m.aliases.includes(k)) || null;
  }

  const NAME_HEADERS = ['name', 'category', 'categoryname', 'title', 'categorytitle', 'calendarname', 'calendartitle'];

  // folderSheets: sheet names claimed by the folder importer, so they are not reported as "ignored".
  function parseWorkbook(buffer, opts) {
    opts = opts || {};
    const wb = XLSX.read(buffer, { type: 'array' });
    const claimed = new Set(opts.folderSheets || []);
    const sections = [], ignored = [];
    for (const sn of wb.SheetNames) {
      if (claimed.has(sn)) continue;
      const mod = opts.forceModule ? byId(opts.forceModule) : moduleForSheet(sn);
      if (!mod) { ignored.push(sn); continue; }
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: false });
      const problems = [];
      const head = (rows[0] || []).map(h => String(h).toLowerCase().replace(/[^a-z0-9]/g, ''));
      const nameIdx = head.findIndex(h => NAME_HEADERS.includes(h));
      const descIdx = head.indexOf('description');
      const items = [];
      if (nameIdx < 0) problems.push('No "Name" column in row 1');
      else {
        for (let i = 1; i < rows.length; i++) {
          const name = clean(rows[i][nameIdx]);
          if (!name) continue;
          items.push({ name, orig: name, description: descIdx >= 0 && mod.hasDescription ? clean(rows[i][descIdx]) : '', row: i + 1 });
        }
        if (descIdx >= 0 && !mod.hasDescription) problems.push('Description column ignored (' + mod.label + ' categories have no description)');
      }
      sections.push({ mod, sheetName: sn, items, problems, existing: [], error: '', include: true });
    }
    return { sections, ignored, wb };
  }

  // ---- Planning ----
  function classify(section) {
    const ex = new Set(section.existing.map(norm));
    const seen = new Set();
    for (const it of section.items) {
      const k = norm(it.name);
      if (ex.has(k)) it.status = 'exists';
      else if (seen.has(k)) it.status = 'repeat';
      else if (section.mod.maxLen && it.name.length > section.mod.maxLen) { it.status = 'toolong'; seen.add(k); }
      else { it.status = 'new'; seen.add(k); }
    }
    const count = s => section.items.filter(i => i.status === s).length;
    section.counts = { new: count('new'), exists: count('exists'), repeat: count('repeat'), toolong: count('toolong') };
    return section;
  }

  async function loadExisting(section) {
    section.error = '';
    try {
      const ctx = await section.mod.open();
      section.existing = ctx.existing;
      ctx.close();
    } catch (e) { section.error = (e.fatal ? 'STOPPED: ' : '') + e.message; section.existing = []; }
    return classify(section);
  }

  // ---- Running ----
  // live=false: dry run. Re-reads existing names, confirms the Add form opens, creates nothing.
  async function runSection(section, live, log) {
    const results = [];
    const push = (it, status, detail) => results.push({ module: section.mod.label, name: it.name, status, detail: detail || '' });
    let ctx;
    try { ctx = await section.mod.open(); }
    catch (e) { if (e.fatal) throw e; log(section.mod.label + ': cannot open module - ' + e.message); section.items.forEach(it => push(it, 'error', e.message)); return results; }
    try {
      section.existing = ctx.existing;
      classify(section);
      let reachable = true;
      try { await ctx.probe(); } catch (e) { if (e.fatal) throw e; reachable = false; log(section.mod.label + ': Add form not reachable - ' + e.message); }
      log(section.mod.label + ': ' + section.counts.new + ' to create, ' + (section.counts.exists + section.counts.repeat) + ' duplicate' + (section.counts.toolong ? ', ' + section.counts.toolong + ' too long' : '') + (live ? '' : '; Add form ' + (reachable ? 'reachable' : 'NOT reachable')));
      const todo = section.items.filter(i => i.status === 'new');
      for (const it of section.items) {
        if (it.status === 'exists') push(it, 'skipped', 'already exists');
        else if (it.status === 'repeat') push(it, 'skipped', 'repeated in file');
        else if (it.status === 'toolong') push(it, 'blocked', 'over ' + section.mod.maxLen + ' characters (' + it.name.length + ')');
      }
      let n = 0;
      for (const it of todo) {
        n++;
        if (!live) { push(it, reachable ? 'would create' : 'blocked', reachable ? '' : 'Add form not reachable'); continue; }
        log(section.mod.label + ' ' + n + '/' + todo.length + ': ' + it.name);
        try { const id = await ctx.create(it); push(it, 'created', id ? 'ID ' + id : ''); }
        catch (e) { if (e.fatal) { e.partial = results; throw e; } push(it, 'failed', e.message); }
        await sleep(250);
      }
    } finally { ctx.close(); }
    return results;
  }

  const toCsv = rows => {
    const q = v => /[",\r\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
    return ['Module,Name,Status,Detail'].concat(rows.map(r => [r.module, r.name, r.status, r.detail].map(q).join(','))).join('\r\n');
  };

  window.RelayCategories = { MODULES, byId, parseWorkbook, classify, loadExisting, runSection, toCsv, moduleForSheet };

  // =====================================================================================
  // 2. FOLDERS - CivicPlus Bulk Folder Importer v1.1.0 (embedded)
  //    0.8.0 changes to the original logic: existence checks and save confirmation read the folder tree's
  //    JSON endpoint (no tree scraping, no extra page loads); a name repeated in the sheet matches its
  //    first copy; the parent is the Full Path minus the Folder Name, so names may contain "/"; saved state
  //    is flushed before every page change. RELAY EDIT markers show the integration changes:
  //      (1) the upload/"Start Import" screen is gone (the popup below replaces it) and the file-reading
  //          part of onStartClicked is split into parseSheets / detectRoots / buildJob;
  //      (2) a saved job now records its site host and is never resumed on a different host;
  //      (3) a "stopped" job gets its own panel with Download Report and Clear job (the original showed
  //          the Running panel for a stopped job, with no way to clear it).
  // =====================================================================================
  const Folders = (function () {
    const STORAGE_KEY = 'cpBulkFolderJob_v1';
    const MAX_ROW_RETRIES = 3;
    const POLL_INTERVAL_MS = 300;
    const POLL_TIMEOUT_MS = 25000; // this app can be slow; be patient before giving up

    // ---------- tiny utilities ----------

    async function waitFor(testFn, timeout = POLL_TIMEOUT_MS, interval = POLL_INTERVAL_MS) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const result = testFn();
        if (result) return result;
        await sleep(interval);
      }
      return null;
    }

    function loadJob() {
      const raw = GM_getValue(STORAGE_KEY, null);
      return raw ? JSON.parse(raw) : null;
    }
    function saveJob(job) {
      GM_setValue(STORAGE_KEY, JSON.stringify(job));
    }
    function clearJob() {
      GM_deleteValue(STORAGE_KEY);
    }

    function log(job, msg) {
      const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
      if (!job.log) job.log = [];
      job.log.push(line);
      if (job.log.length > 400) job.log = job.log.slice(-400);
      // eslint-disable-next-line no-console
      console.log('[BulkFolderImporter]', msg);
    }

    function arrayBufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }
    function base64ToArrayBuffer(b64) {
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes.buffer;
    }

    // RELAY FIX: a folder name can itself contain "/" ("Parks/Trails"), so the parent is the Full Path minus
    // "/" + Folder Name, not everything before the last slash. The last-slash rule is only the fallback for a
    // row whose Full Path does not end with its Folder Name.
    function computeParentPath(row) {
      const fullPath = row.fullPath, name = row.folderName;
      if (name && fullPath.length > name.length && fullPath.endsWith('/' + name)) return fullPath.slice(0, fullPath.length - name.length - 1);
      const idx = fullPath.lastIndexOf('/');
      return idx === -1 ? fullPath : fullPath.slice(0, idx);
    }

    // RELAY FIX: existing folders are read from the folder tree's own JSON endpoint (the one Bulk Destroy
    // uses) instead of scrolling the on-screen tree, which only draws the rows in view and missed folders.
    // Returns the direct children of a folder: [{ id, name }].
    async function folderChildren(parentId, loadSource) {
      const r = await http('/admin/DocumentCenter/Folder/_AjaxLoadingReact?type=0', {
        method: 'POST', retry: 3,
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ value: String(parentId), expandTree: false, loadSource, selectedFolder: Number(parentId) || 1 }),
      });
      if (!r.ok) throw new Error('Folder tree request failed (HTTP ' + r.status + ')');
      let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('Folder tree returned an unexpected response'); }
      return (j.Data || []).map(d => ({ id: String(d.Value), name: clean(d.Text) }));
    }
    const sameName = (a, b) => norm(a) === norm(b);

    // Storage writes in the extension are asynchronous: wait for them before the page unloads, or the next
    // page can resume from an older step.
    async function flush() { if (typeof GM_flush === 'function') await GM_flush(); }

    // ---------- page DOM helpers ----------

    function getAddFolderButton() {
      return Array.from(document.querySelectorAll('a,button')).find(
        (e) => e.offsetParent !== null && e.textContent.trim().toUpperCase() === 'ADD FOLDER'
      );
    }
    function getAddFolderHref() {
      const btn = getAddFolderButton();
      return btn ? btn.getAttribute('href') || '' : '';
    }
    function extractIdFromHref(href) {
      const m = (href || '').match(/Folder\/Add\/(\d+)/);
      return m ? parseInt(m[1], 10) : null;
    }
    function parseIdFromCurrentUrl() {
      const m = location.pathname.match(/Folder\/(?:Index|Add)\/(\d+)/);
      return m ? parseInt(m[1], 10) : null;
    }
    function isOnIndexPage() {
      return /Folder\/Index\//.test(location.pathname);
    }

    function getImagesTabLink() {
      return document.getElementById('a_viewImages');
    }
    function getDocsTabLink() {
      return document.getElementById('a_viewDocs');
    }

    async function waitForTreeReady() {
      return waitFor(() => document.querySelector('.ant-tree-treenode') && getAddFolderButton());
    }

    function fillNameField(name) {
      const input = document.querySelector('input[name="txtTitle"]');
      if (!input) return false;
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    function clickSaveAndPublish() {
      const btn = Array.from(document.querySelectorAll('button,a,input[type="submit"]')).find(
        (e) => e.offsetParent !== null && e.textContent && e.textContent.trim().toUpperCase() === 'SAVE AND PUBLISH'
      );
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    }

    async function navigateTo(path) {
      await flush();
      window.location.href = window.location.origin + path;
    }

    // ---------- workbook parsing ----------

    function findSheetName(workbook, moduleHint) {
      const names = workbook.SheetNames;
      // e.g. "Docs - All Folders" / "Imgs - All Folders"
      const preferred = names.find(
        (n) => /all folders/i.test(n) && new RegExp(moduleHint, 'i').test(n)
      );
      if (preferred) return preferred;
      // loosen: just module hint anywhere, prefer one that doesn't say "deep"
      const fallback = names.find(
        (n) => new RegExp(moduleHint, 'i').test(n) && !/deep/i.test(n)
      );
      return fallback || null;
    }

    function sheetToRows(sheet, moduleName) {
      const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (!grid.length) return [];
      const headers = grid[0].map((h) => String(h).trim().toLowerCase());
      const colFullPath = headers.indexOf('full path');
      const colFolderName = headers.indexOf('folder name');
      const colDepth = headers.indexOf('depth level');
      if (colFullPath === -1 || colFolderName === -1 || colDepth === -1) {
        throw new Error(`Could not find expected columns in "${moduleName}" sheet.`);
      }
      const rows = [];
      for (let i = 1; i < grid.length; i++) {
        const r = grid[i];
        if (!r || r.length === 0) continue;
        const fullPath = String(r[colFullPath] ?? '').trim();
        if (!fullPath) continue;
        rows.push({
          module: moduleName,
          fullPath,
          folderName: String(r[colFolderName] ?? '').trim(),
          depth: Number(r[colDepth]) || 0,
          status: 'pending', // pending | root | exists | created | error
          folderId: null,
          note: '',
          retries: 0,
        });
      }
      return rows;
    }

    // ---------- report generation ----------

    function buildReportAndDownload(job) {
      const wb = XLSX.read(base64ToArrayBuffer(job.originalB64), { type: 'array' });

      for (const moduleName of ['docs', 'imgs']) {
        const sheetName = job.sheetNames[moduleName];
        if (!sheetName || !wb.Sheets[sheetName]) continue;
        const sheet = wb.Sheets[sheetName];
        const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
        if (!grid.length) continue;
        const headers = grid[0].map((h) => String(h).trim());
        const colFullPath = headers.map((h) => h.toLowerCase()).indexOf('full path');

        headers.push('Status', 'Folder ID', 'Notes');
        const newGrid = [headers];

        const rowsForModule = job.rows.filter((r) => r.module === moduleName);
        const byPath = new Map(rowsForModule.map((r) => [r.fullPath, r]));

        for (let i = 1; i < grid.length; i++) {
          const original = grid[i];
          const fullPath = String(original[colFullPath] ?? '').trim();
          const match = byPath.get(fullPath);
          const row = original.slice();
          row[headers.length - 3] = match ? match.status : '';
          row[headers.length - 2] = match ? match.folderId ?? '' : '';
          row[headers.length - 1] = match ? match.note : '';
          newGrid.push(row);
        }
        wb.Sheets[sheetName] = XLSX.utils.aoa_to_sheet(newGrid);
      }

      const counts = { root: 0, exists: 0, created: 0, error: 0 };
      for (const r of job.rows) counts[r.status] = (counts[r.status] || 0) + 1;

      const summaryGrid = [
        ['Bulk Folder Import Summary'],
        ['Run finished', new Date().toLocaleString()],
        [],
        ['Status', 'Count'],
        ['Created', counts.created || 0],
        ['Already existed', counts.exists || 0],
        ['Root (skipped)', counts.root || 0],
        ['Errors', counts.error || 0],
        [],
        ['Errors detail'],
        ['Module', 'Full Path', 'Note'],
        ...job.rows.filter((r) => r.status === 'error').map((r) => [r.module, r.fullPath, r.note]),
      ];
      wb.SheetNames.push('Import Summary');
      wb.Sheets['Import Summary'] = XLSX.utils.aoa_to_sheet(summaryGrid);

      XLSX.writeFile(wb, job.originalFileName.replace(/\.xlsx$/i, '') + ' - Import Results.xlsx');
    }

    // ---------- UI ----------

    function injectStyles() {
      const style = document.createElement('style');
      style.textContent = `
        #bfi-panel {
          position: fixed; bottom: 16px; right: 16px; width: 380px; max-height: 70vh;
          background: #fff; border: 1px solid #ccc; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.2);
          z-index: 99999; font-family: Arial, sans-serif; font-size: 13px; display: flex; flex-direction: column;
        }
        #bfi-panel h3 { margin: 0; padding: 10px 12px; background: #1b3f5e; color: #fff; border-radius: 8px 8px 0 0; font-size: 14px; }
        #bfi-body { padding: 10px 12px; overflow-y: auto; }
        #bfi-log { background: #f5f5f5; border: 1px solid #ddd; border-radius: 4px; padding: 6px; height: 160px;
          overflow-y: auto; font-family: monospace; font-size: 11px; white-space: pre-wrap; margin-top: 8px; }
        #bfi-panel button { cursor: pointer; padding: 6px 10px; border-radius: 4px; border: 1px solid #1b3f5e;
          background: #2e6da4; color: #fff; font-size: 12px; margin-right: 6px; margin-top: 6px; }
        #bfi-panel button.secondary { background: #fff; color: #333; border-color: #999; }
        #bfi-progress { font-weight: bold; margin-top: 6px; }
        #bfi-confirm-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 100000;
          display: flex; align-items: center; justify-content: center; }
        #bfi-confirm-box { background: #fff; border-radius: 6px; padding: 16px; max-width: 320px; font-family: Arial, sans-serif; font-size: 13px; }
      `;
      document.head.appendChild(style);
    }

    // A custom, in-page confirm dialog -- deliberately NOT window.confirm, since a
    // native confirm() freezes the page's JS thread and this script needs to keep running.
    function customConfirm(message) {
      return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.id = 'bfi-confirm-overlay';
        overlay.innerHTML = `
          <div id="bfi-confirm-box">
            <div style="margin-bottom:12px;">${message}</div>
            <button id="bfi-confirm-yes">Yes</button>
            <button id="bfi-confirm-no" class="secondary">Cancel</button>
          </div>`;
        document.body.appendChild(overlay);
        overlay.querySelector('#bfi-confirm-yes').onclick = () => {
          overlay.remove();
          resolve(true);
        };
        overlay.querySelector('#bfi-confirm-no').onclick = () => {
          overlay.remove();
          resolve(false);
        };
      });
    }

    function getPanel() {
      let panel = document.getElementById('bfi-panel');
      if (!panel) {
        injectStyles();
        panel = document.createElement('div');
        panel.id = 'bfi-panel';
        document.body.appendChild(panel);
      }
      return panel;
    }

    // RELAY EDIT (2): a saved job from a different site is never resumed.
    function renderForeignJobPanel(job) {
      const panel = getPanel();
      panel.innerHTML = `
        <h3>Folder import - saved job from another site</h3>
        <div id="bfi-body">
          <div>A folder job is saved for <b>${job.host}</b>, but this site is <b>${location.host}</b>. It will not be resumed here.</div>
          <button id="bfi-clear-foreign" class="secondary">Clear saved job</button>
        </div>`;
      document.getElementById('bfi-clear-foreign').onclick = async () => {
        if (await customConfirm('Clear the saved folder job for ' + job.host + '?')) {
          clearJob();
          await flush(); location.reload();
        }
      };
    }

    function renderPanel(job) {
      // RELAY EDIT (1): no upload screen here; the Relay popup replaces it.
      if (!job) {
        const old = document.getElementById('bfi-panel');
        if (old) old.remove();
        return;
      }
      const panel = getPanel();

      const total = job.rows.length;
      const done = job.rows.filter((r) => r.status !== 'pending').length;
      const logText = (job.log || []).slice(-60).join('\n');

      if (job.status === 'awaiting_confirmation') {
        const docsCount = job.rows.filter((r) => r.module === 'docs').length;
        const imgsCount = job.rows.filter((r) => r.module === 'imgs').length;
        const docsRootRow = job.rows.find((r) => r.module === 'docs' && r.status === 'root');
        const imgsRootRow = job.rows.find((r) => r.module === 'imgs' && r.status === 'root');
        panel.innerHTML = `
          <h3>Bulk Folder Importer — Review</h3>
          <div id="bfi-body">
            <div><b>File:</b> ${job.originalFileName}</div>
            <div style="margin-top:6px;"><b>Document Center:</b> ${docsCount} rows
              (root id ${docsRootRow ? docsRootRow.folderId : 'n/a'})</div>
            <div><b>Public Images:</b> ${imgsCount} rows
              (root id ${imgsRootRow ? imgsRootRow.folderId : 'n/a'})</div>
            <div style="margin-top:10px; color:#a33; font-weight:bold;">
              This will create real folders on this live site. Nothing has been
              created yet.
            </div>
            <button id="bfi-confirm-start">Confirm and Start</button>
            <button id="bfi-cancel-start" class="secondary">Cancel</button>
            <div id="bfi-log">${logText}</div>
          </div>`;
        document.getElementById('bfi-confirm-start').onclick = onConfirmStartClicked;
        document.getElementById('bfi-cancel-start').onclick = onCancelStartClicked;
      } else if (job.status === 'done') {
        panel.innerHTML = `
          <h3>Bulk Folder Importer — Done</h3>
          <div id="bfi-body">
            <div id="bfi-progress">${done} / ${total} rows processed</div>
            <button id="bfi-download">Download Report</button>
            <button id="bfi-reset" class="secondary">Start New Import</button>
            <div id="bfi-log">${logText}</div>
          </div>`;
        document.getElementById('bfi-download').onclick = () => buildReportAndDownload(job);
        document.getElementById('bfi-reset').onclick = async () => {
          if (await customConfirm('Clear this completed job and start a new import?')) {
            clearJob();
            await flush(); location.reload();
          }
        };
      } else if (job.status === 'stopped') {
        // RELAY EDIT (3): own panel for a stopped job, with a way to clear it.
        panel.innerHTML = `
          <h3>Bulk Folder Importer — Stopped</h3>
          <div id="bfi-body">
            <div id="bfi-progress">${done} / ${total} rows processed</div>
            <div style="color:#555;">The run was stopped. Rows not yet processed show no status in the report.</div>
            <button id="bfi-download">Download Report</button>
            <button id="bfi-reset" class="secondary">Clear job</button>
            <div id="bfi-log">${logText}</div>
          </div>`;
        document.getElementById('bfi-download').onclick = () => buildReportAndDownload(job);
        document.getElementById('bfi-reset').onclick = async () => {
          if (await customConfirm('Clear this stopped job?')) {
            clearJob();
            await flush(); location.reload();
          }
        };
      } else {
        panel.innerHTML = `
          <h3>Bulk Folder Importer — Running</h3>
          <div id="bfi-body">
            <div id="bfi-progress">${done} / ${total} rows processed</div>
            <div style="color:#555;">Leave this tab open. The page will reload repeatedly — that's expected.</div>
            <button id="bfi-stop" class="secondary">Stop / Reset</button>
            <div id="bfi-log">${logText}</div>
          </div>`;
        document.getElementById('bfi-stop').onclick = async () => {
          if (await customConfirm('Stop the import? Progress so far will be kept, but the run will halt.')) {
            job.status = 'stopped';
            saveJob(job);
            await flush(); location.reload();
          }
        };
      }

      const logEl = document.getElementById('bfi-log');
      if (logEl) logEl.scrollTop = logEl.scrollHeight;
    }

    // RELAY EDIT (1): the original onStartClicked, split into three pieces. Same logic, same order.

    // Reads the folder sheets from an already-parsed workbook. Returns null if there are none.
    function parseSheets(workbook) {
      const docsSheetName = findSheetName(workbook, 'docs');
      const imgsSheetName = findSheetName(workbook, 'imgs');
      if (!docsSheetName && !imgsSheetName) return null;
      try {
        const docsRows = docsSheetName ? sheetToRows(workbook.Sheets[docsSheetName], 'docs') : [];
        const imgsRows = imgsSheetName ? sheetToRows(workbook.Sheets[imgsSheetName], 'imgs') : [];
        docsRows.sort((a, b) => a.depth - b.depth);
        imgsRows.sort((a, b) => a.depth - b.depth);
        // RELAY FIX: the first row (lowest depth) stands for the root folder and is never created, so it
        // must really be the root ("Home"); otherwise a real folder would be skipped and its children
        // created at the top level.
        for (const [rows, sheet] of [[docsRows, docsSheetName], [imgsRows, imgsSheetName]]) {
          if (rows.length && rows[0].fullPath.includes('/')) {
            throw new Error(`Sheet "${sheet}" has no root row: the shallowest row is "${rows[0].fullPath}". Add the root row ("Home", depth 1) and check the Depth Level column.`);
          }
        }
        return { docsSheetName, imgsSheetName, docsRows, imgsRows };
      } catch (e) {
        return { docsSheetName, imgsSheetName, docsRows: [], imgsRows: [], error: e.message };
      }
    }

    // Reads both root folder ids from the live Document Center page (switches tabs in place, no reload).
    async function detectRoots(parsed) {
      // This app remembers which sub-tab was last active across page loads, so
      // don't assume Document Center is currently showing -- force it explicitly.
      // A cold/slow first load of this tree can outlast one wait cycle, so retry
      // a couple of times before giving up rather than aborting on one timeout.
      async function detectRootId(tabLink, otherTabLink) {
        for (let attempt = 1; attempt <= 3; attempt++) {
          if (tabLink && !tabLink.classList.contains('active')) {
            tabLink.click();
            await sleep(600);
          }
          const ready = await waitForTreeReady();
          if (ready) {
            const id = extractIdFromHref(getAddFolderHref());
            if (id) return id;
          }
          await sleep(800); // let a still-loading page catch up before retrying
        }
        return null;
      }

      const docsTab = getDocsTabLink();
      const imagesTab = getImagesTabLink();
      const docsRootId = await detectRootId(docsTab, imagesTab);

      // Switch to Public Images tab (AJAX only, no reload) and detect its root id.
      const imgsRootId = await detectRootId(imagesTab, docsTab);

      // Switch back to Document Center tab so the state machine starts from a known tab.
      if (docsTab) docsTab.click();
      await sleep(400);

      if ((!docsRootId && parsed.docsRows.length) || (!imgsRootId && parsed.imgsRows.length)) {
        return {
          error:
            'Could not detect the root folder id after several tries ' +
            `(Document Center: ${docsRootId ?? 'not found'}, Public Images: ${imgsRootId ?? 'not found'}). ` +
            'The site may still be loading -- wait a moment and try again.',
        };
      }
      return { docsRootId, imgsRootId };
    }

    function buildJob(parsed, roots, fileName, buf) {
      const { docsRows, imgsRows, docsSheetName, imgsSheetName } = parsed;
      const docsMap = {};
      const imgsMap = {};
      if (docsRows.length) {
        docsRows[0].status = 'root';
        docsRows[0].folderId = roots.docsRootId;
        docsMap[docsRows[0].fullPath] = roots.docsRootId;
      }
      if (imgsRows.length) {
        imgsRows[0].status = 'root';
        imgsRows[0].folderId = roots.imgsRootId;
        imgsMap[imgsRows[0].fullPath] = roots.imgsRootId;
      }
      const job = {
        rows: [...docsRows, ...imgsRows],
        docsMap,
        imgsMap,
        sheetNames: { docs: docsSheetName, imgs: imgsSheetName },
        originalFileName: fileName,
        originalB64: arrayBufferToBase64(buf),
        pending: null,
        newIds: [],
        status: 'awaiting_confirmation',
        host: location.host, // RELAY EDIT (2)
        log: [],
        createdAt: Date.now(),
      };
      log(job, `Detected Document Center root id=${roots.docsRootId}, Public Images root id=${roots.imgsRootId}.`);
      log(job, `Loaded ${docsRows.length} Docs rows and ${imgsRows.length} Imgs rows.`);
      return job;
    }

    // The Relay popup has already asked the user to confirm, so go straight to running.
    async function startJob(job) {
      job.status = 'running';
      log(job, 'Import confirmed by user. Starting...');
      saveJob(job);
      renderPanel(job);
      await run();
    }

    async function onConfirmStartClicked() {
      const job = loadJob();
      if (!job || job.status !== 'awaiting_confirmation') return;
      job.status = 'running';
      log(job, 'Import confirmed by user. Starting...');
      saveJob(job);
      renderPanel(job);
      await run();
    }

    async function onCancelStartClicked() {
      if (await customConfirm('Discard this parsed workbook and cancel?')) {
        clearJob();
        await flush(); location.reload();
      }
    }

    // ---------- state machine ----------

    function findNextRowIndex(job) {
      return job.rows.findIndex((r) => r.status === 'pending');
    }

    function resolveParentId(job, row) {
      const map = row.module === 'docs' ? job.docsMap : job.imgsMap;
      const parentPath = computeParentPath(row);
      return map[parentPath] ?? null;
    }

    function recordResult(job, rowIndex, status, folderId, note) {
      const row = job.rows[rowIndex];
      row.status = status;
      row.folderId = folderId ?? null;
      row.note = note || '';
      if (folderId != null) {
        const map = row.module === 'docs' ? job.docsMap : job.imgsMap;
        map[row.fullPath] = folderId;
      }
    }

    // One existence check per row, through the folder tree's JSON endpoint (no page load). Always checked,
    // even under a folder this run just created: a name repeated in the sheet must match the first copy.
    async function existingChild(job, row, parentId) {
      const kids = await folderChildren(parentId, row.module === 'imgs' ? 4 : 0);
      const hits = kids.filter((k) => sameName(k.name, row.folderName));
      return hits.length ? { id: hits[0].id, count: hits.length } : null;
    }

    // Signed out (or the "still logged in?" prompt went unanswered): the job stays saved as running, so it
    // carries on by itself when a Document Center admin page is opened again after signing in.
    function pauseForSignIn(job, e) {
      log(job, `PAUSED: ${e.message} Sign in, then open /Admin/DocumentCenter to continue.`);
      saveJob(job);
      renderPanel(job);
    }

    async function run() {
      // Rows that need no page load (existing folders, errors) are handled in this loop; the loop only
      // leaves the page to open the Add Folder form.
      for (;;) {
        const job = loadJob();
        if (!job) return;
        if (job.status === 'stopped' || job.status === 'done' || job.status === 'awaiting_confirmation') {
          renderPanel(job);
          return;
        }
        renderPanel(job);
        let state = job.pending;
        if (state && state.step === 'check_exists') { job.pending = state = null; } // job saved by an older build

        if (!state) {
          const idx = findNextRowIndex(job);
          if (idx === -1) {
            job.status = 'done';
            log(job, 'All rows processed.');
            saveJob(job);
            renderPanel(job);
            return;
          }
          const row = job.rows[idx];
          const parentId = resolveParentId(job, row);
          if (parentId == null) {
            const pp = computeParentPath(row);
            const parentRow = job.rows.find((r) => r.module === row.module && r.fullPath === pp);
            const why = parentRow ? `parent folder "${pp}" was not created (${parentRow.status}${parentRow.note ? ': ' + parentRow.note : ''})` : `no row for the parent folder "${pp}" in the sheet`;
            recordResult(job, idx, 'error', null, `Skipped: ${why}.`);
            log(job, `ERROR "${row.fullPath}": ${why}.`);
            saveJob(job);
            continue;
          }
          let found;
          try {
            found = await existingChild(job, row, parentId);
          } catch (e) {
            if (e.fatal) { pauseForSignIn(job, e); return; }
            row.retries = (row.retries || 0) + 1;
            if (row.retries > MAX_ROW_RETRIES) {
              recordResult(job, idx, 'error', null, `Could not read the folder tree (${e.message}).`);
              log(job, `ERROR "${row.folderName}": could not read the folder tree, giving up (${e.message}).`);
            } else {
              log(job, `Folder tree read failed for "${row.folderName}" (${e.message}); retrying...`);
              await sleep(3000 * row.retries);
            }
            saveJob(job);
            continue;
          }
          if (found) {
            recordResult(job, idx, 'exists', found.id, found.count > 1 ? `Matched existing folder (${found.count} folders share this name here; used the first).` : 'Matched existing folder.');
            log(job, `"${row.folderName}" already exists (id=${found.id}). Skipping creation.`);
            saveJob(job);
            continue;
          }
          job.pending = { step: 'awaiting_create', rowIndex: idx, parentId };
          log(job, `Creating "${row.folderName}" under parent ${parentId}...`);
          saveJob(job);
          await navigateTo(`/Admin/DocumentCenter/Folder/Add/${parentId}?renderMode=0&loadSource=${row.module === 'imgs' ? 4 : 0}`);
          return;
        }

        if (state.step === 'awaiting_create') {
          const row = job.rows[state.rowIndex];
          const ready = await waitFor(() => document.querySelector('input[name="txtTitle"]'));
          if (!ready) {
            row.retries = (row.retries || 0) + 1;
            if (row.retries > MAX_ROW_RETRIES) {
              recordResult(job, state.rowIndex, 'error', null, 'Add Folder form never appeared.');
              log(job, `ERROR "${row.folderName}": Add Folder form never appeared.`);
              job.pending = null;
              saveJob(job);
              continue;
            }
            saveJob(job);
            await navigateTo(location.pathname + location.search);
            return;
          }
          fillNameField(row.folderName);
          job.pending = { step: 'awaiting_create_result', rowIndex: state.rowIndex, parentId: state.parentId };
          saveJob(job);
          await flush();
          await sleep(300);
          if (!clickSaveAndPublish()) {
            recordResult(job, state.rowIndex, 'error', null, 'Save and Publish button not found.');
            job.pending = null;
            saveJob(job);
            continue;
          }
          return;
        }

        if (state.step === 'awaiting_create_result') {
          // Confirm in the folder tree rather than trusting the page we landed on: a slow save can land
          // somewhere unexpected and still have created the folder, and retrying would make a duplicate.
          const row = job.rows[state.rowIndex];
          const urlId = isOnIndexPage() ? parseIdFromCurrentUrl() : null;
          let found = null, err = '';
          for (let i = 0; i < 3 && !found; i++) {
            try {
              const kids = await folderChildren(state.parentId, row.module === 'imgs' ? 4 : 0);
              found = kids.find((k) => urlId && k.id === String(urlId)) || kids.find((k) => sameName(k.name, row.folderName)) || null;
            } catch (e) {
              if (e.fatal) { pauseForSignIn(job, e); return; }
              err = e.message;
            }
            if (!found) await sleep(1500 * (i + 1));
          }
          if (found) {
            recordResult(job, state.rowIndex, 'created', found.id, 'Created new folder.');
            (job.newIds = job.newIds || []).push(String(found.id));
            log(job, `Created "${row.folderName}" (id=${found.id}).`);
          } else {
            recordResult(job, state.rowIndex, 'error', null, `Saved, but no folder named "${row.folderName}" appeared under parent ${state.parentId} (page: ${location.pathname}${err ? '; ' + err : ''}).`);
            log(job, `ERROR "${row.folderName}": not found under parent ${state.parentId} after saving.`);
          }
          job.pending = null;
          saveJob(job);
          continue;
        }
        return;
      }
    }

    // Dry run: how many folder rows already exist and how many would be created, read from the folder tree
    // (one request per parent folder). Nothing is created.
    async function preview(parsed, roots) {
      const out = { create: 0, exists: 0, repeat: 0, errors: [] };
      const sets = [[parsed.docsRows, roots.docsRootId, 0, 'Document Center'], [parsed.imgsRows, roots.imgsRootId, 4, 'Public Images']];
      for (const [rows, rootId, loadSource, label] of sets) {
        if (!rows.length) continue;
        const ids = new Map([[rows[0].fullPath, String(rootId)]]); // path -> id, or null when it will be new
        const kidsOf = new Map();
        for (const row of rows.slice(1)) {
          if (ids.has(row.fullPath)) { out.repeat++; continue; }
          const pp = computeParentPath(row);
          if (!ids.has(pp)) { out.errors.push(label + ': "' + row.fullPath + '" has no row for its parent "' + pp + '"'); continue; }
          const pid = ids.get(pp);
          if (pid === null) { out.create++; ids.set(row.fullPath, null); continue; }
          if (!kidsOf.has(pid)) kidsOf.set(pid, await folderChildren(pid, loadSource));
          const hit = kidsOf.get(pid).find((k) => sameName(k.name, row.folderName));
          if (hit) { out.exists++; ids.set(row.fullPath, hit.id); } else { out.create++; ids.set(row.fullPath, null); }
        }
      }
      return out;
    }

    // ---------- entry point ----------

    const onDocumentCenter = () => /\/Admin\/DocumentCenter/i.test(location.pathname);

    // Runs on every admin page load. Only Document Center pages can resume a job.
    async function main() {
      if (!onDocumentCenter()) return;
      const job = loadJob();
      if (!job) return;
      if (job.host && job.host !== location.host) { renderForeignJobPanel(job); return; } // RELAY EDIT (2)
      renderPanel(job);
      if (job.status === 'running') {
        await run();
      }
    }

    return { parseSheets, detectRoots, buildJob, startJob, preview, main, onDocumentCenter, hasJob: () => !!loadJob() };
  })();

  // =====================================================================================
  // 3. UI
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
  const BADGE = { new: '#1b7f3b', exists: '#777', repeat: '#777', toolong: '#b3261e' };
  const LABEL = { new: 'NEW', exists: 'EXISTS - skip', repeat: 'REPEAT - skip', toolong: 'TOO LONG' };

  function downloadText(name, text, type) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: type || 'text/csv' })), download: name });
    document.body.append(a); a.click(); a.remove();
  }

  function openModal() {
    const overlay = el('div', { style: 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:100000;display:flex;align-items:center;justify-content:center' });
    const box = el('div', { style: 'background:#fff;color:#222;padding:20px;border-radius:6px;width:760px;max-width:94vw;max-height:90vh;overflow:auto;font:14px Arial,sans-serif' });
    overlay.append(box); document.body.append(overlay);
    const close = () => overlay.remove();

    let plan = null, results = [], busy = false, fileObj = null, fileBuf = null;
    const sectionsEl = el('div'), logEl = el('div', { style: 'margin-top:10px;font-size:13px;white-space:pre-wrap;max-height:160px;overflow:auto;background:#f6f6f6;padding:6px;display:none' });
    const folderEl = el('div');
    const summaryEl = el('div', { style: 'margin-top:8px' });
    const guess = MODULES.find(m => m.pathRe.test(location.pathname));
    const sel = el('select');
    MODULES.forEach(m => sel.append(el('option', { value: m.id, textContent: m.label, selected: guess && guess.id === m.id })));
    const csvRow = el('div', { style: 'display:none;margin:6px 0' }, 'CSV is for module: ', sel);
    const file = el('input', { type: 'file', accept: '.xlsx,.xls,.csv' });
    const dryBtn = el('button', { type: 'button', textContent: 'Dry run', disabled: true });
    const liveBtn = el('button', { type: 'button', textContent: 'Live run', disabled: true, style: 'margin-left:6px' });
    const dlBtn = el('button', { type: 'button', textContent: 'Download results CSV', disabled: true, style: 'margin-left:6px' });
    const closeBtn = el('button', { type: 'button', textContent: 'Close', style: 'margin-left:6px', onclick: close });

    const log = msg => { logEl.style.display = 'block'; logEl.textContent += msg + '\n'; logEl.scrollTop = logEl.scrollHeight; };
    const included = () => plan ? plan.sections.filter(s => s.include && !s.error && s.problems.every(p => !/^No "Name"/.test(p))) : [];
    const foldersReady = () => !!(plan && plan.folders && plan.folders.include && plan.folders.ready);
    const folderRowCount = f => Math.max(f.parsed.docsRows.length - 1, 0) + Math.max(f.parsed.imgsRows.length - 1, 0); // minus the "Home" placeholder rows

    function refreshSummary() {
      const inc = included();
      const t = inc.reduce((a, s) => ({ n: a.n + s.counts.new, d: a.d + s.counts.exists + s.counts.repeat, l: a.l + s.counts.toolong }), { n: 0, d: 0, l: 0 });
      const fr = foldersReady() ? folderRowCount(plan.folders) : 0;
      summaryEl.textContent = inc.length + ' module(s) selected: ' + t.n + ' to create, ' + t.d + ' duplicate (skipped), ' + t.l + ' too long (fix to include).' + (fr ? ' Plus ' + fr + ' folder row(s).' : '');
      dryBtn.disabled = busy || (!inc.length && !fr);
      liveBtn.disabled = busy || (!inc.length && !fr) || t.l > 0 || (t.n === 0 && !fr);
      liveBtn.title = t.l > 0 ? 'Shorten the names marked TOO LONG first' : '';
    }

    function renderSection(s) {
      const card = el('div', { style: 'border:1px solid #ccc;border-radius:4px;margin:10px 0;padding:8px' });
      const cb = el('input', { type: 'checkbox', checked: s.include, onchange: () => { s.include = cb.checked; refreshSummary(); } });
      const counts = el('span', { style: 'margin-left:8px;color:#555' });
      const setCounts = () => { counts.textContent = s.error ? '' : s.counts.new + ' new, ' + (s.counts.exists + s.counts.repeat) + ' duplicate' + (s.counts.toolong ? ', ' + s.counts.toolong + ' too long' : ''); };
      setCounts();
      card.append(el('div', {}, cb, el('strong', { textContent: ' ' + s.mod.label }), el('span', { style: 'color:#777', textContent: '  (sheet "' + s.sheetName + '", ' + s.items.length + ' rows)' }), counts));
      if (s.error) card.append(el('div', { style: 'color:#b3261e', textContent: s.error }));
      s.problems.forEach(p => card.append(el('div', { style: 'color:#b36b00', textContent: p })));
      const list = el('div', { style: 'max-height:180px;overflow:auto;margin-top:6px' });
      s.items.forEach(it => {
        const tag = el('span', { style: 'display:inline-block;min-width:104px;font-size:11px;font-weight:bold;color:' + BADGE[it.status] });
        const row = el('div', { style: 'padding:1px 0' });
        const setTag = () => { tag.textContent = LABEL[it.status]; tag.style.color = BADGE[it.status]; };
        setTag(); row.append(tag);
        if (it.status === 'toolong' || (s.mod.maxLen && it.status === 'new' && it.name !== it.orig)) {
          const inp = el('input', { type: 'text', value: it.name, style: 'width:60%' });
          const ctr = el('span', { style: 'margin-left:8px;font-size:12px' });
          const upd = () => { ctr.textContent = it.name.length + '/' + s.mod.maxLen; ctr.style.color = it.name.length > s.mod.maxLen ? '#b3261e' : '#1b7f3b'; };
          upd();
          inp.oninput = () => { it.name = clean(inp.value); upd(); classify(s); setTag(); setCounts(); refreshSummary(); };
          inp.onchange = () => renderAll();
          row.append(inp, ctr);
        } else row.append(el('span', { textContent: it.name }));
        list.append(row);
      });
      card.append(list);
      return card;
    }

    function renderFolders() {
      folderEl.textContent = '';
      const f = plan && plan.folders;
      if (!f) return;
      const card = el('div', { style: 'border:1px solid #ccc;border-radius:4px;margin:10px 0;padding:8px' });
      const cb = el('input', { type: 'checkbox', checked: f.include && f.ready, disabled: !f.ready, onchange: () => { f.include = cb.checked; refreshSummary(); } });
      const p = f.parsed;
      card.append(el('div', {}, cb, el('strong', { textContent: ' Folders (Document Center / Public Images)' }),
        el('span', { style: 'color:#777', textContent: '  (' + [p.docsSheetName && 'sheet "' + p.docsSheetName + '"', p.imgsSheetName && 'sheet "' + p.imgsSheetName + '"'].filter(Boolean).join(', ') + ')' })));
      if (p.error) card.append(el('div', { style: 'color:#b3261e', textContent: p.error }));
      else {
        const nd = Math.max(p.docsRows.length - 1, 0), ni = Math.max(p.imgsRows.length - 1, 0);
        card.append(el('div', { style: 'color:#555', textContent: nd + ' Document Center folder row(s), ' + ni + ' Public Images folder row(s) (the "Home" placeholder row in each sheet is never created).' }));
        if (f.error) card.append(el('div', { style: 'color:#b3261e', textContent: f.error }));
        else if (!Folders.onDocumentCenter()) card.append(el('div', { style: 'color:#b36b00', textContent: 'Folders can only run from a Document Center admin page. Open /Admin/DocumentCenter and choose this file again to include them.' }));
        else if (f.ready) card.append(el('div', { style: 'color:#1b7f3b', textContent: 'Root folder IDs found: Document Center ' + f.roots.docsRootId + ', Public Images ' + f.roots.imgsRootId + '.' }));
        else card.append(el('div', { style: 'color:#777', textContent: 'Detecting root folders...' }));
        card.append(el('div', { style: 'color:#777;margin-top:4px', textContent: 'Folders run after categories. The page reloads repeatedly during a folder run; that is expected. Existing folders (same name under the same parent, case and spacing ignored) are reused, not duplicated. A Dry run lists how many exist.' }));
      }
      folderEl.append(card);
    }

    function renderAll() {
      sectionsEl.textContent = '';
      if (plan) {
        plan.sections.forEach(s => sectionsEl.append(renderSection(s)));
        if (plan.ignored.length) sectionsEl.append(el('div', { style: 'color:#777', textContent: 'Sheets not recognised as a module and ignored: ' + plan.ignored.join(', ') }));
        if (!plan.sections.length && !plan.folders) sectionsEl.append(el('div', { style: 'color:#b3261e', textContent: 'No sheet in this file matches a module name.' }));
      }
      renderFolders();
      refreshSummary();
    }

    file.addEventListener('change', async () => {
      results = []; dlBtn.disabled = true; logEl.textContent = ''; logEl.style.display = 'none'; plan = null; renderAll();
      const f = file.files[0]; if (!f) return;
      const isCsv = /\.csv$/i.test(f.name);
      csvRow.style.display = isCsv ? 'block' : 'none';
      try {
        fileObj = f; fileBuf = await f.arrayBuffer();
        // Folder sheets first, so they are not reported as ignored. A CSV is always a single category module.
        const wbProbe = isCsv ? null : XLSX.read(fileBuf, { type: 'array' });
        const parsedFolders = wbProbe ? Folders.parseSheets(wbProbe) : null;
        const claimed = parsedFolders ? [parsedFolders.docsSheetName, parsedFolders.imgsSheetName].filter(Boolean) : [];
        plan = parseWorkbook(fileBuf, isCsv ? { forceModule: sel.value } : { folderSheets: claimed });
        plan.folders = parsedFolders ? { parsed: parsedFolders, include: true, ready: false, roots: null, error: '' } : null;
      } catch (e) { sectionsEl.textContent = 'Could not read the file: ' + e.message; return; }
      summaryEl.textContent = 'Reading existing categories...';
      for (const s of plan.sections) await loadExisting(s);
      renderAll();
      if (plan.folders && !plan.folders.parsed.error && Folders.onDocumentCenter()) {
        summaryEl.textContent = 'Detecting folder roots...';
        const r = await Folders.detectRoots(plan.folders.parsed);
        if (r.error) plan.folders.error = r.error; else { plan.folders.roots = r; plan.folders.ready = true; }
        renderAll();
      }
    });
    sel.onchange = () => { if (file.files[0]) file.dispatchEvent(new Event('change')); };

    async function run(live) {
      const inc = included();
      const runFolders = foldersReady();
      const fr = runFolders ? folderRowCount(plan.folders) : 0;
      if (live) {
        const n = inc.reduce((a, s) => a + s.counts.new, 0);
        const msg = 'LIVE RUN on ' + location.host + '\n\nCreate up to ' + n + ' categories across ' + inc.length + ' module(s)'
          + (fr ? ' and then ' + fr + ' folder row(s)' : '') + '? This publishes them.'
          + (fr ? '\n\nThe folder run reloads this page repeatedly and keeps going unattended.' : '');
        if (!(await askInPage(msg))) return;
      }
      busy = true; refreshSummary(); results = []; logEl.textContent = ''; dlBtn.disabled = true;
      netNotice = log;
      log((live ? 'LIVE RUN' : 'DRY RUN') + ' on ' + location.host);
      let stopped = false;
      try {
        for (const s of inc) results.push(...await runSection(s, live, log));
        const c = k => results.filter(r => r.status === k).length;
        if (inc.length) log('\nCategories done. ' + (live ? 'Created ' + c('created') + ', failed ' + c('failed') : 'Would create ' + c('would create') + ', blocked ' + c('blocked')) + ', skipped ' + c('skipped') + '.');
        if (runFolders && !live) {
          log('\nFolders: checking what already exists...');
          const p = await Folders.preview(plan.folders.parsed, plan.folders.roots);
          log('Folders: ' + p.create + ' would be created, ' + p.exists + ' already exist' + (p.repeat ? ', ' + p.repeat + ' repeated in the sheet' : '') + (p.errors.length ? ', ' + p.errors.length + ' problem(s):\n  ' + p.errors.slice(0, 20).join('\n  ') : '') + '.');
        }
      } catch (e) {
        stopped = true;
        if (e.partial) results.push(...e.partial);
        log('\nSTOPPED: ' + e.message);
      }
      busy = false; dlBtn.disabled = !results.length; renderAll();
      if (stopped) return;
      if (live && runFolders) {
        // The folder run navigates away, which would lose the category results, so save them first.
        if (results.length) downloadText('relay-category-results.csv', toCsv(results));
        log('\nStarting folders. This page will reload; progress and the Download Report button appear in the panel at the bottom right.');
        await sleep(800);
        const job = Folders.buildJob(plan.folders.parsed, plan.folders.roots, fileObj.name, fileBuf);
        close();
        await Folders.startJob(job);
      }
    }
    dryBtn.onclick = () => run(false);
    liveBtn.onclick = () => run(true);
    dlBtn.onclick = () => downloadText('relay-category-results.csv', toCsv(results));

    box.append(
      el('h2', { textContent: 'Bulk Create Categories and Folders', style: 'margin:0 0 4px' }),
      el('div', { style: 'color:#555', textContent: 'Site: ' + location.host }),
      el('p', { textContent: 'Choose an XLSX with one sheet per module (any order; sheet names like "Agenda Center", "Bids", "Calendar", "FAQ", "Facilities", "Form Center", "Jobs", "News Flash"). Row 1 is the header with a "Name" column, and an optional "Description". Folders use the importer sheets "Docs - All Folders" and "Imgs - All Folders". A CSV is applied to one category module you pick.' }),
      file, csvRow, summaryEl, sectionsEl, folderEl,
      el('div', { style: 'margin-top:12px' }, dryBtn, liveBtn, dlBtn, closeBtn),
      logEl
    );
  }

  // A saved folder job owns the bottom-right corner while it is on a Document Center page.
  Folders.main();
  if (!(Folders.onDocumentCenter() && Folders.hasJob())) {
    document.body.append(el('button', { type: 'button', textContent: 'Relay: Bulk Create', onclick: openModal,
      style: 'position:fixed;right:20px;bottom:20px;z-index:99999;padding:8px 14px;background:#0b5394;color:#fff;border:0;border-radius:4px;cursor:pointer;font:13px Arial,sans-serif' }));
  }
})();
