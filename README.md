# WebCentral Relay - Bulk Tools (Chrome extension, v0.8.0)

Internal CivicPlus tool for the D10 to Central migration. Bulk create and bulk destroy categories (10 modules)
and Document Center / Public Images folders on a CivicPlus Central site, driven by one XLSX.

Originally built by Jesse Porquis (up to 0.7.0, received as `relay-extension-11.18`). The first commit in
this repository is that version, unchanged. Later commits are fixes on top of it; see
`docs/EXTENSION_NOTES.md` (version history) and `docs/VERIFICATION_LOG.md` (what was tested, and how).

Click the extension icon on any Central admin page (/Admin/...) and a panel opens with two tools:
Bulk Create (categories for all modules plus Document Center / Public Images folders) and Bulk Destroy
(unpublish and delete categories, optionally everything inside them). No buttons are added to the page.

## Install / reload
1. chrome://extensions, Developer mode on, Load unpacked, pick this folder.
2. After any change, click the reload arrow on the extension card, then refresh the admin tab.
3. Disable any Tampermonkey versions of these scripts so nothing runs twice.

If the icon shows a red "!" the tab has no Relay script: open an /Admin/ page and refresh it.

## Files
- manifest.json, background.js (icon click -> message to the page), content.js (generated, committed so
  Load unpacked works without a build step), vendor/xlsx.full.min.js (SheetJS 0.18.5, Apache-2.0)
- src/create.user.js and src/destroy.user.js: the source of truth (still valid Tampermonkey scripts)
- build.js: regenerates content.js. Run `node build.js` after changing either file in src/.
  `node build.js --test` adds a page hook used only for automated testing; never ship that build.
- templates/: the blank workbook. test/: the ZZ test workbooks used to verify 0.8.0.
- docs/: user guide, build notes, module mechanisms, verification log.

## Safety
- Test on a training site with ZZ-prefixed names. Use the "Only names starting with" safeguard in Destroy.
- Destroy is permanent. Always do a Dry run first.
