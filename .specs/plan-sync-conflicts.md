# Implementation Plan: Durable tax worksheets and safe plan sync

Status: IMPLEMENTED in both repos, uncommitted and not deployed. Remaining: review, commit,
`/deploy-cdk`, `/deploy`, then the manual checks in section 6.

Added during implementation: the export and weekly backup now read every page of the table (they
stopped at 1 MB). The plan export and import change is in `ExportPlanDialog.tsx` and
`ParametersWorkspace.tsx`, because `InputControlSidebar.tsx` is not used.

## 1. Problem

Year-End Tax Worksheet values entered on a desktop did not appear on a laptop, and worksheets must
be kept year after year for review. Today every year's worksheet sits inside the plan, which is one
DynamoDB item (`PLAN#CURRENT`). Which defect below caused the missing values is not known.

| # | Defect | Where |
|---|---|---|
| 1 | The cloud copy always wins when both sides have data. The cloud record has `version: 1`, the local plan has none (treated as 0), and that test runs before the timestamps. Edits that never uploaded are erased on the next load. | `PlanSyncService.syncPlanNow` |
| 2 | Every save overwrites the whole cloud plan with no conflict check. | CDK `src/lambda/plan.ts` |
| 3 | An open tab never fetches newer data. | `App.tsx` |
| 4 | A failed save only logs a console warning. | `PlanSyncService.scheduleAutoSave` |
| 5 | Reset removes all worksheets. Loading a saved plan or importing a plan file replaces them. | `App.tsx`, `InputControlSidebar.tsx`, `PlanComparisonWorkspace.tsx` |
| 6 | `App.tsx` does not pass custom scenarios to auto-save, so each save sends an empty list. No current writer of that key was found. | `App.tsx` |
| 7 | A worksheet row is saved, even locally, only when focus leaves the row. Closing or reloading the tab while in a row probably loses what was typed there. | `TaxWorksheetWorkspace.tsx`, `TaxRowEditor` |

## 2. Core design

### 2.1 One record per tax year

- DynamoDB item `TAXWORKSHEET#<year>` holding the worksheet, `revision`, `updatedAt`, `updatedBy`.
- Worksheets leave the plan. Reset, saved plans, plan import and plan sync cannot touch them.
- There is no delete route.
- History: before the first change of each day, the server copies the previous version to
  `TAXWORKSHEET_HISTORY#<year>#<date>`. History items are never overwritten.
- In the browser they are stored under their own localStorage key, so they work offline.
- The table already has 35-day point-in-time recovery and is retained if the stack is deleted.

### 2.2 Revisions and unsaved changes (worksheets and plan)

A save states which revision it was based on (`baseRevision`). The server writes only if that still
matches, and increments it. The browser stores the last seen revision and a fingerprint (key-sorted
serialization) of what it last synced. "Unsaved changes" means the local fingerprint differs.

| Cloud vs last seen revision | Local unsaved changes | Result |
|---|---|---|
| Same | No | Nothing to do |
| Same | Yes | Upload |
| Newer | No | Download |
| Newer | Yes, identical to cloud | Record the revision |
| Newer | Yes, different | Conflict: ask which to keep |
| No cloud record | Local has data | Upload |
| Any | Local is empty | Download |

A browser with no stored revision is treated as "newer, unsaved", so differing data is never
overwritten without asking. Each year and the plan are decided independently.

### 2.3 Migration of existing worksheets

- Runs **before any plan download**, in both apps, so a download cannot erase local values first.
- Copies each year in the local plan into its own record, then any year found only in the cloud
  plan.
- If the cloud already has a different version of a year (another device migrated first), that year
  is a conflict and you choose.
- A one-time backup of the old data is kept in localStorage.
- The worksheets are removed from the plan only after every year is confirmed in the cloud.
- Saved plans keep their old embedded copy, which is ignored from then on.

### 2.4 Saving while still typing in a row

- A row is also saved after a short pause in typing (about 1.5 seconds, a named constant), as well
  as when focus leaves it.
- When the tab is hidden or closed, the row being edited is saved to the browser immediately, and an
  upload is attempted (`fetch` with `keepalive`). If the upload does not finish, the change is still
  marked unsaved and uploads on the next load.
- Results do not recalculate mid-entry. While a row has focus, calculations use its values from
  when focus entered, and update when focus leaves.

## 3. Behavior you will see

- **Conflict dialog:** who saved the cloud copy and when, and what differs. Choices: keep this
  browser's version, use the cloud version, or decide later. Nothing is uploaded for that record
  while it is open. The replaced version is backed up and can be downloaded as JSON.
