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

## 9. 0.8.0 fixes (2026-12-09, live on a CivicPlus training site, ZZ data only)

Run from the extension in Chrome, automated through a test build (`node build.js --test`). Workbooks: `test/Relay-0.8.0-ZZ-Test.xlsx` (basic) and `test/Relay-0.8.0-ZZ-Stress.xlsx` (stress).

| Area | Result | Evidence |
|---|---|---|
| Folder names containing "/" (e.g. `Parks/Trails`, `C/D/E`) and their children | Live | Created as single folders under the right parent; tree checked through the folder JSON endpoint |
| Rerun of the same file (existing-folder check) | Live | All folders matched "already exists" in about 2 s, same ids, no duplicates; case and spacing ignored ("sub a" matched "Sub A") |
| Speed | Live | About 4 s per new folder; existing folders well under 1 s with no page load |
| Stress create | Live | Categories: 60 created, 0 failed, 30 skipped as intended (case, spacing, repeats). Folders: 84/84 rows, no errors (30-wide parent, 7-deep chain with slash names, special characters) |
| Name repeated in the sheet under a folder created in the same run | Live: bug found, then fixed | "Child 01" was created twice. Fix: the existence check always runs. Fix built but not yet rerun live |
| Destroy folders, one run | Live | Document Center: 44 destroyed, 0 failed (137 s). Public Images: 43 destroyed, 0 failed |
| Destroy categories, one run, all 10 modules | Live | 80 destroyed, 0 failed (about 17 min; Agenda Center and Bids about 13-15 s each). A reread afterwards showed 0 left in every module and no ZZ folders |
| Central "still logged in?" prompt during a run | Live: problem found, then changed | A scripted click on Refresh Session is popup-blocked and the site then shows a native alert that freezes the page. Relay now pauses and asks the user to click it; the run continued after a real click. New message not yet seen live |
| Dry run keeps the ticked list (Live run usable straight after) | Fix built, not yet live | Before the fix the list was cleared after a Dry run |
| Ignore a slow module read that finishes after a module switch | Fix built, not yet live | Found by reading the code |
| Paged clearing (category with many items), signed-out mid-run | Sim / not tested live | Paged clearing simulated offline (47 items, 10 per page; 2 undeletable reported correctly) |

All 0.8.0 test data (ZZ categories in 10 modules, ZZ folders in both repositories) was removed by the Destroy run above.

## 10. 0.8.1 Agenda Center clearing (2026-12-10, live on a CivicPlus training site)

Problem found by a user run: every Agenda Center category came back "not deleted" with `w.agendaBulkActionsEx is not a function`. The extension cannot call functions the page defines, so clearing Agenda Center contents never worked in the extension build (0.7.0 and 0.8.0); only empty Agenda categories could be deleted, which is why the 0.8.0 ZZ tests (empty categories) passed.

Fix: 0.8.1 sends the page's own requests directly (see MODULE_MECHANISMS 3.3).

| Check | Result |
|---|---|
| Single request test: Agenda/BulkDelete on a ZZ draft agenda | Live: 200, agenda gone |
| Destroy, all 13 Agenda Center categories, contents cleared first, one run | Live: destroyed 13, not deleted 0, failed 0. Agendas removed per category 1, 1, 100, 90, 225, 1, 2, 195, 2, 11, 3, 124, 1 (756 in all, matching the counts before the run). Reread afterwards: 0 categories left |
| Dry run keeps the ticked list | Live: the Live run started straight after a Dry run with all 13 still ticked |
| Item/BulkDelete (loose and default items) | Not exercised: the site had none |

Note: Chrome was first still running a 0.8.0 copy from a downloaded zip and showed the old error; after loading this folder and refreshing the tab, 0.8.1 ran as above. Check the version on chrome://extensions before testing.
