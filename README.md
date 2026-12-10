# WebCentral Relay - Bulk Tools (Chrome extension, v0.2.0)

Click the extension icon on any CivicPlus admin page (/Admin/...) and a panel opens with two tools:
Bulk Create (categories for all modules plus Document Center / Public Images folders) and Bulk Destroy
(unpublish and delete categories, optionally everything inside them). No buttons are added to the page.

## Install / reload
1. chrome://extensions, Developer mode on, Load unpacked, pick this folder.
2. After any change, click the reload arrow on the extension card, then refresh the admin tab.
3. Disable the Tampermonkey versions so nothing runs twice.

If the icon shows a red "!" the tab has no Relay script: open an /Admin/ page and refresh it.

## Files
- manifest.json, background.js (icon click -> message to the page), content.js (generated), vendor/xlsx.full.min.js
- src/create.user.js and src/destroy.user.js: the source of truth (still valid Tampermonkey scripts)
- build.js: regenerates content.js. Run `node build.js` after replacing either file in src/.

## Notes
- GM_getValue/GM_setValue are replaced by chrome.storage.local (loaded once at page start). The folder importer's
  saved job survives page reloads this way. While a folder job is saved, the importer still shows its own
  progress panel on Document Center pages; that is expected.
- Not yet tested in a real Chrome install: a full create/destroy run from the extension, and folder-importer
  resume under chrome.storage (writes are async).
