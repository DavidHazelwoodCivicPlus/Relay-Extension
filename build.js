// Builds content.js from the two userscripts in src/. Run: node build.js
// The userscripts stay the source of truth (they still work in Tampermonkey). This build:
//   1. removes their floating page buttons and registers their modals instead,
//   2. adds a GM_* shim backed by chrome.storage.local,
//   3. adds the launcher panel that the toolbar icon opens (Bulk Create / Bulk Destroy).
const fs = require('fs');
const strip = s => s.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');
let create = strip(fs.readFileSync(__dirname + '/src/create.user.js', 'utf8'));
let destroy = strip(fs.readFileSync(__dirname + '/src/destroy.user.js', 'utf8'));

// 1. Replace the floating buttons with registration of each tool's opener.
const createBtn = /  if \(!\(Folders\.onDocumentCenter\(\) && Folders\.hasJob\(\)\)\) \{\n    document\.body\.append\(el\('button'[\s\S]*?\}\)\);\n  \}\n/;
const destroyBtn = /  document\.body\.append\(el\('button', \{ type: 'button', textContent: 'Relay: Bulk Destroy'[\s\S]*?\}\)\);\n/;
if (!createBtn.test(create)) throw new Error('create.user.js: floating button block not found');
if (!destroyBtn.test(destroy)) throw new Error('destroy.user.js: floating button block not found');
create = create.replace(createBtn, "  (window.__relayOpen = window.__relayOpen || {}).create = openModal;\n");
destroy = destroy.replace(destroyBtn, "  (window.__relayOpen = window.__relayOpen || {}).destroy = openModal;\n");

// Test build (node build.js --test): the page itself can open the launcher with
// window.postMessage({ relayTest: 'open' }, '*'), so a test can run without the toolbar icon. A normal build
// (node build.js) has no such hook. The page's own scripts can already do anything the signed-in admin can,
// so this adds no new power, but it is still kept out of normal builds.
const TEST = process.argv.includes('--test');
const testHook = `
  window.addEventListener('message', e => { if (e.source === window && e.data && e.data.relayTest === 'open') openLauncher(); });
  document.documentElement.dataset.relayTestBuild = '1';
`;

// 2 + 3. Shim and launcher.
const shim = `
  // GM_* replacement. Values are loaded once at start so reads stay synchronous (the folder importer
  // reads its saved job on every page load); writes update the cache and chrome.storage.local.
  // GM_flush() resolves when every write so far has reached storage (the folder importer waits on it before
  // the page reloads). A failed write (for example storage full) is reported in the console, not swallowed.
  const cache = await chrome.storage.local.get(null);
  let writes = Promise.resolve();
  const track = p => { writes = writes.then(() => p).catch(e => console.error('[Relay] storage write failed:', e)); return writes; };
  window.GM_getValue = (k, d) => (k in cache ? cache[k] : d);
  window.GM_setValue = (k, v) => { cache[k] = v; return track(chrome.storage.local.set({ [k]: v })); };
  window.GM_deleteValue = k => { delete cache[k]; return track(chrome.storage.local.remove(k)); };
  window.GM_flush = () => writes;
`;

const launcher = `
  // Launcher: opened by the toolbar icon (see background.js). Picks a tool, then hands over to its panel.
  // One Relay window at a time: the launcher is the home screen; a tool opens over it (launcher hidden),
  // and when the tool is closed the launcher comes back. Clicking the icon again while any Relay
  // window is open does nothing, so windows never stack.
  let relayLauncher = null;
  chrome.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'relay-open') openLauncher(); });
  function openLauncher() {
    if (relayLauncher) return;
    const opens = window.__relayOpen || {};
    const overlay = document.createElement('div');
    overlay.id = 'relay-launcher';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:100000;display:flex;align-items:center;justify-content:center;font:14px Arial,sans-serif';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;color:#222;padding:20px;border-radius:6px;width:420px;max-width:94vw';
    const h = document.createElement('h2'); h.textContent = 'WebCentral Relay' + (TEST_BUILD ? ' (TEST BUILD)' : ''); h.style.cssText = 'margin:0 0 4px';
    const site = document.createElement('div'); site.textContent = 'Site: ' + location.host; site.style.cssText = 'color:#555;margin-bottom:14px';
    relayLauncher = overlay;
    const close = () => { overlay.remove(); relayLauncher = null; };
    const openTool = fn => {
      overlay.style.display = 'none';
      const before = new Set(document.body.children);
      fn();
      const added = [...document.body.children].find(n => !before.has(n) && n !== overlay);
      if (!added) { overlay.style.display = 'flex'; return; }
      const mo = new MutationObserver(() => {
        if (document.body.contains(added)) return;
        mo.disconnect();
        if (relayLauncher === overlay) overlay.style.display = 'flex';
      });
      mo.observe(document.body, { childList: true });
    };
    const mk = (label, sub, color, fn) => {
      const b = document.createElement('button'); b.type = 'button';
      b.style.cssText = 'display:block;width:100%;text-align:left;margin:8px 0;padding:10px 12px;border:0;border-radius:4px;color:#fff;cursor:pointer;background:' + color;
      const t = document.createElement('div'); t.textContent = label; t.style.cssText = 'font-weight:bold;font-size:15px';
      const s = document.createElement('div'); s.textContent = sub; s.style.cssText = 'font-size:12px;opacity:.9;margin-top:2px';
      b.append(t, s); b.onclick = () => openTool(fn); return b;
    };
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Close'; cancel.onclick = close; cancel.style.cssText = 'margin-top:6px';
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    box.append(h, site,
      mk('Bulk Create', 'Categories for every module, plus Document Center and Public Images folders, from one XLSX', '#0b5394', opens.create || (() => alert('Bulk Create is not loaded'))),
      mk('Bulk Destroy', 'Unpublish and delete categories (and everything inside them) listed in an XLSX', '#b3261e', opens.destroy || (() => alert('Bulk Destroy is not loaded'))),
      cancel);
    overlay.append(box); document.body.append(overlay);
  }
` + (TEST ? testHook : '');

const out = '// GENERATED by build.js from src/*.user.js - edit those, not this file.\n(async () => {\n  const TEST_BUILD = ' + TEST + ';\n' + shim + '\n' + create + '\n;\n' + destroy + '\n' + launcher + '\n})();\n';
fs.writeFileSync(__dirname + '/content.js', out);
console.log('content.js written (' + out.length + ' bytes)');
