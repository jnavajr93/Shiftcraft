/**
 * Pure slot-map utilities — no React, no Supabase, no side effects.
 * Safe to import from test files without mocking.
 *
 * Slot maps are the per-week records stored in Supabase.  They hold:
 *   - { [clinicId]: { scribe, opener, ... } }  slot assignments
 *   - { [`task:${id}`]: personId | null }       task assignments
 *   - { __clinicConfig: { [clinicId]: { open, startTime, endTime, patientCount } } }
 *                                                per-week clinic config (never in global record)
 *   - { __tasks: [{ id, label, day, locationTag, start, end }] }
 *                                                per-week task definitions (never in global record)
 *
 * Per-week task architecture:
 *   Task INSTANCES (which tasks exist, their label/day/time) are per-week — stored in __tasks.
 *   Task ASSIGNMENTS (who is doing each task) are per-week — stored in task:${id} entries.
 *   Task TYPES (the dropdown menu: Inventory, Research, …) are global — stored in taskTypes.
 *   Adding a task in week B must not create, alter, or remove any task in weeks A or C.
 */

import { OBS_SLOT_TYPES, getSlotPersonId, getActiveFDSlots } from '../data/seed.js';

// ─── Blank slot shapes ────────────────────────────────────────────────────────

export function blankObsSlots() {
  return {
    preop:      { personId: null, start: null, end: null },
    sterile:    { personId: null, start: null, end: null },
    circulator: { personId: null, start: null, end: null },
    scrub:      { personId: null, start: null, end: null },
  };
}

export function blankStandardSlots() {
  return {
    openingFrontDesk: null, closingFrontDesk: null, frontDesk: null,
    scribe:   { personId: null, start: null, end: null },
    opener:   null, closing: null,
    opener2:   null,
    closing2:  null,
    middle:    { personId: null, start: null, end: null },
    training:  { personId: null, start: null, end: null },
    training2: { personId: null, start: null, end: null },
  };
}

// ─── extractSlotMap ───────────────────────────────────────────────────────────

/**
 * Serialise the current live clinic/task state into a slot map for Supabase.
 * Captures __clinicConfig so per-week clinic config (open, times, patientCount)
 * is stored alongside assignments in the week record — never in the global record.
 */
export function extractSlotMap(clinics, tasks) {
  const map = {};
  for (const c of clinics) map[c.id] = { ...c.slots };
  for (const t of (tasks ?? [])) map[`task:${t.id}`] = t.assignedPersonId;
  // Per-week clinic config snapshot: open/closed, start/end times, patient count.
  map.__clinicConfig = Object.fromEntries(
    clinics.map(c => [c.id, { open: c.open, startTime: c.startTime, endTime: c.endTime, patientCount: c.patientCount, provider: c.provider }])
  );
  // Per-week task definitions: store the task list (without assignments) so task
  // instances are isolated to this week. Never stored in the global SCHEDULE_KEY record.
  map.__tasks = (tasks ?? [])
    .filter(t => !t._isResearch)  // exclude ephemeral research overlays
    .map(({ assignedPersonId: _a, _isResearch: _r, _researchId: _ri, _note: _n, ...def }) => def);
  return map;
}

// ─── applySlotMap ─────────────────────────────────────────────────────────────

/**
 * Apply a slotMap onto clinics and tasks, returning new arrays.
 * If the map contains __clinicConfig, those per-week values (open, times, patientCount)
 * override the base clinic definitions for this week only.
 */