- **Plan export file** still includes the worksheets. Importing it adds only years you do not have.
- **Refresh:** data is re-checked when a tab becomes visible, gains focus, or comes back online.
- **Status:** the sidebar shows Saved, Saving, Not saved (with the reason) or Conflict.
- **Expenser app:** takes the cloud plan on a plan conflict (its only plan edit, a new expense name,
  is also saved as a custom category). It never edits worksheets.

## 4. Changes

### CDK repo (`../retirement-planner-cdk`)

1. `src/lambda/taxWorksheets.ts` (new): `GET /api/tax-worksheets` and
   `PUT /api/tax-worksheets/{year}`. Conditional write on `baseRevision` (409 with the current
   record on mismatch), history copy, year validation.
2. `lib/api-stack.ts`: new function, two routes with the Cognito authorizer, table read/write.
3. `src/lambda/plan.ts`: GET returns `revision`. PUT/POST require `baseRevision` and write
   conditionally (for 0, `attribute_not_exists(revision)`). A save without it gets 409, so old
   clients cannot overwrite newer data.
4. `src/lambda/export.ts`: include worksheets and their history. The weekly backup scans the whole
   table and needs no change.
5. Tests for both Lambdas and the export.

### App repo (`retirement-planner`)

6. `src/shared/storage/syncState.ts` (new): fingerprint, decision table, differences (pure).
7. `src/shared/storage/taxWorksheets/` (new): local store, cloud sync, migration. Localhost stays
   local only, demo mode stays in memory.
8. `src/shared/storage/PlanSyncService.ts`: decision table, `baseRevision`, one operation at a time,
   no upload when nothing changed, conflict and error states, run migration first, read custom
   scenarios from localStorage, remove `..._plan_local_modified_at`.
9. `src/components/TaxWorksheetWorkspace.tsx` and `src/App.tsx`: read and write worksheets through
   the new store, add refresh listeners, render the dialog.
10. `src/types/index.ts`, `src/shared/utils/projectionInputs.ts`: keep `taxWorksheets` only as a
    legacy and file-import field.
11. `src/components/InputControlSidebar.tsx`: plan export and import of worksheets.
12. `src/components/SyncConflictDialog.tsx` (new), `DashboardLayout.tsx`, `SidebarNavigation.tsx`,
    `CloudAuthModal.tsx`: dialog and status.
13. `src/apps/expenser/ExpenserApp.tsx`: plan conflict takes the cloud copy.
14. `src/components/TaxWorksheetWorkspace.tsx`: pause save and hide/close save in `TaxRowEditor`,
    and hold calculations while a row has focus.

### Rebalancing (added after review)

15. `src/shared/storage/rebalancing/CloudRebalancingStorage.ts`: queue saves and deletes that have
    not reached the cloud, send them before refreshing, and keep still-queued changes when the cloud
    copy replaces local data. No backend change.

### Not included

- Freezing calculated results. Saved inputs are permanent, but results are recalculated from the
  current plan profile and tax rules. The PDF download is the fixed record.
- A screen for browsing or restoring history (it is available through the export).
- Field-level merging inside one worksheet or inside the plan.
- Expense and category sync.

## 5. Tests

- Decision table (every row), fingerprint key order, differences.
- Migration: local only, cloud only, matching, conflicting, offline, run twice, and ordering before
  a plan download.
- Worksheets survive reset, saved plan load and plan import.
- Upload, download, 409, both conflict choices, failed save then retry, edit during a save.
- Row editing: saved after a pause, saved on tab hide, results unchanged until focus leaves.
- Lambdas: first save, matching and stale revision, missing `baseRevision`, one history copy a day.

## 6. Verification

Run lint, tests and build as separate commands in both repos, where the script exists.

Cloud sync is off on localhost, so check end to end after deploy:

1. Every existing year appears on both devices.
2. Edit on device A, focus device B, confirm it appears.
3. Edit the same year on both before refreshing, confirm the dialog and both choices.
4. Go offline, edit, confirm "Not saved", reconnect, confirm it uploads.

Do not test Reset on your real data. The tests cover it.

## 7. Deploy order

1. `/deploy-cdk`
2. `/deploy` right after. In between, the old app's plan saves are rejected (kept locally).
3. Reload every open Planner tab and the Expenser app.

## 8. Before deploying: the desktop

If the desktop tab still holds your original worksheet values, copy them down now, and do not edit
or reload it until the new version is deployed. On the first load after that, migration should
show the difference and let you choose.
