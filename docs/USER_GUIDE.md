# WebCentral Relay Bulk Tools - User Guide

Chrome extension for CivicPlus Central admin sites. Two tools, opened from one toolbar icon:

- **Bulk Create**: creates categories in 10 modules (Agenda Center, Bids, Calendar, FAQ, Facilities, Form Center, Jobs, News Flash, Quick Links, Staff Directory departments) and Document Center / Public Images folders, from one XLSX.
- **Bulk Destroy**: unpublishes and deletes categories (Staff Directory: departments), optionally clearing everything inside them first, and removes Document Center / Public Images folders by path.

Both always start with a **Dry run** (reads only, changes nothing) before a **Live run**.

## 1. Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked** and pick the `relay-extension` folder (the one containing `manifest.json`).
3. If the Tampermonkey versions of these scripts are installed, disable them so nothing runs twice.
4. After any update: click the reload arrow on the extension card, then **refresh the admin tab**.

## 2. Open it

Go to any admin page (a URL containing `/Admin/`) and click the extension icon. A window opens with two choices. Pick a tool and it opens over the home window; **Close** on a tool returns to the home window, **Close** on the home window exits. Only one Relay window is open at a time.

A red **!** on the icon means the page has no Relay script. Open an `/Admin/` page, refresh it, and click again.

## 3. The workbook (one template for both tools)

Use `Relay-Bulk-Template.xlsx`. One sheet per module; **sheet order does not matter** and sheets you do not need can be left out.

| Sheet name | Columns | Used by |
|---|---|---|
| Agenda Center, Facilities, Form Center, FAQ, Quick Links, Staff Directory | `Name` | Create, Destroy |
| Bids, Calendar, Jobs, News Flash | `Name`, optional `Description` | Create, Destroy |
| Docs - All Folders, Imgs - All Folders | Full Path, Folder Name, Parent Folder, Grandparent Folder, Depth Level | Create, Destroy |
| Notes | anything | ignored |

Rules:

- Row 1 is the header and must contain a `Name` column. Sheet names also match common variants (for example "Agenda", "Bid Postings", "News").
- Names match existing categories by exact text, ignoring case and extra spaces.
- **Calendar names are limited to 50 characters.** Create flags longer names and shows a live character counter so you can shorten them.
- Folder sheets: the depth-1 row named "Home" is a placeholder for the root and is never created.
- A CSV can be used for a single module; you pick which module it applies to.

## 4. Bulk Create

1. Choose the XLSX. The tool reads each module's existing categories and shows, per category, whether it will be created or skipped.
2. Names that already exist, or are repeated within the file, are skipped.
3. **Dry run** to review, then **Live run** (a confirmation names the site).
4. Everything created is **published**.
5. Categories run first. If folder sheets are present, folders run afterwards and only from a Document Center admin page (the folder importer reloads the page repeatedly; leave the tab open).
6. A results CSV downloads automatically before the folder step starts.

## 5. Bulk Destroy

Two ways to choose what to destroy:

- **Pick from this site** (default): choose a module (it defaults to the module of the page you are on). Every category on that module screen is listed, published and unpublished, with a status tag. Tick the ones to destroy. There is a name filter, Select all shown and Select none. One module at a time.
- **Upload a file**: the same XLSX layout as Create. Only the names listed are touched.

Options:

- **Also delete everything inside each category** (on by default). On: each category's contents are unpublished then deleted, then the category is unpublished and deleted. Off: only the category is removed, and a category that still has items will not delete.
- **Only names starting with** (optional safeguard): anything not starting with the prefix is blocked. Use it on test sites (for example `ZZ`).

Running:

1. **Dry run** lists what would happen per category.
2. **Live run** shows the site and the number of categories, lists the names, and requires typing **DELETE**.
3. The log reports per category how many items were removed and what happened to the category.

### Result statuses (results CSV)

| Status | Meaning |
|---|---|
| destroyed | The category is gone (the detail says what was cleared). |
| not deleted | The category is still there, usually because it still holds items the tool could not remove. It is left in place. |
| skipped | Not found on the site, already gone, or listed twice. |
| blocked | Stopped by the name-prefix filter, or the name matched more than one category (upload mode). |
| failed | An error occurred; the detail has the message. |

## 6. Limits to know about

- **Facilities**: facilities inside a category are unpublished and deleted. A facility with reservations or sub-facilities is left in place; the log and CSV name the facility and say why, and the category reports "not deleted".
- **Form Center**: forms inside a category are cleared, but forms in a category's archive are not.
- **Quick Links**: links inside a category are cleared first (the site will not delete a category that still has links).
- **Staff Directory**: a department is the "category". Clearing removes its staff and sub-departments (deleting a department also deletes what is under it). Create makes top-level departments only.
- **Folders (Document Center, Public Images)**: Destroy matches the Full Path column (the "Home" root is ignored) and removes the deepest folders first. With "Also delete everything inside" on, the documents or images in each folder are unpublished and deleted first. Reference checks, the same ones the page runs: a document or image that is referenced on published pages is **not** removed (the log names it and the pages), and a folder that is referenced by published links is **blocked** and left in place. Anything left behind makes the folder "not deleted" with the reason in the detail. Archived documents are not handled.
- **Calendar** does not show published/unpublished status in the picker. Past events are included when clearing.
- Recurring Calendar series have not been tested and may be left behind (reported as "not deleted").
- Destroy is permanent. There is no undo. Use Dry run and the prefix safeguard on anything that is not a throwaway.

## 7. Troubleshooting

| Symptom | What to do |
|---|---|
| Red ! on the icon | Not an `/Admin/` page, or the tab predates the extension. Refresh the tab and click again. |
| A category says "not deleted" | Read the detail. It still has items (for example documents inside a folder, or a facility with reservations), or a hidden item type exists that the tool does not see yet. Report it with the module, the category and the log line. |
| Create skipped a name you expected | It already exists (case and spacing ignored) or is repeated in the file. |
| Folder import stopped partway | Reopen the same Document Center admin URL. The saved job resumes, or use Clear job. Rerunning the same file is safe: folders that exist are matched, not duplicated. |
| Log says PAUSED: Central is asking whether you are still logged in | Click **Refresh Session** on Central's prompt yourself. The run continues by itself (it waits up to 10 minutes). Relay cannot click it for you: Chrome blocks the popup that button opens. |
| Log says STOPPED: Signed out of Central | Sign in again and rerun the same file. Everything done before the stop is kept; finished rows are matched on the rerun. |
| Folder names with "/" | Supported. In the workbook, **Full Path** uses "/" between levels, and **Folder Name** holds the name as it should appear (e.g. `Parks/Trails`). |