export function applySlotMap(clinics, tasks, map) {
  const clinicConfig = map.__clinicConfig ?? {};
  const newClinics = clinics.map(c => {
    // Apply per-week clinic config (open/closed, times, patient count) if present.
    const override = clinicConfig[c.id];
    const base = override ? { ...c, ...override } : c;

    if (base.location === 'OBS') {
      // If the slot map has no entry for this clinic, fall back to the clinic's current in-memory
      // slots instead of blanking — this prevents a Realtime broadcast from wiping a slot
      // assignment that was just written locally but hasn't made it into the map snapshot yet.
      const mapEntry = map[c.id];
      const fallback = mapEntry == null ? (c.slots ?? {}) : {};
      const merged = { ...blankObsSlots(), ...fallback, ...(mapEntry ?? {}) };
      const invalidKeys = Object.keys(merged).filter(k => !OBS_SLOT_TYPES.includes(k));
      if (invalidKeys.length > 0) {
        console.warn(`[Shiftcraft applySlotMap] OBS clinic ${c.id}: stripping invalid slot keys:`, invalidKeys);
        for (const k of invalidKeys) delete merged[k];
      }
      return { ...base, slots: merged };
    }
    // Same fallback for standard clinics: if map has no entry, preserve current in-memory slots
    // instead of resetting to blank. Prevents a concurrent SCHEDULE_KEY broadcast from wiping
    // slot assignments that are mid-save (written locally, not yet in the DB snapshot).
    const mapEntry = map[c.id];
    const fallback = mapEntry == null ? (c.slots ?? {}) : {};
    const merged = { ...blankStandardSlots(), ...fallback, ...(mapEntry ?? {}) };
    const activeFD = new Set(getActiveFDSlots(base));
    const ALL_FD = ['openingFrontDesk', 'closingFrontDesk', 'frontDesk'];
    // Rescue migration: if a person is in an inactive FD slot AND all active FD slots are
    // empty, move them to the primary active slot instead of discarding them.
    // This recovers from corrupted data written by previous bugs (e.g. intermediate keystroke
    // migrations). Primary active slot: closingFrontDesk for split clinics, frontDesk for single.
    const inactiveWithPerson = ALL_FD.filter(k => !activeFD.has(k) && getSlotPersonId(merged[k]));
    const activeHasPerson = [...activeFD].some(k => getSlotPersonId(merged[k]));
    if (inactiveWithPerson.length > 0 && !activeHasPerson) {
      const pid = getSlotPersonId(merged[inactiveWithPerson[0]]);
      const primaryActive = activeFD.has('closingFrontDesk') ? 'closingFrontDesk' : 'frontDesk';
      merged[primaryActive] = pid;
      console.warn(`[Shiftcraft applySlotMap] Rescued FD assignment from "${inactiveWithPerson[0]}" → "${primaryActive}" on ${base.provider} ${base.day}`);
    }
    for (const fdKey of ALL_FD) {
      if (!activeFD.has(fdKey) && merged[fdKey]) {
        const strippedPid = getSlotPersonId(merged[fdKey]);
        if (strippedPid) {
          console.warn(`[Shiftcraft applySlotMap] STRIPPING FD person from inactive slot "${fdKey}" on ${base.provider} ${base.day} @ ${base.location} (active FD: ${[...activeFD].join(',')})`);
        }
        merged[fdKey] = null;
      }
    }
    return { ...base, slots: merged };
  });
  // Task definitions: prefer per-week __tasks from the map (new format).
  // Fall back to the `tasks` parameter (original global list) for week records
  // that pre-date this format — a safe migration path that never loses data.
  const weekTaskDefs = map.__tasks ?? tasks ?? [];
  const newTasks = weekTaskDefs.map(def => ({
    ...def,
    assignedPersonId: map[`task:${def.id}`] ?? null,
  }));
  return { clinics: newClinics, additionalTasks: newTasks };
}

// ─── blankSlotMap ─────────────────────────────────────────────────────────────

/**
 * Blank slot map for a brand-new week.
 * Intentionally NO __clinicConfig: new weeks fall through to the global baseline
 * via the clinic-config reset in navigateWeek / jumpToWeek.
 * Intentionally __tasks: []: new weeks start with no tasks — task instances are
 * per-week and must be added explicitly for each week.
 */
export function blankSlotMap(clinics) {
  const map = {};
  for (const c of clinics) map[c.id] = c.location === 'OBS' ? blankObsSlots() : blankStandardSlots();
  map.__tasks = [];
  return map;
}

// ─── mergeForConflictRetry ────────────────────────────────────────────────────

/**
 * Merge a DB (winner) slot map with a local (loser) slot map for use in
 * the conflict-retry path of doSaveWeek.
 *
 * Strategy — preserve both managers' work:
 *   • __clinicConfig, __tasks : use LOCAL (the person editing owns config/task defs)
 *   • task:${id}              : use LOCAL when non-null; keep DB otherwise
 *   • clinic slots (objects)  : per-slot —
 *       - local has a person  → use local (manager's explicit assignment wins)
 *       - local has null/empty → keep DB (don't silently wipe another manager's assignment)
 *
 * This prevents the classic concurrent-edit data loss: Manager B retries with a
 * stale local map that has Dr. B FD empty (because they never received Manager A's
 * Giselle assignment), overwriting Manager A's work.  The retry now preserves
 * Giselle while still applying Manager B's own slot changes.
 */
export function mergeForConflictRetry(dbMap, localMap) {
  const merged = { ...dbMap };
  for (const [key, localVal] of Object.entries(localMap)) {
    if (key === '__clinicConfig' || key === '__tasks') {
      merged[key] = localVal;
      continue;
    }
    if (key.startsWith('task:')) {
      if (localVal !== null && localVal !== undefined) merged[key] = localVal;
      continue;
    }
    // Clinic slot object: merge slot by slot
    if (localVal && typeof localVal === 'object' && !Array.isArray(localVal)) {
      const dbSlots = (dbMap[key] && typeof dbMap[key] === 'object') ? dbMap[key] : {};
      const mergedSlots = { ...dbSlots };
      for (const [slotType, sv] of Object.entries(localVal)) {
        const localPid = getSlotPersonId(sv);
        if (localPid !== null && localPid !== undefined) {
          // Local has an explicit assignment — apply it over the DB value.
          mergedSlots[slotType] = sv;
        }
        // Local is null/empty — keep the DB value so we don't wipe another manager's
        // assignment that we simply never received via Realtime (stale local state).
      }
      merged[key] = mergedSlots;
    } else if (localVal !== null && localVal !== undefined) {
      merged[key] = localVal;
    }
  }
  return merged;
}

