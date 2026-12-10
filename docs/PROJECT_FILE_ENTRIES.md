# Proposed entries for the WebCentral Relay project files

Drafts to paste into `API_REFERENCE.md`, `decisions-log.md`, `roadmap.md` and `TODO.md`. Nothing here has been added to those files. Decided items come from the user's explicit choices; anything open is labelled Open, not Decided.

## For decisions-log.md (Decided)

| # | Decision | Notes |
|---|---|---|
| 1 | Bulk tools read one XLSX; sheets are matched by name, in any order; missing sheets are skipped. | Same file works for Create and Destroy. |
| 2 | Everything Create makes is published. | |
| 3 | Existing names (case and spacing ignored) and names repeated in the file are skipped, not duplicated. | |
| 4 | Calendar names over 50 characters are flagged with a live counter so they can be shortened before running. | |
| 5 | The existing bulk folder importer is embedded with its logic unchanged. It is driven from the same XLSX (sheets `Docs - All Folders`, `Imgs - All Folders`), runs after categories, and only from a Document Center admin page. | Changes made around it: no upload screen, the job records its host and a job for another host is never resumed, a stopped-job panel with report download and Clear job. |
| 6 | Engine code (create, destroy, folders) is kept separate from UI so it can move between Tampermonkey and the extension unchanged. The `src/*.user.js` files are the source of truth; `build.js` produces the extension bundle. | |
| 7 | Destroy order is always: clear contents, unpublish category, delete category, verifying by re-listing after each step. | Sites refuse to delete categories with published items. |
| 8 | Destroy removes only what is explicitly chosen (names in the file, or ticked in the picker). A Live run names the site and the count, and requires typing DELETE. An optional name-prefix safeguard blocks everything else. | |
| 9 | "Also delete everything inside each category" is a checkbox, on by default. Off means category-only; a category that still has items does not delete. | Contents-only-keep-the-category was considered and not chosen. |
| 10 | "Pick from this site" is the default Destroy source; one module at a time. | Multi-module picking deferred. |
| 11 | The extension is standalone (Create and Destroy together), opened from the toolbar icon, with no buttons added to the page. One Relay window at a time. | |
| 12 | Destroy testing is on ZZ-prefixed items created for testing. | |

## For API_REFERENCE.md (summary table)

Full detail is in `docs/MODULE_MECHANISMS.md`. Suggested summary:

| Module | Category create | Category unpublish / delete | Content clearing |
|---|---|---|---|
| Agenda Center | MVC form | `Category/BulkUnpublish`, `Category/BulkDelete` | Page-driven in a frame (agendas, items, default items) |
| Form Center | MVC form | `Category/BulkUnpublish`, `Category/BulkDelete` | `Item/BulkUnpublish`, `Item/BulkDelete` (`itemActionIDList`, `categoryID`) |
| Facilities | MVC form | `Category/DoBulkAction` (2 / 16) | `Item/UpdateStatus` (statusID 10), `Item/CanBeDeleted`, `Item/Delete` per facility |
| Calendar | WebForms postback | `quickEditAction` calendarUnpublish / calendarDelete | Checkbox sweep; requires `Previous=true,false` + `fromViewOptions=1` to see past events |
| Jobs | WebForms postback | `strBulkAction` UnpublishCat / DeleteCat | Checkbox sweep |
| Bids | Legacy list form | `strPage` BidCategoryUnpublish / BidCategoryDelete | Checkbox sweep |
| FAQ | Legacy list form | `strPage` CategoryUnpublish / CategoryDelete | Checkbox sweep |
| News Flash | Legacy list form | `strPage` CivicAlertCategoryUnpublish / CivicAlertCategoryDelete | Checkbox sweep |
| Quick Links | Legacy list form (`strAction`) | `strAction` qlCategoryUnpublish / qlCategoryDelete | Checkbox sweep via `qlLinkList` |
| Staff Directory | Legacy tree form (`strPage` CategoryForm / CategoryInsertModify) | `strPage` CategoryUnpublish / CategoryDelete | Recursive: `ItemUnpublish`/`ItemDelete` for staff, sub-departments removed first |
| Document Center / Public Images folders | Folder importer (UI-driven) | `Folder/Unpublish/{id}`, `Folder/Delete/{id}` | `Document/Unpublish`, `Document/Delete` per document after a reference check; referenced items and folders are never removed |

Note for this file: these are admin-page (form) mechanisms, not APIs. Do not read the table as saying a public API exists for any module.

## For roadmap.md (Open, not decided)

- Quick Links (0.6.0), Staff Directory, Facilities clearing and the folder destroyer (0.7.0) need an end-to-end run from the extension. Form Center archived forms are not handled.
- Folder destroyer: live-verify document unpublish/delete and a Public Images folder; handle archived documents.
- Audit every module's default view filters for hidden items that block category deletion (Calendar's past events were the first case; Agenda, News Flash, Bids, Jobs, FAQ not yet checked).
- Multi-module picking in Destroy.
- Contents-only mode (clear everything inside, keep the category).
- Hand-off to the coworker building the extension shell: decide whether the UI is replaced and only the engines are kept (see `EXTENSION_NOTES.md` section 3).
- Verify folder importer resume under `chrome.storage` (async writes).
- Calendar recurring series; Calendar archived events.

## For TODO.md

- [ ] Confirm `background.js` (0.5.1 on-demand injection) in Chrome; `node --check background.js`.
- [ ] Run the verification items listed in `VERIFICATION_LOG.md` section 7.
- [ ] Commit `docs/`, `src/`, `build.js`, `manifest.json`, `background.js`, `content.js` with a build-log entry.
- [ ] Remove or archive the older stand-alone userscript copies once the extension is the supported path.

## Questions to settle with owners (flag before building)

- **Jared (migration rules):** is destroying content inside categories ever in scope for migration clean-up, or is this a training/test-site tool only? This affects whether the prefix safeguard should be mandatory outside test sites.
- **Stage contract:** the bulk tools sit between Plan and Content (they create the containers the Content stage fills). Does the stage contract doc need an entry for them, and for the shared XLSX template?
- **Client data:** docs and CSVs use Site labels and URL patterns only. Results CSVs from real runs contain real category names; keep them outside the repo.
