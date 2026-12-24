# Calculated totals must not cause sync conflicts

Status: IMPLEMENTED, including the conflict dialog change. Not yet deployed.

Totals are cleared only when the cloud confirms a year has no expenses. On localhost, or offline,
they are left as they are.

When two copies are compared, a field that either one lists as calculated is skipped in both. Without
this, a copy saved before the list existed seemed to differ in its healthcare figures.

## Problem

Each year's record in `inputs.actualTracking` holds totals calculated from the logged expenses:
total logged spending, living expenses, category totals and, when logged, healthcare costs and
IRMAA. They are stored in the plan but recalculated only while the Actuals screen is open, and
only for the selected year.

Expenses logged in the Expenser app therefore reach the cloud without the totals changing. Two
copies of the plan can then differ in nothing but how recently the totals were calculated, and the
planner asks which to keep.

## Goals

- A difference only in calculated totals never raises a conflict.
- The totals are current after a sync, without opening the Actuals screen. Projections use them.
- A figure typed by hand is never ignored or overwritten by this change.

## Design

1. **Record which figures were calculated.** The function that builds a year record from the
   expenses also stores the names of the fields it filled (`calculatedFields`). Records saved
   before this change count only total logged spending, living expenses and category totals as
   calculated, and only when total logged spending is present. Healthcare costs and IRMAA on an
   old record may have been typed, so they are still compared.
2. **Compare without them.** The plan's sync fingerprint and the list of differences leave out each
   year's calculated fields and the `calculatedFields` list. What is saved does not change.
3. **Recalculate after a sync.** Move the calculation out of `ActualsWorkspace` into a shared
   module. After a planner sync, recalculate every year that has a record, plus the current year.
4. **Clear totals when a year's expenses are all deleted.** Otherwise old totals would stay marked
   as calculated, and a figure typed over them would not sync.
5. **Accept the old fingerprint once.** A browser already in step with the cloud holds a
   fingerprint of the full plan. It is accepted as unchanged, so the upgrade itself cannot raise a
   conflict.

A change to calculated totals alone is not uploaded. Each browser calculates its own, and the
values travel with the next real save. Until then the cloud copy, and so a cloud export, can show
older totals.

## Files

| File | Change |
|---|---|
| `src/types/index.ts` | Add `calculatedFields` to the year record |
| `src/utils/actualsRecord.ts` (new) | Build a year record from expenses; strip calculated fields |
| `src/components/ActualsWorkspace.tsx` | Use the shared function; clear totals when no expenses remain |
| `src/shared/storage/sync/syncRecord.ts`, `syncState.ts` | Let a record supply what is compared; accept the old fingerprint |
| `src/shared/storage/PlanSyncService.ts` | Compare without calculated fields; recalculate after a sync |
| `src/shared/storage/sync/describeDifferences.ts` | Leave calculated fields out |

No backend change, so only the app is deployed.

## Tests

- Plans that differ only in calculated totals sync without a conflict.
- A hand-typed figure that differs still raises one.
- A hand-typed healthcare cost on an old record is still compared.
- A browser holding the old fingerprint does not get a conflict after the upgrade.
- Totals are recalculated after a sync, and cleared when a year has no expenses.
- A failure to load expenses leaves the stored totals as they are and does not fail the sync.

## Risk to watch

Step 3 must not treat a list that failed to load as "no expenses", or step 4 would clear good
totals. Clear them only after a successful load that returns none. The cloud storage adapter
currently answers from its local copy when the cloud cannot be reached, so implementation has to
tell those two cases apart.

## Optional, separate

Have the conflict dialog show the differing years and values under "Actuals tracking", so a real
conflict can be judged without downloading both versions.