// ─── hasAnyAssignment ─────────────────────────────────────────────────────────

export function hasAnyAssignment(map) {
  for (const [key, val] of Object.entries(map)) {
    if (key === '__clinicConfig') continue;
    if (key === '__tasks') continue;
    if (key.startsWith('task:')) { if (val) return true; continue; }
    if (!val) continue;
    if (typeof val === 'string') return true;
    if (typeof val === 'object') {
      for (const sv of Object.values(val)) {
        if (getSlotPersonId(sv)) return true;
      }
    }
  }
  return false;
}

// ─── stripClinicConfig ────────────────────────────────────────────────────────

/** Remove per-week metadata keys (__clinicConfig, __tasks) before dirty
 *  comparisons so config/definition changes don't incorrectly mark the
 *  schedule dirty relative to a posted snapshot.  Task ASSIGNMENTS (the
 *  task:${id} entries) remain and still affect dirty state. */
export function stripClinicConfig(map) {
  if (!map || typeof map !== 'object') return map;
  if (!('__clinicConfig' in map) && !('__tasks' in map)) return map;
  const { __clinicConfig: _, __tasks: __, ...rest } = map;
  return rest;
}

// ─── sortedJSON ───────────────────────────────────────────────────────────────

/** Canonical JSON with stable key order — Postgres JSONB may return keys in a
 *  different order than we wrote them. */
export function sortedJSON(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return JSON.stringify(obj);
  const keys = Object.keys(obj).sort();
  const inner = keys.map(k => `${JSON.stringify(k)}:${sortedJSON(obj[k])}`).join(',');
  return `{${inner}}`;
}

// ─── toDefinitionData ─────────────────────────────────────────────────────────

/**
 * Strip per-week state and return only the global clinic/task definitions
 * suitable for writing to the SCHEDULE_KEY global record.
 *
 * Critical: per-week fields (open/closed, startTime, endTime, patientCount)
 * are restored from `originalClinicDefs` (the baseline captured at app init)
 * so that editing one week's config does NOT corrupt the global record and
 * bleed into other weeks.
 *
 * For newly added clinics (not in originalClinicDefs), initial values are
 * written as-is — they ARE the global baseline for that clinic.
 *
 * @param {object} globalData  - live app state (may have per-week overrides)
 * @param {Array|null} originalClinicDefs - [{ id, open, startTime, endTime, patientCount }]
 *   captured once at init before any per-week applySlotMap calls.
 * @param {Array|null} originalTaskDefs - task definitions captured at init.
 *   Used instead of the live additionalTasks so tasks added/removed in the
 *   current week are NOT written to the global record (they are per-week only).
 *   Pass null to use the live list (e.g. first-time seed when there is no baseline).
 */
export function toDefinitionData(globalData, originalClinicDefs, originalTaskDefs) {
  const { clinics, additionalTasks, ...rest } = globalData;
  const defsById = originalClinicDefs
    ? new Map(originalClinicDefs.map(d => [d.id, d]))
    : null;
  const definitionClinics = clinics.map(({ slots, ...def }) => {
    // For existing clinics: restore global-baseline per-week fields so the live
    // overrides (open, times, patientCount for this specific week) are not written
    // to the global record and do not affect any other week.
    // For new clinics (not in originalClinicDefs): pass through as-is — their
    // initial values are the baseline.
    const orig = defsById?.get(def.id);
    return {
      ...def,
      ...(orig
        ? { open: orig.open, startTime: orig.startTime, endTime: orig.endTime, patientCount: orig.patientCount, provider: orig.provider }
        : {}),
      slots: def.location === 'OBS' ? blankObsSlots() : blankStandardSlots(),
    };
  });
  // Task definitions in the global record: use the ORIGINAL baseline (captured at init),
  // not the live per-week list.  This prevents tasks added/removed in the current week
  // from bleeding into the global record and appearing in every other week.
  const taskSource = originalTaskDefs ?? (additionalTasks ?? []);
  const definitionTasks = taskSource.map(({ assignedPersonId: _a, _isResearch: _r, ...t }) => ({
    ...t, assignedPersonId: null,
  }));
  return { ...rest, clinics: definitionClinics, additionalTasks: definitionTasks };
}
