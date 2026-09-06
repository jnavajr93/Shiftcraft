# Shiftcraft Session Status

**Date:** 2026-09-05  
**Deployed:** https://shiftcraft-azretvit.vercel.app

---

## Fixed This Session

### 1. Shadow clinic disappearing — DEFINITIVE FIX (`AppContext.jsx`)
- **Root cause 1 (init):** Init duplicate cleanup removed all but the first clinic per `location:day`. Dr. A Chandler Wed and Dr. R Chandler Wed share `Chandler:Wed` → Dr. A was deleted on every page load.
- **Fix:** Changed cleanup to only remove exact `id` duplicates. Multiple clinics at same `location:day` are now allowed (shadow clinics).

- **Root cause 2 (React batching):** React 18 batches `setGlobalData` calls. When `addClinic`'s state update and a SCHEDULE_KEY echo arrived in the same batch, the echo set `scheduleFromRemoteRef = true`, suppressing the auto-save → clinic never written to Supabase.
- **Fix:** Added `clinicStructureChangedRef` that `addClinic`/`removeClinic` set to `true`. Auto-save checks this ref and overrides echo suppression when a clinic structure change is pending.

- **Root cause 3 (stale ref):** Originally used `globalDataRef.current` (synced via useEffect, one render behind) inside the SCHEDULE_KEY handler to detect shadow clinics. Moved shadow detection fully inside `setGlobalData` updater where React provides real current state.

### 2. Blank OBS Thu/Fri clinics auto-reappearing (`dataService.js`)
- **Root cause:** After the clinic preservation guard was added to `saveSchedule`, deleted clinics were being merged back in from Supabase on every save.
- **Fix:** `removeClinic` sets `clinicStructureChangedRef = true` and auto-save passes `{ allowClinicDeletion: true }` → deletion actually sticks.

### 3. Validator false positive — Chandler Dr. A FD (`validator.js`)
- `useSplitFD` logic was duplicated without the `&& location !== 'Chandler'` condition. Treated all Dr. A as split FD → Kiki in `frontDesk` slot wasn't found → false "no front desk assigned" error.
- **Fix:** Use `getActiveFDSlots` as single source of truth.

### 4. ClinicConfig save button (`ClinicConfig.jsx`)
- Added `btn btn-primary` Save button with green flash confirmation, matching the rest of the site's save buttons.
- Save flashes on every field change and on explicit Save click.

### 5. Setup.jsx blank slot keys (`Setup.jsx`)
- `handleAdd` was creating new clinics with wrong slot key names (`openingFD`, `closingFD`) → front desk fields blank on new clinics.
- **Fix:** Use correct keys (`openingFrontDesk`, `closingFrontDesk`, `frontDesk`).

---

## Still Watching

### Dr. B (Skibell) Tuesday front desk auto-disappearing
- Diagnostic `console.warn` logging in `slotMap.js` detects when FD person is stripped from inactive slot.
- Root cause may be fixed by the `clinicStructureChangedRef` changes above.
- If it persists: check browser console for `[Shiftcraft applySlotMap] STRIPPING FD person` warnings.

### Blank OBS Thu/Fri clinics
- User needs to delete them once with the latest deploy. `removeClinic` now correctly uses `allowClinicDeletion: true`.

---

## Key Files Changed
- `src/context/AppContext.jsx` — `clinicStructureChangedRef`, init dedup fix, SCHEDULE_KEY shadow detection inside updater, `addClinic`/`removeClinic` flags
- `src/services/dataService.js` — `saveSchedule` clinic preservation guard + `allowClinicDeletion` param
- `src/engine/validator.js` — `getActiveFDSlots` as FD validation source of truth
- `src/components/ClinicConfig.jsx` — Save button with flash
- `src/components/Setup.jsx` — correct slot key names in `handleAdd`
- `src/context/slotMap.js` — diagnostic warn for FD stripping
