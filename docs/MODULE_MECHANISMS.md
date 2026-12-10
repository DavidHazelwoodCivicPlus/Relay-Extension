# Module Mechanisms

How each Central admin module is driven by Relay. This was reverse-engineered from each module's admin pages on a training site, so it is the record of "how it actually works", not vendor documentation. Where something was not verified it says so. Status per item is in `VERIFICATION_LOG.md`.

Conventions: `{id}` is a category ID; all requests are same-origin with the user's session; `?`, `=`, `&` appear literally below.

## 1. Three module families (create side)

| Family | Modules | Create mechanism |
|---|---|---|
| MVC | Agenda Center, Facilities, Form Center | GET `/Admin/{Module}/Category/Edit/0`, take `aspnetForm`, set the name field, POST with a save query. Success redirects to `Category/Detail/{id}`. |
| WebForms postback | Calendar, Jobs | Same form approach, with `__EVENTTARGET` set to the publish button's control name so the category saves published. |
| Legacy list-form | Bids, FAQ, News Flash | POST the module page's own form to open a blank category form, then POST it with the name and a publish flag. Success is confirmed by finding the name in the returned list (there is no redirect or ID). |

Rules that apply to all: everything created is published; `Description` is optional and used by Calendar, Jobs, Bids and News Flash only; Calendar names are limited to 50 characters.

**Legacy pages bounce plain fetch.** `.aspx` pages redirect a plain `fetch` to `/Admin/Classic.aspx`. Reads fall back to a hidden iframe navigation, which also exposes resource IDs.

### 1.1 Quick Links (legacy list-form family)

Same pattern as Bids and FAQ, with different field names. List page `/Admin/QuickLinks.aspx`, form `frmQLCategoryList`, POST `/admin/quicklinks.aspx`, the action is in `strAction` (not `strPage`) and the category ID in `intQLCategoryID`. Rows are `tr[data-category-id]` with `a[onclick*=categoryDetails]`.

- **Create:** POST `strAction=qlCategoryAdd`, `ysnSave=0` opens form `qlFormInfo`; set `txtName`, `ysnSave=1`, `ysnPublishDetail=1` and POST again. Success is confirmed by the name appearing in the returned list.
- **Unpublish / delete category:** `strAction=qlCategoryUnpublish` / `qlCategoryDelete`, `ysnSave=1`, `intQLCategoryID={id}`. The row's action menu shows Unpublish when published and Publish when not.
- **Links:** the page refuses to delete a category that contains links.
- **Clear links:** POST `strAction=qlLinkList`, `intQLCategoryID={id}` returns the list with bulk form `frmQLLinkBulkActions` (`strAction=qlLinkBulkAction`). The generic sweep applies: `strBulkAction=Unpublish` with `cboxPublished`, then `Delete` with `cboxUnpublished`.
- **Create a link (for testing):** POST `strAction=qlLinkAdd`, `ysnSave=0`, `intQLCategoryID` opens form `frmQLLinkList`; set `txtLink`, `txtLinkText`, `ysnSave=1`, `save=Save and Publish`, `__VIEWSTATE=''`.

## 2. Destroy: category unpublish and delete

The site refuses to delete a category that has published items (Jobs: "Only categories with no published items will be deleted"; Calendar: "You cannot delete a calendar with published events"), so the order is always: clear contents, unpublish the category, delete the category. The engine re-lists the module after each step to verify it worked.

