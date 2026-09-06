# Shiftcraft Session Status

**Date:** 2026-09-05  
**Deployed:** https://shiftcraft-azretvit.vercel.app

---

## Fixed This Session

### 1. TopBar History button (icon-only revert)
- Previous session incorrectly changed it to a pill style — reverted to `btn btn-icon` with `History size={20}`.

### 2. Dr. A Chandler FD rendering fix (`ClinicCard.jsx` line ~801)
- `useSplitFD` now matches `getActiveFDSlots`: added `&& clinic.location !== 'Chandler'` so Chandler uses single `frontDesk` slot, not split opening/closing.

### 3. Calendar icon/naming improvements (`AbsenceCalendar.jsx`)
- Change Log button: now uses `History` icon (same as board's History button).
- "History" button renamed to "Records", icon changed to `ClipboardList` (clipboard icon) for clarity.

### 4. Shadow clinic disappearing — ROOT FIX (`AppContext.jsx`)
- **Root cause:** SCHEDULE_KEY Realtime handler was replacing `globalData.clinics` entirely with the broadcast's clinic list. Shadow clinics (e.g. Dr. A Chandler Wed) added locally but not yet in the broadcast would be silently dropped.
- **Fix:** Added `globalDataRef` (synced via `useEffect`) to read current clinic state inside the Realtime handler. When the broadcast doesn't include all local clinics, the handler now:
  1. Does NOT set `scheduleFromRemoteRef.current = true` → auto-save fires → shadow clinics get written back to DB.
  2. Inside `setGlobalData` updater: recomputes `localShadowClinics = g.clinics.filter(c => !broadcastIds.has(c.id))` and appends them to the applied clinic list.
- Also fixed `provider` field missing from newly-broadcast clinics added to `originalClinicDefsRef`.

---

## Still Investigating

### Dr. B (Skibell) Tuesday front desk auto-disappearing
- Diagnostic `console.warn` logging added in `slotMap.js` to detect when an FD person is stripped from an inactive slot.
- Most likely same root cause as shadow clinic bug — will be confirmed after above fix propagates.
- If it persists: check browser console for `[Shiftcraft applySlotMap] STRIPPING FD person` warnings when the disappearance happens.

---

## Key Files Changed
- `src/context/AppContext.jsx` — `globalDataRef`, SCHEDULE_KEY handler shadow-clinic preservation
- `src/components/ClinicCard.jsx` — `useSplitFD` Dr. A Chandler fix
- `src/components/AbsenceCalendar.jsx` — icon/naming updates
- `src/components/TopBar.jsx` — History button revert
- `src/context/slotMap.js` — diagnostic warn logging for FD stripping
