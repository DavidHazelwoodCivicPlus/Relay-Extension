# Verification Log

What has actually been proven, how, and what has not. "Verified live" means run against a CivicPlus training site. Test data was ZZ-prefixed; destroy testing on anything else was done only by the user.

Legend: **Live** = verified against the real site. **Sim** = verified in a simulated page (jsdom) only. **Not tested** = written but never run.

## 1. Bulk Create

| Area | Result | Evidence |
|---|---|---|
| Category create, all 8 modules | Live | User ran the full suite; results CSV showed created / skipped (existing) / skipped (repeated in file) for every module |
| Calendar name over 50 characters flagged, live counter | Live | Test workbook includes a long name |
| Sheets found by name in any order, alias names | Live | Test workbook with alternate sheet names |
| Dry run vs Live run | Live | User run |
| Folder importer embedded unchanged | Live (as part of the suite run) | User reported the combined suite worked |
| Folder importer: results CSV auto-downloaded before folder handoff | Live (suite run) | |
| Folder importer resume after reload under `chrome.storage` | **Not tested** | Writes are async in the extension |

Test workbooks: `Relay-Category-Test-Workbook.xlsx`, `Relay-Category-and-Folder-Test-Workbook.xlsx`.

### 1.1 Quick Links (create)

Category create verified live by hand on a ZZ category (created published, confirmed in the returned list), then removed. The module config in `create.user.js` and the sheet alias (`Quick Links`) are Sim only: both engines list 9 modules and the alias resolves. **Not yet run from the extension.**

## 2. Bulk Destroy: categories

| Module | Unpublish + delete | Evidence |
|---|---|---|
| Agenda Center | Live | ZZ categories |
| Form Center | Live | ZZ categories |
| Facilities | Live | ZZ categories |
| Jobs | Live | ZZ categories |
| Calendar | Live | ZZ calendars; also user run |
| Bids | Live | ZZ categories |
| FAQ | Live | ZZ categories |
| News Flash | Live | ZZ categories |
| Quick Links | Live (by hand) | ZZ category: unpublish then delete via `qlCategoryUnpublish` / `qlCategoryDelete`. Not yet run through the engine |

## 3. Bulk Destroy: content clearing

| Module | Result | Evidence / notes |
|---|---|---|
| News Flash | Live | ZZ item created, unpublished, deleted, list empty |
| FAQ | Live | same |
| Bids | Live | same |
| Jobs | Live | same |
| Calendar, current events | Live | ZZ event unpublished, deleted, list empty |
| Calendar, past events | Live | User run: a category with 5 past events cleared and deleted after the `Previous=true,false` fix. The first two attempts failed and are documented in `MODULE_MECHANISMS.md` 3.2 |
| Calendar, recurring series | **Not tested** | May open a series choice |
| Agenda Center, unpublished agendas | Live | ZZ agenda deleted through the page's own function |
| Agenda Center, items | Live | ZZ item deleted (no unpublish needed) |
| Agenda Center, published agendas (unpublish step) | **Not tested** | Assumed same pattern as delete |
| Agenda Center, default items, other item states | **Not tested** | Tab and checkbox names inferred |
| Facilities items | **Not built** | Needs a site Location record to create test data (see `MODULE_MECHANISMS.md` 3.5) |
| Form Center forms | Live (by hand) | ZZ form: publish, unpublish, delete via the `Item/Bulk*` POSTs; the category then deleted cleanly. The engine's `clearItems` wiring is Sim only |
| Form Center archived forms | **Not tested** | Not handled |
| Quick Links links | Live (by hand) | ZZ link: unpublish, delete via the bulk form; category then unpublished and deleted. Engine wiring is Sim only |
| Engine `clearItems` code path end to end | Sim | Stubbed module handlers; log wording, counts and ordering checked |

### 3.1 Added in 0.7.0