| Module | Unpublish | Delete | How "published" is read |
|---|---|---|---|
| Agenda Center | POST `/Admin/AgendaCenter/Category/BulkUnpublish/?categoryIDs=,{id}` | POST `/Admin/AgendaCenter/Category/BulkDelete/?categoryIDs={id}` | main-list rows (`.item`) with checkbox `cboxPublishedCategory` / `cboxUnpublishedCategory`. The sidebar omits unpublished categories, so it is not used. |
| Form Center | POST `/Admin/FormCenter/Category/BulkUnpublish` | POST `/Admin/FormCenter/Category/BulkDelete` | same checkbox names. Body (urlencoded, `X-Requested-With`): `bulkActionCategoryIDList={id},` |
| Facilities | POST `/Admin/Facilities/Category/DoBulkAction`, body `id=&ids={id}&possibleActionsValues={flags}&bulkAction=2&refreshOnly=false` | same with `bulkAction=16` | hidden `hdnCategoryPossibleBulkActions` per row (50 published, 53 unpublished). Unpublished when `flags & 2` is 0. A `CanDoBulkAction` GET is called first. |
| Jobs | POST `/admin/JobsII.aspx` with the list page's `aspnetForm`, `strBulkAction=UnpublishCat`, `cboxPublished={id}` | `strBulkAction=DeleteCat`, `cboxUnpublished={id}` | which checkbox a category's ID appears under. |
| Calendar | `aspnetForm` from `/Admin/Calendar.aspx`: `quickEditAction=calendarUnpublish`, `eventID=0`, `calendarID={id}`, `ysnArchShowForce=-1`, `strBulkAction=''`, `__EVENTTARGET=...contentUpdatePanel`; POST `/admin/calendar.aspx?CID={id}` | same with `calendarDelete` | **unknown** (not shown on the list), so unpublish is always attempted first. |
| Bids | form `frmBidCategory`, `strPage=BidCategoryUnpublish`, `ysnSave=1`, `lngBidCategoryID`; POST `/admin/Bids.aspx` | `strPage=BidCategoryDelete` | the Publish/Unpublish option in the row's select. |
| FAQ | form `frmFAQTopicList`, `strPage=CategoryUnpublish`, `ysnSave=1`, `lngFAQTopicID`; POST `/admin/FAQ.aspx` | `strPage=CategoryDelete` | same. |
| News Flash | form `frmAlertDetail`, `strPage=CivicAlertCategoryUnpublish`, `ysnSave=1`, `ysnDeleted=0`, `lngCivicAlertCategoryID`; POST `/admin/CivicAlerts.aspx` | `strPage=CivicAlertCategoryDelete` | same. |
| Quick Links | form `frmQLCategoryList`, `strAction=qlCategoryUnpublish`, `ysnSave=1`, `intQLCategoryID`; POST `/admin/quicklinks.aspx` | `strAction=qlCategoryDelete` | the row's action menu (Unpublish vs Publish). |

## 3. Destroy: clearing contents (items inside a category)

Implemented per module as `clearItems(id)`, returning `{ cleared, remaining }`. A category with `remaining > 0` is left in place and reported "not deleted".

### 3.1 Generic checkbox sweep (Jobs, Calendar, Bids, FAQ, News Flash)

`clearLoop`: read the category's item list; take the form that holds `input[name^=cbox]`; delete every `cbox*` field; set `strBulkAction` and append IDs under the field name. **Unpublish** uses `cboxPublished`; **Delete** uses `cboxUnpublished`. Repeat until the list is empty; stop if a pass makes no progress and report what is left.

