# Shiftcraft Session Status — 2026-08-11

## Assignment Disappearance Bug — Fixed

**Bug**: After changing a clinic's provider (e.g. Dr. A → Dr. B) and then immediately assigning a staff member (Giselle H), the assignment would appear briefly then disappear from PersonOverlay ("shows off") and eventually auto-remove from the clinic card pill too.

**Root cause**: Race condition in `doSaveWeek` in `AppContext.jsx`. Both `updateClinic` (provider change) and `assignSlot` (Giselle's assignment) call `doSaveWeek` in rapid succession. Both read the same stale `weekVersionRef` value before either write completes. The provider-change save wins the race; the assignment save gets a version conflict. The conflict handler loaded the DB state (which only had the provider change, not Giselle's assignment) and overwrote local state — erasing the assignment.

**Fix** (`src/context/AppContext.jsx`, `doSaveWeek` conflict handler):
- On first conflict: load the latest DB version, then **retry once** with our local map at the new version
- If retry succeeds → same-session race silently resolved; local state preserved (assignment survives)
- If retry also conflicts → genuine multi-manager conflict; sync to DB state and show conflict toast as before
- Zero regression: multi-manager conflict path unchanged

## Other fixes completed this session (same Vercel deployment window)
- PWA home screen icon (apple-touch-icon, site.webmanifest, icon-192/512.png)
- Download PDF button in gear menu (renamed from Print PDF, fixed missing `minutesToTime` import)
- Request accommodation time-awareness in `findAbsenceViolations` (post-gate now uses slot times vs. accommodation window)
- OBS drag handler consistency fix in App.jsx

## Live URL
https://shiftcraft-azretvit.vercel.app