| Item | Result | Evidence |
|---|---|---|
| Facilities items: unpublish, delete | Live (by hand, in-page) | ZZ facility in a ZZ category: `UpdateStatus` statusID 10 moved the flag 50 to 53, `CanBeDeleted` returned Deletable 0, `Delete` returned Deleted true, list empty; ZZ category then deleted. Engine `clearItems` wiring: written, not run |
| Facilities with reservations / sub-facilities | **Not tested** | Left in place by design |
| Staff Directory: create department, publish/unpublish/delete, staff, nested sub-departments, cascade delete | Live (by hand) | ZZ tree |
| Staff Directory destroy handler (`clearItems`, unpublish, remove) | Live (code run in-page) | Nested ZZ tree: 3 cleared, 0 remaining, then unpublish and remove, list empty. Not yet run through the engine UI |
| Staff Directory create handler | Not run through the engine | Written from the verified calls |
| Folder tree listing by ID (Docs root 1, Images root 56) | Live | JSON POST returns children for any folder ID |
| Folder unpublish + delete, Document Center | Live (by hand) | ZZ folder: unpublish `true`, delete `{"Children":false,"Successful":true}`, no longer listed |
| Folder destroyer engine (path matching, deepest first, `findOne`) | Sim | Node run with a mocked site: 12 modules listed, sheet aliases resolve, tree crawl gives full paths, deepest folder processed first |
| Document clearing in folders | Sim; list call Live | Document list call run live (read only). Mock run: unreferenced documents unpublished and deleted, a referenced one kept and named in the reason. Document Unpublish/Delete calls are from the page's own code; no test document could be uploaded (upload widget not scriptable), so **not run live** |
| Document / folder reference checks | Live (document), empty-case Live (folders) | `LinkedDocuments/GetLinks` returned the referencing page for a real referenced document and empty otherwise; folder checks return empty for unreferenced folders |
| Public Images folder delete | **Not tested** | Same endpoints assumed |
| Facilities left-in-place reasons | Sim | Facility ID and site code are put in the log and CSV |
| Release build | Done | `node build.js`, `node --check` on content.js, src files and background.js all pass |

## 4. Destroy UI

| Item | Result | Evidence |
|---|---|---|
| "Pick from this site" list, filter, select all/none | Live (Calendar) and Sim | User used it on a training site |
| Same-named categories picked individually (bound by ID) | Sim | |
| "Also delete everything inside" checkbox | Sim; on-path Live | Unchecked path not run live |
| Typed DELETE confirmation, prefix safeguard | Live | |
| Per-category item counts in the log | Live | Seen in user's screenshot ("cleared 5 item(s), unpublished, then deleted") |

## 5. Extension

| Item | Result | Evidence |
|---|---|---|
| Toolbar icon opens launcher; tools open over it | Live | User confirmed |
| One window at a time; Close returns to launcher | Live | User confirmed working after 0.5.0 |
| Floating page buttons removed | Live | |
| On-demand script injection from `background.js` (0.5.1) | **Not tested** | Written; the syntax check was interrupted and the sandbox was unavailable afterwards. Confirm with `node --check background.js` and a real reload |
| `chrome.storage` shim | Sim | Read/write/delete checked in jsdom |

## 6. Mistakes on record (so they are not repeated)

- Early destroy exploration used page scripts with a hook that did not intercept the AJAX call, so a ZZ Agenda category and a ZZ Calendar were really deleted, and a ZZ Jobs category was unpublished. All were test items created for that purpose; no other site data was touched.
- Calendar "no items found" was wrong twice (past events hidden by default; then the `Previous` flag needing the `true,false` pair). Lesson: an empty list followed by a refused delete means a view filter is hiding items.
- A fetched Agenda category page does not contain the item checkboxes (rendered after load), so verifying by plain fetch gave false "empty" readings. Verify in a real frame.

## 7. Next verification to do

1. From the extension (0.6.0): create a ZZ Quick Links category from the template, then destroy it with and without a link in it; same for a ZZ Form Center category with a form in it.
2. Confirm `background.js` and the 0.5.1 injection fallback in Chrome (the user reports the icon works; the fallback path itself is unconfirmed).
3. Audit each module's default view filters for hidden items (Section 4 of `MODULE_MECHANISMS.md`), including Form Center archived forms.
4. Facilities item clearing: needs one ZZ facility (blocked on a Location record), then build and verify.
5. Folder destroyer: needs a way to list folder IDs by path, then build and verify on ZZ folders.
6. Folder importer resume test under extension storage.
7. Calendar recurring series.

## 8. Test data left on the training site

All ZZ-named test items from this round were removed: Quick Links category and link, Form Center category and form, Staff Directory tree, the ZZ Facilities category and facility, and the ZZ Document Center folder.
