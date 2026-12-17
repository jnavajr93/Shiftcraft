# Shiftcraft Session Status

**Date:** 2026-10-14  
**Deployed:** https://shiftcraft-azretvit.vercel.app

---

## Fixed This Session (2026-10-14, continued)

### 2. On-call rotation restructure — Jocelyn + Yadi departed; Tiffany + Thao join
- **Migration v2** added to `AppContext.jsx` (one-time, localStorage-gated).
- New rotation order: `['Lizbeth', 'Jaron', 'Itzel', 'Alondra S.', 'Tiffany', 'Thao']`
  - "Alondra" renamed to "Alondra S." in rotation to distinguish from new hire Alondra R.
  - Tiffany before Thao per user request; both get ~2–3 month buffer before going on call.
- Departed staff (Jocelyn, Yadi) stripped from `techDateOverrides` (no longer applicable).
- Week-keyed overrides written to `oncall_overrides` table for transition period W46 2026 – W15 2027:
  - W46–W49 (Nov 9 – Dec 6): Jaron
  - W50–W53 (Dec 7 – Jan 3): Itzel
  - W01–W04 2027 (Jan 4 – Jan 31): Alondra S.
  - W05–W08 2027 (Feb 1 – Feb 28): Tiffany
  - W09–W12 2027 (Mar 1 – Mar 28): Thao
  - W13–W15 2027 (Mar 29 – Apr 18): Lizbeth
- All existing coverage switches (techDateOverrides) preserved — they take priority over week-keyed overrides.
- **File:** `src/context/AppContext.jsx`

### Note: Tiffany + Thao need "On Call" role
- Add "On Call" role to both Tiffany and Thao's staff cards in Setup so OnCallManager recognizes them.

---

## Fixed This Session (2026-10-14)

### 1. Unpublished schedule visible to staff via name search — SECURITY FIX
- **Root cause:** `PersonOverlay`'s `OverlayInner` computed `boardClinics` by calling `getBoardClinics(data.clinics)` locally, which uses raw live clinic data and completely bypasses the posted-state gate. The context's `boardClinics` is `null` when a week hasn't been posted (staff view), but the overlay never consulted it.
- **Fix:** `OverlayInner` now pulls `boardClinics` from the context (`useApp()`). Uniform gate — `boardClinics === null` means "not posted," shown to all roles. A `boardClinics ?? []` guard prevents crashes in the hours calculation.
- **File:** `src/components/PersonOverlay.jsx`

---

## Still Watching

### Dr. B (Skibell) Tuesday front desk — watch for recurrence
- Root cause (init stale-slot cleanup stripping `frontDesk` on Dr. A provider mismatch) was fixed in the previous session.

### 406 error on dismissed_patterns fetch
- Console shows `Failed to load resource: 406` for `shiftcraft_dismissed_patterns` key.
- Benign (app works without dismissed patterns), but may want to investigate Supabase `.single()` RLS policy or missing row.

---

## Key Files Changed (2026-10-14)
- `src/components/PersonOverlay.jsx` — `OverlayInner` now respects posted-state gate; "not yet posted" shown to staff for unposted weeks

---

## Previous Session Fixes (2026-09-26 / 2026-09-28)

### 1. Training slot #2 — everyone shows as ineligible
- **Root cause:** `SlotPopover.jsx` role-check mapped `opener2→opener` and `closing2→closing` but had no mapping for `training2→training`, so it looked for a role called `training2` (which nobody has).
- **Fix:** Added `slotType === 'training2' ? 'training'` alias alongside the existing opener2/closing2 mappings in the role key derivation.
- **File:** `src/components/SlotPopover.jsx`

### 2. Staff calendar view — Doctor Off bars not showing
- **Root cause:** `WeekRow` in `AbsenceCalendar.jsx` filtered absences with `isAdmin &&` as the first condition, so staff view always rendered zero bars regardless of what toggles were active.
- **Fix:** Removed the `isAdmin &&` guard. The rest of the filter (`activeCategories`, `Request` type exclusion) already correctly scopes what staff can see.
- **File:** `src/components/AbsenceCalendar.jsx`

---

## Still Watching

### Dr. B (Skibell) Tuesday front desk — watch for recurrence
- Root cause (init stale-slot cleanup stripping `frontDesk` on Dr. A provider mismatch) was fixed in the previous session.
- If it recurs, it would be a new unrelated cause.

### 406 error on dismissed_patterns fetch
- Console shows `Failed to load resource: 406` for `shiftcraft_dismissed_patterns` key.
- Benign (app works without dismissed patterns), but may want to investigate Supabase `.single()` RLS policy or missing row.

---

## Key Files Changed (2026-09-26 / 2026-09-28)
- `src/components/SlotPopover.jsx` — `training2` role alias added
- `src/components/AbsenceCalendar.jsx` — removed `isAdmin &&` guard from `weekAbsences` filter

---

## Previous Session Fixes (2026-09-16)

### 1. Calendar change log showing raw `__req__::900` encoding
- **Fix:** All three changelog write paths now pass `note` through `formatAccommodationLabel()` before displaying.

### 2. Research log entries too vague
- **Fix:** All three research log entries now include `person_name` and formatted `date`.

### 3. Doctor Off missing from Add Absence modal
- **Fix:** Added `'DoctorOff'` to `restrictedTypes` in the day-panel `onAddAbsence` handler.

### 4. Giselle H / Dr. B FD slot wipe — DEFINITIVE FIX
- **Root cause:** Init cleanup used global clinic provider (`Dr. A`) instead of per-week `__clinicConfig` override (`Dr. B`), causing `frontDesk` to be stripped as "inactive" on every load.
- **Fix:** Init cleanup now applies `__clinicConfig` overrides before calling `getActiveFDSlots`.

### 5. Database migration: `upsert_schedule_data` RPC + versioned saves
- Created `version` column on `schedule_data` table.
- Created `upsert_schedule_data` PostgreSQL function for optimistic concurrency.
- `doSaveWeek` conflict retry now uses `mergeForConflictRetry`.

---

## Previous Session Fixes (2026-09-05)

### Shadow clinic disappearing — DEFINITIVE FIX
- Init dedup fix, `clinicStructureChangedRef` for React batching, shadow detection inside updater.

### Blank OBS Thu/Fri clinics auto-reappearing
- `removeClinic` sets `clinicStructureChangedRef = true`, `allowClinicDeletion: true`.

### Validator false positive — Chandler Dr. A FD
- Use `getActiveFDSlots` as single source of truth.

### ClinicConfig save button
- Added `btn btn-primary` Save button with green flash confirmation.

### Setup.jsx blank slot keys
- Fixed `openingFD`/`closingFD` → `openingFrontDesk`/`closingFrontDesk`/`frontDesk`.