| Module | Item list | Bulk post |
|---|---|---|
| News Flash | POST `frmAlertDetail` with `strPage=CivicAlertItemList`, `lngCivicAlertCategoryID={id}` | form `frmBulkActions`, POST `/admin/CivicAlerts.aspx` |
| FAQ | `strPage=ItemList`, `lngFAQTopicID={id}` | form `frmFAQQuestionBulkActions`, POST `/admin/FAQ.aspx` |
| Bids | `strPage=BidItemList`, `lngBidCategoryID={id}` | form `frmBidBulkActions`, POST `/admin/Bids.aspx` |
| Jobs | GET `/admin/Jobs.aspx?CID={id}` | `aspnetForm`, POST `/admin/JobsII.aspx?CID={id}`; actions `Unpublish` then `Delete` (the page's own button name is `DeleteUnpub`, but plain `Delete` works) |
| Calendar | see 3.2 | `aspnetForm`, POST `/admin/calendar.aspx?CID={id}` with `quickEditAction=''` |
| Quick Links | POST `strAction=qlLinkList`, `intQLCategoryID={id}` | form `frmQLLinkBulkActions`, POST `/admin/quicklinks.aspx` |

### 3.2 Calendar: past events are hidden by default

The calendar list hides past events through a view option named `Previous` (unchecked by default). A fetched list shows no past events, so a calendar holding only past events looks empty and the category delete is then refused.

To include them, post the page's form with the options applied:

- `Previous=true` **followed by** `Previous=false` (the ASP.NET checkbox pair: checkbox then its hidden companion). **A lone `Previous=true` is ignored**, and so is `false,true`.
- `fromViewOptions=1`.

The response's list then includes past events; the same form (with the pair) is used for the bulk post. Other view options (Published, Draft, Pending, Submitted, Declined) are on by default. Archived events live in a separate "Go to Archives" view and are not cleared. Recurring series may open a series choice in the UI; untested.

### 3.3 Agenda Center (direct requests, since 0.8.1)

Up to 0.8.0 the engine drove the category page's own functions (`agendaBulkActionsEx`, `itemBulkActionsEx`) in a hidden iframe. That cannot work from the Chrome extension: its scripts are kept apart from the page's, so those functions are not visible ("is not a function"). They also ask with a browser `confirm` box and redraw the list in place rather than reloading the page. Clearing Agenda Center contents therefore never worked in the extension build; only empty categories were deleted.

0.8.1 sends the same requests those functions send (`ListScreen.js`, `redrawPanel`): a POST with `X-Requested-With: XMLHttpRequest` and a urlencoded body `currentComment=`. With that header the endpoints answer 200 (the 404 seen earlier from script is not reproduced).

- Lists (the page loads them the same way; 25 per page, so page 1 is re-read after every action):
  - Agendas: `GET /Admin/AgendaCenter/Agenda/AgendaList?categoryID={id}&page=1`, checkboxes `cboxPublishedAgenda` / `cboxUnpublishedAgenda`.
  - Items: `GET /Admin/AgendaCenter/Item/ItemList?categoryID={id}&defaultItems=False&page=1`, checkboxes such as `cboxSubmittedItems`.
  - Default items: `GET /Admin/AgendaCenter/Item/ItemList?categoryID={id}&defaultItems=True&page=0`, checkboxes `cboxDefaultItems`.
- Actions:
  - `POST /Admin/AgendaCenter/Agenda/BulkUnpublish/?agendaIDs={ids}&categoryID={id}&page=1`
  - `POST /Admin/AgendaCenter/Agenda/BulkDelete/?agendaIDs={ids}&categoryID={id}&page=1` (deletes the agendas' items too)
  - `POST /Admin/AgendaCenter/Item/BulkDelete/?itemIDs={ids}&categoryID={id}&defaultItems={true|false}`
- The reply is the redrawn list HTML, or JSON `{"ErrorMessage": ...}` on a refusal, which is reported.
- Verified live (0.8.1, training site): all 13 Agenda Center categories cleared and deleted in one run, 756 agendas (published and draft; the largest category had 225), 0 failed. Agenda/BulkUnpublish and Agenda/BulkDelete were exercised; Item/BulkDelete uses the same form but the site had no loose or default items, so it is not yet exercised live.
- View options (Published, Draft, Submitted, Declined) are stored per user; an agenda hidden by them is not listed, so its category is reported "not deleted". Archived agendas are not handled.

### 3.4 Form Center (forms in a category)

Plain POSTs work. The category page `/Admin/FormCenter/Category/Detail/{id}` lists forms with `cboxPublishedItem` / `cboxUnpublishedItem`. The page's own bulk buttons POST (urlencoded, `X-Requested-With`) `itemActionIDList={id},` and `categoryID={id}` to `/Admin/FormCenter/Item/BulkPublish`, `BulkUnpublish` or `BulkDelete`. Generic sweep: unpublish published forms, then delete unpublished ones. A form is created at `/Admin/FormCenter/Item/Edit/0?categoryID={id}` by setting `Item.Name` and `Item.SubmitToAddresses` and calling the page's `saveChanges('save', 0, categoryID, 'False')`. Forms in the category archive (`/admin/FormCenter.aspx?CID={id}&FID=-1&strPage=archive`) are not handled and could block a category delete.

### 3.5 Facilities (facilities in a category)

The category page `/Admin/Facilities/Category/Detail/{id}` lists facilities with `categoryBulkActionSelectOne` (value = facility ID) and a per-row `hdnCategoryPossibleBulkActions` (50 published, 53 unpublished; bit 2 set means it can be unpublished). Per facility, urlencoded with `X-Requested-With`:

- Unpublish: `POST /Admin/Facilities/Item/UpdateStatus/` with `id`, `screenFrom=ItemList`, `statusID=10`, `categoryID`, `isParentFacility=False`, `seoName=`, `isAllCategoriesSearch=false`, `pageNumber=1`. The flag changes 50 to 53.
- Delete: `POST /Admin/Facilities/Item/CanBeDeleted/{id}` returns `{"Deletable":0}` when allowed (non-zero means sub-facilities or reservations); then `POST /Admin/Facilities/Item/Delete/{id}` returns `{"Deleted":true}`.

Test data note: the training site has no Location records (the Locations admin 404s) and the save form needs `SelectedCityZipcodeID`. A direct POST to `/Admin/Facilities/Item/Edit/0?saveType=SavePublish&selCityZipcodeID=1&RedirectToReservationForm=False&latitude=39.1&longitude=-96.5&accuracy=1` (with `Item.Name`, parent category) created a facility even though the response redirected to Error.aspx.

### 3.6 Document Center and Public Images folders (built, 0.7.0)

Listing: `POST /admin/DocumentCenter/Folder/_AjaxLoadingReact?type=0` with a JSON body `{"value":"{parentId}","expandTree":false,"loadSource":0,"selectedFolder":{parentId}}` and `X-Requested-With`. It returns `{"Data":[{Text,Value,LoadOnDemand,ParentID,Children}]}`: the direct children of any folder ID. Roots: Document Center is folder 1 (`loadSource` 0); Public Images is folder 56 on the training site (found from `?root=1&type=1`, which lists the root's single child; `loadSource` 4). The tool crawls `LoadOnDemand` nodes breadth-first, six requests at a time, to build full paths. Delete: `Folder/Unpublish/{id}` returns `true`; `Folder/Delete/{id}` returns `{"Children":false,"Successful":true,"ParentId":n}`. Verified on a ZZ folder in Document Center. Documents: list with `POST /Admin/DocumentCenter/Folder/Document_AjaxBinding?renderMode=0&loadSource={0|4}` (`&root=1` for images), JSON `{folderId, getDocuments:1, imageRepo, renderMode, loadSource, requestingModuleID:75, searchString:"", pageNumber, rowsPerPage, sortColumn:"LastModifiedDate", sortOrder:1}` returning `{Documents, TotalCount}` (each has `ID`, `DisplayName`, `StringStatus`, `Actions`, `ReferenceCount`). Per document the page first checks references (`POST LinkedDocuments/GetLinks` or `ImageRepositoryReferenceLinks/GetLinks`, urlencoded `documentId`, `listIDs`; empty body = unreferenced; verified on a referenced document), then `POST Document/Unpublish/{id}?folderID={f}` and `Document/Delete/{id}?folderID={f}`. Folders: before unpublish/delete the page does `GET ImageRepositoryReferenceLinks/GetFolderLinks?id={id}` (images) or `GET LinkedFolders/GetLinks?id={id}` (documents); non-empty means referenced (both return empty for an unreferenced folder; the positive folder case was not reproduced). The tool never removes a referenced document, image or folder; it reports it. The document unpublish/delete calls and the upload of a test document could not be exercised on the training site (the upload widget is not scriptable), so those two calls are taken from the page's own code and are untested live.

Earlier findings, kept for reference:

- Folder actions are `POST /Admin/DocumentCenter/Folder/Delete/{id}`, `Unpublish/{id}`, `Publish/{id}`, `Archive/{id}`. The delete response is JSON; a truthy `Children` means the folder still holds items and was not deleted ("You may not delete a folder that still contains items").
- Public Images uses the same endpoints, but unpublish, delete and archive first call `ImageRepositoryReferenceLinks/GetFolderLinks` and show a "Published Folder References" confirmation; Document Center folders with linked folders use `LinkedFolders/GetLinks`.
- Documents: `POST /Admin/DocumentCenter/Document/Delete/{docId}?folderID={id}` (only unpublished, submitted or declined documents can be deleted).
- The folder tree is a React/Ant Design tree. Its data is in the page's `window.docCenterGridApp.props.treeData` (each node has `key` = folder ID, `title`, `parentId`, `children`), loaded from `POST /admin/DocumentCenter/Folder/_AjaxLoadingReact?type=0` (a plain GET returns 404, and the request needs the app's parameters). The page-world data is not visible from a content script without injecting a page script.
- Request parameters for the tree are now known (see above); the page-world `treeData` is not needed.

### 3.7 Staff Directory (create and destroy)

Admin page `/Admin/Directory.aspx` (module ID 4), form `frmCityDepartmentDetail`, POST `/admin/Directory.aspx`, selected by `strPage`. Department create: `CategoryForm` (blank form `frmCityDepartmentInfo`, field `txtDepartmentName`), then `CategoryInsertModify` with `ysnSave=1`, `ysnTryPublish=1`. Department actions: `CategoryUnpublish`, `CategoryPublish`, `CategoryDelete`. Staff: `ItemForm` / `ItemInsertModify` (form `frmCityEmployeeInfo`, `txtFirstName`, `txtLastName`), `ItemUnpublish`, `ItemDelete`. Children (staff and sub-departments) come from `/Common/Admin/CityDirectory/AJAX-Loader.ashx?nodeParent={id}&level={n}&moduleID=4&imagesPath=/common/images/StaffDirectory/&usageFlag=3&extraParam1=0&extraParam2=0&nodeName=DIV&hasItems=1&isPersonal=0` (the exact `imagesPath` is required for names to appear). Nodes are `div{id}` (department) and `divItem{id}` (staff), with `cnstatus` 40 published / 10 unpublished and the name in the `onmouseover` call. Deleting a department deletes everything below it. Verified by hand on a nested ZZ tree; the destroy handler's `clearItems` ran in-page against it (3 items cleared, none remaining).

## 4. Where hidden items could still bite

Calendar proved the pattern: a default view filter can hide items that block the category delete. Not yet audited for the same behavior: Agenda Center (archived, other agenda states), News Flash (expired/archived), Bids (closed/archived), Jobs (expired), FAQ. A "not deleted" on an apparently empty category is the symptom. Tracked in `roadmap.md`.
