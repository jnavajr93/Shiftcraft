import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { getSeedData, migratePerson, generateId, getSlotPersonId, OBS_SLOT_TYPES, getBoardClinics, getAssignmentsForPerson, getRenderedSlotEntries, getActiveFDSlots, minutesToTime, SLOT_DISPLAY_LABELS, slotEffectiveRange } from '../data/seed.js';
import {
  blankObsSlots, blankStandardSlots,
  extractSlotMap, applySlotMap, blankSlotMap,
  hasAnyAssignment, stripClinicConfig, sortedJSON, toDefinitionData,
  mergeForConflictRetry,
} from './slotMap.js';
import { supabase } from '../supabase.js';
import {
  saveSchedule as saveScheduleDB,
  loadSchedule as loadScheduleDB,
  saveWeekSlotMap as saveWeekSlotMapDB,
  loadWeekSlotMap as loadWeekSlotMapDB,
  deleteWeekSlotMap as deleteWeekSlotMapDB,
  saveChangelog as saveChangelogDB,
  loadChangelog as loadChangelogDB,
  loadPlacementHistory as loadPlacementHistoryDB,
  savePlacementHistory as savePlacementHistoryDB,
  loadDismissedPatterns as loadDismissedPatternsDB,
  saveDismissedPatterns as saveDismissedPatternsDB,
  fetchLatestPostedSnapshot as fetchLatestPostedSnapshotDB,
  savePostedSnapshot as savePostedSnapshotDB,
  fetchAllAbsences as fetchAllAbsencesDB,
  saveAbsence as saveAbsenceDB,
  updateAbsence as updateAbsenceDB,
  deleteAbsence as deleteAbsenceDB,
  subscribeAbsences,
  fetchAllCalendarOverrides as fetchAllCalendarOverridesDB,
  saveCalendarOverride as saveCalendarOverrideDB,
  deleteCalendarOverride as deleteCalendarOverrideDB,
  subscribeCalendarOverrides,
  loadOncallSettings as loadOncallSettingsDB,
  saveOncallSettings as saveOncallSettingsDB,
  fetchOncallOverrides as fetchOncallOverridesDB,
  saveOncallOverride as saveOncallOverrideDB,
  deleteOncallOverride as deleteOncallOverrideDB,
  fetchAllResearchAssignments as fetchAllResearchAssignmentsDB,
  saveResearchAssignment as saveResearchAssignmentDB,
  updateResearchAssignment as updateResearchAssignmentDB,
  deleteResearchAssignment as deleteResearchAssignmentDB,
  subscribeResearchAssignments,
  loadTriageWeek as loadTriageWeekDB,
  saveTriageWeek as saveTriageWeekDB,
  weekKey,
  SCHEDULE_KEY,
  CHANGELOG_KEY,
} from '../services/dataService.js';
import { computeHistoryScores } from '../data/patterns.js';
import { getFederalHolidays } from '../utils/federalHolidays.js';
import { buildClosureMap, computeClinicHolidaySets } from '../utils/holidayClosures.js';
import { getOnCallPerson } from '../utils/oncall.js';
import { getBlockingAbsence } from '../utils/absenceUtils.js';

// localStorage keys kept only for migration and per-device flags
const STORAGE_KEY = 'shiftcraft.v5';

export const BUILTIN_TASK_TYPES = ['Triage', 'See Matt/Jo', 'Imaging Upload', 'Research', 'Training', 'Med Transport'];

/**
 * Merge two people arrays by staffType.
 * For any staffType group that `local` has but `remote` has dropped entirely (0 members),
 * the local group is preserved. This prevents a stale broadcast or stale save from
 * silently wiping a staffType category (e.g. triage) that was added after the sender loaded.
 */
function mergePeopleByType(local, remote) {
  if (!Array.isArray(remote) || remote.length === 0) return Array.isArray(local) ? local : [];
  if (!Array.isArray(local) || local.length === 0) return remote;

  const remoteByType = new Map();
  for (const p of remote) {
    const t = p.staffType ?? 'tech';
    if (!remoteByType.has(t)) remoteByType.set(t, []);
    remoteByType.get(t).push(p);
  }

  const localByType = new Map();
  for (const p of local) {
    const t = p.staffType ?? 'tech';
    if (!localByType.has(t)) localByType.set(t, []);
    localByType.get(t).push(p);
  }

  // Start with the full remote list, then re-add any local staffType group that remote dropped.
  const merged = [...remote];
  for (const [type, localGroup] of localByType) {
    const remoteGroup = remoteByType.get(type);
    if (!remoteGroup || remoteGroup.length === 0) {
      console.warn(`[Shiftcraft] mergePeopleByType: incoming data has no '${type}' staff (${localGroup.length} locally) — preserving local group.`);
      merged.push(...localGroup);
    }
  }
  return merged;
}

const AppContext = createContext(null);

// ─── ISO week helpers ─────────────────────────
export function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Default landing week per clinic rollover rule (America/Phoenix, always UTC-7):
 *  Mon 00:00 – Fri 16:59  → current ISO week
 *  Fri 17:00 – Sun 23:59  → the following ISO week
 */
export function defaultLandingWeek() {
  // Shift UTC to Phoenix local time using UTC methods so device timezone is irrelevant.
  const PHOENIX_OFFSET_MS = -7 * 60 * 60 * 1000; // UTC-7, no DST
  const px = new Date(Date.now() + PHOENIX_OFFSET_MS);
  const dow  = px.getUTCDay();    // 0=Sun … 6=Sat  (Phoenix local)
  const hour = px.getUTCHours();  // 0–23             (Phoenix local)

  // Roll forward to next Monday when: Fri ≥ 17:00, Saturday, or Sunday
  const rollover = (dow === 5 && hour >= 17) || dow === 6 || dow === 0;
  const daysToMon = rollover ? (dow === 0 ? 1 : 8 - dow) : 0;

  // Compute ISO week entirely from UTC values — do NOT call isoWeek() here.
  // isoWeek() reads the Date using local-timezone methods (.getFullYear etc.), which
  // gives the wrong calendar date on any device not at UTC+0 (e.g. UTC-7 Phoenix:
  // Date.UTC(2026,6,20) local-reads as Jul 19, landing on the prior week).
  const target = new Date(px.getTime() + daysToMon * 86400000);
  const y = target.getUTCFullYear(), m = target.getUTCMonth(), d = target.getUTCDate();
  const thursday = new Date(Date.UTC(y, m, d));
  const utcDow = thursday.getUTCDay() || 7;          // 1=Mon … 7=Sun
  thursday.setUTCDate(d + 4 - utcDow);               // shift to Thursday of ISO week
  const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((thursday - yearStart) / 86400000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

export function mondayOfWeek(weekStr) {
  const [year, wStr] = weekStr.split('-W');
  const y = parseInt(year), w = parseInt(wStr);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (w - 1) * 7);
  return monday;
}

// extractSlotMap, applySlotMap, blankSlotMap, blankObsSlots, blankStandardSlots,
// hasAnyAssignment, stripClinicConfig, sortedJSON, toDefinitionData are imported
// from ./slotMap.js (pure utilities, tested independently).

// ─── localStorage fallback (migration only) ──────────────────────────────────
function readLocalWeekSlotMap(weekStr) {
  try {
    const raw = localStorage.getItem(`shiftcraft.week.${weekStr}`);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return null;
}

// IDs that were pre-seeded and should be stripped on migration
const SEEDED_TASK_IDS = new Set([
  'triage-mon','see-matt-jo-mon','img-upload-mon-ph','img-upload-mon-es',
  'triage-tue','see-matt-jo-tue',
  'triage-wed','see-matt-jo-wed',
  'triage-thu','see-matt-jo-thu',
  'triage-fri','see-matt-jo-fri',
]);

function migrateVariableSlot(val) {
  if (val === null || val === undefined) return { personId: null, start: null, end: null };
  if (typeof val === 'object') return val;
  return { personId: val, start: null, end: null };
}

// ─── People-backup restore helper ────────────
// Restores any staffType group that is present in the backup but entirely
// absent from the DB people array. Mirrors preserveStaffGroups in dataService.js
// but works client-side against the localStorage backup.
function preservePeopleFromBackup(backupPeople, dbPeople) {
  const dbByType = new Map();
  for (const p of dbPeople) {
    const t = p.staffType ?? 'tech';
    if (!dbByType.has(t)) dbByType.set(t, []);
    dbByType.get(t).push(p);
  }
  const backupByType = new Map();
  for (const p of backupPeople) {
    const t = p.staffType ?? 'tech';
    if (!backupByType.has(t)) backupByType.set(t, []);
    backupByType.get(t).push(p);
  }
  let merged = [...dbPeople];
  for (const [type, backupGroup] of backupByType) {
    const dbGroup = dbByType.get(type);
    if (backupGroup.length > 0 && (!dbGroup || dbGroup.length === 0)) {
      merged = [...merged, ...backupGroup];
    }
  }
  return merged;
}

// ─── Migration ────────────────────────────────
function migrateData(raw) {
  return {
    ...raw,
    people: (raw.people ?? []).map(migratePerson),
    clinics: (raw.clinics ?? []).map(c => {
      const { lastPatientTime: _lpt, ...rest } = c;
      // OBS clinics have their own slot shape — don't apply standard slot migration
      if (c.location === 'OBS') return rest;
      return {
        ...rest,
        slots: {
          ...(rest.slots ?? {}),
          scribe: migrateVariableSlot((rest.slots ?? {}).scribe),
          middle: migrateVariableSlot((rest.slots ?? {}).middle),
          training:  migrateVariableSlot((rest.slots ?? {}).training),
          training2: migrateVariableSlot((rest.slots ?? {}).training2),
        },
      };
    }),
    additionalTasks: (raw.additionalTasks ?? []).filter(t => !SEEDED_TASK_IDS.has(t.id)),
    taskTypes: BUILTIN_TASK_TYPES.slice(),
  };
}

// ─── Idempotent migrations ────────────────────
// Migration flags stay in localStorage (tiny booleans, device-level).
// Data corrections are returned and saved to Supabase by the caller.
function runMigrations(data) {
  let d = data;
  let dirty = false;

  if (!localStorage.getItem('shiftcraft.migration.avail')) {
    d = {
      ...d,
      people: d.people.map(p => {
        let windows = {};
        if (p.name === 'Yadi') {
          windows = {
            Mon: { startNotBefore: null, endNoLater: 990 },
            Wed: { startNotBefore: null, endNoLater: 990 },
            Thu: { startNotBefore: null, endNoLater: 870 },
            Fri: { startNotBefore: null, endNoLater: 990 },
          };
        }
        return { ...p, availabilityWindows: windows };
      }),
    };
    try { localStorage.setItem('shiftcraft.migration.avail', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.obs')) {
    let { locations, clinics } = d;
    if (!locations.includes('OBS')) {
      locations = [...locations, 'OBS'];
    }
    if (!clinics.some(c => c.location === 'OBS' && c.day === 'Thu')) {
      clinics = [...clinics, {
        id: 'thu-obs', day: 'Thu', week: 'A', location: 'OBS', provider: '',
        open: true, startTime: 480, endTime: 1020, patientCount: null,
        slots: blankObsSlots(),
      }];
    }
    if (!clinics.some(c => c.location === 'OBS' && c.day === 'Fri')) {
      clinics = [...clinics, {
        id: 'fri-obs', day: 'Fri', week: 'A', location: 'OBS', provider: '',
        open: true, startTime: 480, endTime: 1020, patientCount: null,
        slots: blankObsSlots(),
      }];
    }
    d = { ...d, locations, clinics };
    try { localStorage.setItem('shiftcraft.migration.obs', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  // ── Migration: obsslots ──────────────────────
  // Convert OBS clinics that previously used standard slot types to OBS slot types.
  if (!localStorage.getItem('shiftcraft.migration.obsslots')) {
    d = {
      ...d,
      clinics: d.clinics.map(c => {
        if (c.location !== 'OBS') return c;
        return { ...c, slots: blankObsSlots() };
      }),
    };
    try { localStorage.setItem('shiftcraft.migration.obsslots', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.cleartasks')) {
    // BUG FIX: original code did `additionalTasks: []` — a blanket wipe that destroyed
    // all manually-added tasks on every new device, because the next auto-save then
    // pushed the empty list to Supabase for everyone.
    // The intent was only to remove the pre-seeded stub tasks (triage-mon, etc.) that
    // were baked into the old seed data and are now removed. Filter those IDs only.
    d = { ...d, additionalTasks: (d.additionalTasks ?? []).filter(t => !SEEDED_TASK_IDS.has(t.id)) };
    try { localStorage.setItem('shiftcraft.migration.cleartasks', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.skills')) {
    try { localStorage.setItem('shiftcraft.migration.skills', '1'); } catch { /* ignore */ }
  }

  if (!localStorage.getItem('shiftcraft.migration.skillsmerge')) {
    const MERGE_TRIGGERS = new Set(['Autoclave', 'Closing', 'Autoclave and Closing', 'Autoclave, Closing', 'Autoclave & Closing']);
    d = {
      ...d,
      people: d.people.map(p => {
        const raw = p.skills ?? [];
        const hasMergeable = raw.some(s => MERGE_TRIGGERS.has(s));
        if (!hasMergeable) return p;
        const skills = raw
          .filter(s => !MERGE_TRIGGERS.has(s))
          .concat(['Autoclave & Closing']);
        return { ...p, skills };
      }),
    };
    try { localStorage.setItem('shiftcraft.migration.skillsmerge', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.slottimes')) {
    // Migrate any remaining localStorage week stores
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith('shiftcraft.week.')) continue;
      try {
        const weekMap = JSON.parse(localStorage.getItem(key) ?? '{}');
        let changed = false;
        for (const clinicId of Object.keys(weekMap)) {
          const slots = weekMap[clinicId];
          if (slots && typeof slots === 'object') {
            if ('middle' in slots && (slots.middle === null || typeof slots.middle === 'string')) {
              slots.middle = migrateVariableSlot(slots.middle);
              changed = true;
            }
            if ('training' in slots && (slots.training === null || typeof slots.training === 'string')) {
              slots.training = migrateVariableSlot(slots.training);
              changed = true;
            }
            if ('training2' in slots && (slots.training2 === null || typeof slots.training2 === 'string')) {
              slots.training2 = migrateVariableSlot(slots.training2);
              changed = true;
            }
          }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(weekMap));
      } catch { /* ignore */ }
    }
    try { localStorage.setItem('shiftcraft.migration.slottimes', '1'); } catch { /* ignore */ }
    d = {
      ...d,
      clinics: d.clinics.map(c => ({
        ...c,
        slots: {
          ...c.slots,
          middle:    migrateVariableSlot(c.slots?.middle),
          training:  migrateVariableSlot(c.slots?.training),
          training2: migrateVariableSlot(c.slots?.training2),
        },
      })),
    };
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.scribetimes')) {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith('shiftcraft.week.')) continue;
      try {
        const weekMap = JSON.parse(localStorage.getItem(key) ?? '{}');
        let changed = false;
        for (const clinicId of Object.keys(weekMap)) {
          const slots = weekMap[clinicId];
          if (slots && typeof slots === 'object') {
            if ('scribe' in slots && (slots.scribe === null || typeof slots.scribe === 'string')) {
              slots.scribe = migrateVariableSlot(slots.scribe);
              changed = true;
            }
          }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(weekMap));
      } catch { /* ignore */ }
    }
    d = {
      ...d,
      clinics: d.clinics.map(c => ({
        ...c,
        slots: {
          ...c.slots,
          scribe: migrateVariableSlot(c.slots?.scribe),
        },
      })),
    };
    try { localStorage.setItem('shiftcraft.migration.scribetimes', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.tasktimes')) {
    d = {
      ...d,
      additionalTasks: (d.additionalTasks ?? []).map(t => ({
        start: null, end: null, ...t,
      })),
    };
    try { localStorage.setItem('shiftcraft.migration.tasktimes', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.removelastpatient')) {
    d = {
      ...d,
      clinics: d.clinics.map(c => {
        const { lastPatientTime: _lpt, ...rest } = c;
        return rest;
      }),
    };
    try { localStorage.setItem('shiftcraft.migration.removelastpatient', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  if (!localStorage.getItem('shiftcraft.migration.openeropen')) {
    d = {
      ...d,
      clinics: d.clinics.map(c => {
        const opener = c.slots?.opener;
        if (opener && typeof opener === 'object' && opener.start === c.startTime) {
          return { ...c, slots: { ...c.slots, opener: { ...opener, start: null } } };
        }
        return c;
      }),
    };
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith('shiftcraft.week.')) continue;
      try {
        const weekMap = JSON.parse(localStorage.getItem(key));
        let changed = false;
        for (const clinicId of Object.keys(weekMap)) {
          if (clinicId.startsWith('task:')) continue;
          const slots = weekMap[clinicId];
          const opener = slots?.opener;
          const clinic = d.clinics.find(c => c.id === clinicId);
          if (opener && typeof opener === 'object' && clinic && opener.start === clinic.startTime) {
            weekMap[clinicId] = { ...slots, opener: { ...opener, start: null } };
            changed = true;
          }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(weekMap));
      } catch { /* ignore */ }
    }
    try { localStorage.setItem('shiftcraft.migration.openeropen', '1'); } catch { /* ignore */ }
    dirty = true;
  }

  // ── Migration: providerconfig ─────────────────
  // Upgrade providers from plain string array to object array with slot rules.
  if (!localStorage.getItem('shiftcraft.migration.providerconfig')) {
    if (Array.isArray(d.providers) && d.providers.length > 0 && typeof d.providers[0] === 'string') {
      const PROVIDER_RULES = {
        'Dr. B': { requiredSlots: ['scribe', 'opener'],            conditionalSlots: [{ slot: 'closing', if: 'patientCount > 17' }] },
      };
      const DEFAULT_RULES  = { requiredSlots: ['scribe', 'opener', 'closing'], conditionalSlots: [{ slot: 'middle', if: 'patientCount > 70' }] };
      d = {
        ...d,
        providers: d.providers.map(name => ({
          name,
          ...(PROVIDER_RULES[name] ?? DEFAULT_RULES),
        })),
      };
      dirty = true;
    }
    try { localStorage.setItem('shiftcraft.migration.providerconfig', '1'); } catch { /* ignore */ }
  }

  // ── Migration: lockedto_v2 ────────────────────
  // Upgrade known seed people from plain string lockedTo entries to {provider,slot} objects.
  // String entries for user-added people are left as-is (adapter handles both formats).
  if (!localStorage.getItem('shiftcraft.migration.lockedto_v2')) {
    const LOCKED_UPGRADES = {
      'yadi': [{ provider: 'Dr. B', slot: 'scribe' }],
    };
    let changed = false;
    d = {
      ...d,
      people: d.people.map(p => {
        if (!LOCKED_UPGRADES[p.id]) return p;
        changed = true;
        return { ...p, lockedTo: LOCKED_UPGRADES[p.id] };
      }),
    };
    if (changed) dirty = true;
    try { localStorage.setItem('shiftcraft.migration.lockedto_v2', '1'); } catch { /* ignore */ }
  }

  // ── Migration: yadi_roles_v1 ──────────────────
  // Yadi's roles stripped to ['Opener'] — Scribe removed so she's not consumed
  // as a free-candidacy scribe at non-Dr-B clinics. MUST_PAIR handles her Dr. B scribe slot.
  if (!localStorage.getItem('shiftcraft.migration.yadi_roles_v1')) {
    d = {
      ...d,
      people: d.people.map(p =>
        p.id === 'yadi' ? { ...p, roles: ['Opener'] } : p
      ),
    };
    dirty = true;
    try { localStorage.setItem('shiftcraft.migration.yadi_roles_v1', '1'); } catch { /* ignore */ }
  }

  // ── Migration: yadi_oncall_v1 ──────────────────
  // Restore 'On Call' role to Yadi. The yadi_roles_v1 migration above stripped all
  // roles except 'Opener', which caused Yadi to be auto-removed from the on-call
  // rotation (OnCallManager only shows people with the 'On Call' role).
  if (!localStorage.getItem('shiftcraft.migration.yadi_oncall_v1')) {
    d = {
      ...d,
      people: d.people.map(p =>
        p.id === 'yadi'
          ? { ...p, roles: [...new Set([...(p.roles ?? []), 'On Call'])] }
          : p
      ),
    };
    dirty = true;
    try { localStorage.setItem('shiftcraft.migration.yadi_oncall_v1', '1'); } catch { /* ignore */ }
  }

  // ── Migration: drb_config_v1 ──────────────────
  // Force Dr. B provider config to correct slot rules in Supabase.
  // An earlier migration run may have applied DEFAULT_RULES (with closing in requiredSlots
  // and middle conditional) to Dr. B before the per-provider overrides were added.
  if (!localStorage.getItem('shiftcraft.migration.drb_config_v1')) {
    d = {
      ...d,
      providers: (d.providers ?? []).map(p =>
        p.name === 'Dr. B'
          ? { ...p, requiredSlots: ['scribe', 'opener'], conditionalSlots: [{ slot: 'closing', if: 'patientCount > 17' }] }
          : p
      ),
    };
    dirty = true;
    try { localStorage.setItem('shiftcraft.migration.drb_config_v1', '1'); } catch { /* ignore */ }
  }

  // ── Migration: frontdesksingle ────────────────
  // Replace old openingFD/closingFD keys with openingFrontDesk/closingFrontDesk,
  // and add frontDesk slot to all non-OBS clinics.
  if (!localStorage.getItem('shiftcraft.migration.frontdesksingle')) {
    d = {
      ...d,
      clinics: d.clinics.map(c => {
        if (c.location === 'OBS') return c;
        const { openingFD: oFD, closingFD: cFD, ...rest } = c.slots ?? {};
        const slots = {
          openingFrontDesk: rest.openingFrontDesk ?? oFD ?? null,
          closingFrontDesk: rest.closingFrontDesk ?? cFD ?? null,
          frontDesk:        rest.frontDesk ?? null,
          ...rest,
        };
        // Remove legacy keys if they snuck into rest
        delete slots.openingFD;
        delete slots.closingFD;
        return { ...c, slots };
      }),
    };
    dirty = true;
    try { localStorage.setItem('shiftcraft.migration.frontdesksingle', '1'); } catch { /* ignore */ }
  }

  // ── Migration: tasktypes_research ────────────────
  // Add 'Research' to the built-in task type list.
  if (!localStorage.getItem('shiftcraft.migration.tasktypes_research')) {
    if (Array.isArray(d.taskTypes) && !d.taskTypes.includes('Research')) {
      d = { ...d, taskTypes: [...d.taskTypes, 'Research'] };
      dirty = true;
    }
    try { localStorage.setItem('shiftcraft.migration.tasktypes_research', '1'); } catch { /* ignore */ }
  }

  // ── Migration: tasktypes_medtransport ────────────
  // Add 'Med Transport' to the built-in task type list and persist to Supabase.
  if (!localStorage.getItem('shiftcraft.migration.tasktypes_medtransport')) {
    if (Array.isArray(d.taskTypes) && !d.taskTypes.includes('Med Transport')) {
      d = { ...d, taskTypes: [...d.taskTypes, 'Med Transport'] };
      dirty = true;
    }
    try { localStorage.setItem('shiftcraft.migration.tasktypes_medtransport', '1'); } catch { /* ignore */ }
  }

  // Return { data, dirty } so init() can save to Supabase immediately when migrations ran.
  // Waiting for the next user action is unsafe: that save would push the migrated state
  // (possibly with cleared or reshaped fields) as a side-effect of an unrelated edit.
  return { data: d, dirty };
}

// stripClinicConfig, sortedJSON, hasAnyAssignment, toDefinitionData are imported
// from ./slotMap.js — see that file for documentation.

// ─── Default Doctor On Call schedule (Jul–Dec 2026) ──────────────────────────
// Pre-seeded on first load if doctorOncall is absent from saved oncall settings.
const DEFAULT_DOCTOR_ONCALL = [
  { id: 'doc-2026-01', start: '2026-07-27', end: '2026-08-02', person: 'Dr. S', note: null },
  { id: 'doc-2026-02', start: '2026-08-03', end: '2026-08-07', person: 'Dr. R', note: null },
  { id: 'doc-2026-03', start: '2026-08-08', end: '2026-08-09', person: 'Dr. S', note: 'Swap w/ Dr. RR' },
  { id: 'doc-2026-04', start: '2026-08-10', end: '2026-08-14', person: 'Dr. S', note: 'Covering Dr. A' },
  { id: 'doc-2026-05', start: '2026-08-15', end: '2026-08-16', person: 'Dr. A', note: 'Swap w/ Dr. S' },
  { id: 'doc-2026-06', start: '2026-08-17', end: '2026-08-23', person: 'Dr. R', note: null },
  { id: 'doc-2026-07', start: '2026-08-24', end: '2026-08-30', person: 'Dr. S', note: null },
  { id: 'doc-2026-08', start: '2026-08-31', end: '2026-09-04', person: 'Dr. A', note: null },
  { id: 'doc-2026-09', start: '2026-09-05', end: '2026-09-07', person: 'Dr. R', note: 'Holiday weekend' },
  { id: 'doc-2026-10', start: '2026-09-08', end: '2026-09-13', person: 'Dr. S', note: null },
  { id: 'doc-2026-11', start: '2026-09-14', end: '2026-09-20', person: 'Dr. A', note: null },
  { id: 'doc-2026-12', start: '2026-09-21', end: '2026-09-27', person: 'Dr. R', note: null },
  { id: 'doc-2026-13', start: '2026-09-28', end: '2026-10-04', person: 'Dr. S', note: null },
  { id: 'doc-2026-14', start: '2026-10-05', end: '2026-10-12', person: 'Dr. R', note: null },
  { id: 'doc-2026-15', start: '2026-10-13', end: '2026-10-18', person: 'Dr. A', note: null },
  { id: 'doc-2026-16', start: '2026-10-19', end: '2026-10-25', person: 'Dr. S', note: null },
  { id: 'doc-2026-17', start: '2026-10-26', end: '2026-11-01', person: 'Dr. S', note: null },
  { id: 'doc-2026-18', start: '2026-11-02', end: '2026-11-08', person: 'Dr. R', note: null },
  { id: 'doc-2026-19', start: '2026-11-09', end: '2026-11-15', person: 'Dr. S', note: null },
  { id: 'doc-2026-20', start: '2026-11-16', end: '2026-11-22', person: 'Dr. A', note: null },
  { id: 'doc-2026-21', start: '2026-11-23', end: '2026-11-30', person: 'Dr. R', note: null },
  { id: 'doc-2026-22', start: '2026-12-01', end: '2026-12-06', person: 'Dr. S', note: null },
  { id: 'doc-2026-23', start: '2026-12-07', end: '2026-12-13', person: 'Dr. A', note: null },
  { id: 'doc-2026-24', start: '2026-12-14', end: '2026-12-20', person: 'Dr. R', note: null },
];

// ─── Provider ─────────────────────────────────
export function AppProvider({ children }) {
  const nowWeek = defaultLandingWeek();
  const [currentWeek, setCurrentWeek] = useState(nowWeek);
  const [changelog, setChangelog] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const [theme, setTheme] = useState(() =>
    localStorage.getItem('shiftcraft.theme') ||
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  );
  const [isAdmin, setIsAdmin] = useState(false);
  // Session-scoped initials for the active manager. Cleared on exit; never persisted.
  const [managerInitials, setManagerInitials] = useState(null);
  const [lastSaved, setLastSaved] = useState(null);

  // null = no error; string = error message blocking the UI
  const [loadError, setLoadError] = useState(null);

  // 'idle' | 'saving' | 'saved' | 'error'
  const [saveStatus, setSaveStatus] = useState('idle');
  const saveStatusTimerRef = useRef(null);

  // null until loaded from Supabase
  const [globalData, setGlobalData] = useState(null);

  // ─── Placement history & patterns ────────────
  const [placementHistory, setPlacementHistory] = useState([]);
  const [dismissedPatterns, setDismissedPatterns] = useState([]);
  // Stable ref so appendHistory doesn't need placementHistory in its deps.
  const historyRef = useRef([]);

  // ─── Posted snapshots ────────────────────────
  // { [weekStr]: { id, snapshot, posted_at, posted_by } | null }
  // undefined = not yet fetched; null = fetched, never posted
  const [postedSnapshots, setPostedSnapshots] = useState({});
  // Session-scoped: weeks that have assignments newer than their last post
  const [dirtyWeeks, setDirtyWeeks] = useState(() => new Set());

  // Snapshot of clinic config (open, times, patientCount) captured once at init().
  // Used to reset per-week overrides when navigating to a week that has no __clinicConfig
  // in its slot map, preventing one week's config from bleeding into another.
  const originalClinicDefsRef = useRef(null); // [{ id, open, startTime, endTime, patientCount }]
  // Snapshot of task definitions captured once at init() — before per-week task lists are applied.
  // Used so toDefinitionData writes the global baseline (not the current week's task list)
  // to the SCHEDULE_KEY record, preventing per-week task instances from bleeding into all weeks.
  const originalTaskDefsRef = useRef(null); // [{ id, label, day, ... }]

  // ─── Realtime & concurrency ────────────────
  // Per-week version loaded from DB — used for conditional (optimistic) saves.
  const weekVersionRef = useRef({}); // { [weekStr]: number | null }
  // Channel ref so presence can be tracked after manager logs in/out.
  const rtChannelRef = useRef(null);
  // Stable ref for manager initials — avoids stale closure in Realtime handler.
  const managerInitialsRef = useRef(null);
  // Guard: skip the changelog save useEffect when the update came from Realtime.
  const changelogFromRemoteRef = useRef(false);
  // Guard: skip the global-definitions auto-save when setGlobalData was called by
  // week navigation (navigateWeek / jumpToWeek).  Navigation is read-only — the
  // global schedule definition did not change, so writing it back would be redundant
  // and would fire the "✓ Saved" toast misleadingly.
  const skipDefinitionSaveRef = useRef(false);
  // Guard: skip the global-definitions auto-save when the update came from a Realtime
  // SCHEDULE_KEY broadcast (our own echo or another manager's save).
  // Without this guard every save triggers a realtime echo → setGlobalData → another
  // auto-save → another echo → infinite loop.  A stale echo arriving after a local
  // On Call toggle could overwrite the toggle with the pre-toggle DB value, which is
  // exactly the reported bug.  Same pattern as changelogFromRemoteRef.
  const scheduleFromRemoteRef = useRef(false);
  // Set to true when clinics are explicitly added or removed. The auto-save checks this
  // and forces a write even if scheduleFromRemoteRef is true — preventing a Realtime echo
  // from suppressing the save of a newly added/removed clinic.
  const clinicStructureChangedRef = useRef(false);
  // Mirror of globalData for access inside Realtime handlers (which can't read state directly).
  const globalDataRef = useRef(null);
  // Timestamp of the last known Supabase updated_at for the global schedule row.
  // Used to guard against stale-session overwrites: if DB updated_at > this value,
  // saveSchedule will skip the write rather than clobber newer data.
  const scheduleLoadedAtRef = useRef(null);
  // Session-scope: did the current admin session make any SCHEDULE mutations (slot, clinic,
  // task, clear, copy)?  Reset when admin logs in; set inside doSaveWeek and clearWeek.
  // Used so the exit prompt only fires when THIS session actually changed the schedule,
  // not just because the week had pre-existing unposted changes from a previous session.
  const sessionScheduleChangedRef = useRef(false);
  // Presence: other managers currently viewing this week.
  const [presentManagers, setPresentManagers] = useState([]);
  // { [initials]: { clinicId, slotType } } — which slot each other manager has open right now
  const [focusedSlots, setFocusedSlots] = useState({});
  // Conflict toast: shown when a save is rejected due to a version mismatch.
  const [conflictToast, setConflictToast] = useState(null);
  const conflictToastTimerRef = useRef(null);

  // ─── Absence state ─────────────────────────────
  const [absences, setAbsences] = useState([]);

  // ─── Calendar overrides state ───────────────────
  const [calendarOverrides, setCalendarOverrides] = useState([]);

  // ─── On-call state ───────────────────────────
  // null = not yet loaded; object = loaded settings (rotation may be empty)
  const [oncall, setOncall] = useState(null);
  const [oncallOverrides, setOncallOverrides] = useState([]);

  // ─── Research assignments state ──────────────
  const [researchAssignments, setResearchAssignments] = useState([]);
  // null = table missing in Supabase; true = loaded OK
  const [researchTableReady, setResearchTableReady] = useState(null);

  // ─── Verified save helper ─────────────────────
  // Versioned conditional save via upsert_schedule_data RPC.
  // On conflict (another manager saved between our load and this save):
  //   - fetches latest, applies to local state, shows conflict toast
  //   - returns 'conflict' (caller should not roll back; state already refreshed from DB)
  // On network error: retries once, then gives up.
  //   - returns 'error' (caller MUST roll back local state — DB was not written)
  // Returns 'ok' on success.
  const doSaveWeek = useCallback(async (weekStr, map) => {
    sessionScheduleChangedRef.current = true;
    setSaveStatus('saving');

    const trySave = () =>
      saveWeekSlotMapDB(weekStr, map, weekVersionRef.current[weekStr] ?? null);

    let result = await trySave();

    if (result.error) {
      // Retry once on transient network error (same version — safe if first write failed)
      await new Promise(r => setTimeout(r, 1200));
      result = await trySave();
    }

    if (result.error) {
      setSaveStatus('error');
      return 'error';
    }

    if (result.conflict) {
      // Version mismatch: another save beat us.  This can happen within a single session
      // when two mutations fire back-to-back (e.g. updateClinic then assignSlot) and both
      // read the same stale weekVersionRef before either write completes, OR when two
      // managers save concurrently.
      //
      // Strategy: load the latest version from DB, merge with our local map, then retry.
      //   mergeForConflictRetry keeps DB assignments where local is null (stale/never received)
      //   so the retry cannot silently wipe another manager's slot assignments.
      // • If the retry succeeds → merged state written; sync local to merged.
      // • If the retry also conflicts → extreme concurrency; sync to DB state and toast.
      const latest = await loadWeekSlotMapDB(weekStr);
      if (latest.status === 'ok') {
        weekVersionRef.current[weekStr] = latest.version ?? null;

        // Merge: preserve DB assignments where our local state is stale (null for a slot
        // that another manager filled).  Our explicit assignments (non-null) win over DB.
        const mergedMap = mergeForConflictRetry(latest.data, map);

        const retryResult = await saveWeekSlotMapDB(weekStr, mergedMap, weekVersionRef.current[weekStr] ?? null);
        if (!retryResult.error && !retryResult.conflict) {
          weekVersionRef.current[weekStr] = retryResult.newVersion ?? null;
          // Sync local state to the merged version.  Without this, local state stays
          // stale (missing DB assignments), and echo suppression prevents the Realtime
          // broadcast from correcting it (our version == broadcast version → skipped).
          scheduleFromRemoteRef.current = true; // suppress spurious global-definition save
          setGlobalData(g => {
            if (!g) return g;
            const applied = applySlotMap(g.clinics, g.additionalTasks, mergedMap);
            return { ...g, ...applied };
          });
          setLastSaved(Date.now());
          setSaveStatus('saved');
          clearTimeout(saveStatusTimerRef.current);
          saveStatusTimerRef.current = setTimeout(() => setSaveStatus('idle'), 3000);
          return 'ok';
        }

        // Retry also conflicted — extreme concurrency; sync to DB state.
        scheduleFromRemoteRef.current = true;
        setGlobalData(g => {
          if (!g) return g;
          const applied = applySlotMap(g.clinics, g.additionalTasks, latest.data);
          return { ...g, ...applied };
        });
      }
      setSaveStatus('error');
      clearTimeout(conflictToastTimerRef.current);
      setConflictToast('Schedule updated by another manager — board refreshed');
      conflictToastTimerRef.current = setTimeout(() => setConflictToast(null), 7000);
      return 'conflict';
    }

    weekVersionRef.current[weekStr] = result.newVersion ?? null;
    setLastSaved(Date.now());
    setSaveStatus('saved');
    clearTimeout(saveStatusTimerRef.current);
    saveStatusTimerRef.current = setTimeout(() => setSaveStatus('idle'), 3000);
    return 'ok';
  }, []);

  // ─── Initial load from Supabase ─────────────
  useEffect(() => {
    let cancelled = false;

    async function init() {
      // 1. Load global definitions
      const schedResult = await loadScheduleDB();

      if (schedResult.status === 'error') {
        if (cancelled) return;
        setLoadError('Could not load schedule. Check your connection and refresh. Do not make changes until this resolves.');
        setIsLoading(false);
        return;
      }

      const PEOPLE_BACKUP_KEY = 'shiftcraft.people.backup';

      let data;
      if (schedResult.status === 'ok') {
        // Cloud has real data — use it. Never fall through to localStorage.
        // migrateData merges BUILTIN_TASK_TYPES so newly added built-in types
        // (e.g. Med Transport) always appear even if Supabase has an old record.
        scheduleLoadedAtRef.current = schedResult.updatedAt ?? null;
        data = migrateData(schedResult.data);

        // ── People-backup recovery ────────────────────────────────────────────
        // If the DB is missing an entire staffType group that this browser's
        // localStorage backup still knows about, restore it before proceeding.
        // This is the last-resort recovery when the DB was corrupted by a stale
        // concurrent session saving a version that never had that group.
        try {
          const backupRaw = localStorage.getItem(PEOPLE_BACKUP_KEY);
          if (backupRaw) {
            const backupPeople = JSON.parse(backupRaw);
            if (Array.isArray(backupPeople) && backupPeople.length > data.people.length) {
              const restored = preservePeopleFromBackup(backupPeople, data.people);
              if (restored.length > data.people.length) {
                console.warn('[Shiftcraft init] DB people count lower than localStorage backup — restoring missing groups from backup.');
                data = { ...data, people: restored };
                // Immediately save the restored roster back to DB so other sessions benefit.
                saveScheduleDB(toDefinitionData({ ...data }));
              }
            }
          }
        } catch (_) { /* backup recovery is best-effort */ }
      } else {
        // status === 'empty': row genuinely does not exist in Supabase.
        // Safe to seed from localStorage migration or factory defaults.
        const localRaw = localStorage.getItem(STORAGE_KEY)
          ?? localStorage.getItem('shiftcraft.v4')
          ?? localStorage.getItem('shiftcraft.v3');
        if (localRaw) {
          try { data = migrateData(JSON.parse(localRaw)); } catch { data = null; }
        }
        if (!data) data = getSeedData();
        // First-time seed: fire-and-forget is acceptable (no existing cloud data to overwrite)
        saveScheduleDB(toDefinitionData(data));
      }

      {
        const { data: migrated, dirty: migrationDirty } = runMigrations(data);
        data = migrated;
        // Save immediately when migrations touched data — do NOT wait for the next user action.
        // Waiting is unsafe: a subsequent auto-save would push the migrated state (potentially
        // with cleared fields) as a side-effect of an unrelated edit.
        if (migrationDirty) {
          console.log('[Shiftcraft init] Migrations ran — saving updated definitions to Supabase');
          saveScheduleDB(toDefinitionData(data));
        }
      }

      // ── Duplicate clinic cleanup ──────────────────────────────────────────
      // Remove exact id duplicates only. Multiple clinics at the same (location, day)
      // are intentional shadow clinics (e.g. Dr. A Chandler Wed alongside Dr. R) — do
      // NOT remove them. Previously this code removed all but the first per (location, day),
      // which silently deleted shadow clinics on every page load.
      {
        const seenIds = new Set();
        const kept = [];
        const removed = [];
        for (const c of data.clinics) {
          if (seenIds.has(c.id)) {
            removed.push(c);
          } else {
            seenIds.add(c.id);
            kept.push(c);
          }
        }
        if (removed.length > 0) {
          console.warn(
            `[Shiftcraft init] Removing ${removed.length} exact-duplicate clinic record(s):`,
            removed.map(c => `${c.location} ${c.day} id:${c.id}`).join(', ')
          );
          data = { ...data, clinics: kept };
          saveScheduleDB(toDefinitionData(data));
        }
      }
      // ─────────────────────────────────────────────────────────────────────

      // 2. Load this week's slot assignments
      const weekResult = await loadWeekSlotMapDB(nowWeek);

      if (weekResult.status === 'error') {
        // CRITICAL: do NOT write anything to Supabase when we cannot confirm the row is absent.
        // A transient network/timeout error returns null the same as "no row" in the old code,
        // which caused blank data to overwrite a full week of assignments.
        if (cancelled) return;
        setLoadError('Could not load schedule. Check your connection and refresh. Do not make changes until this resolves.');
        setIsLoading(false);
        return;
      }

      let weekMap;
      if (weekResult.status === 'ok') {
        // Cloud has real slot data — use it. Never overwrite with localStorage.
        weekMap = weekResult.data;
        weekVersionRef.current[nowWeek] = weekResult.version ?? null;
      } else {
        // status === 'empty': row genuinely does not exist — safe to seed
        const localMap = readLocalWeekSlotMap(nowWeek);
        if (localMap) {
          // Migrate localStorage data up to Supabase (only when cloud has no row)
          weekMap = localMap;
          const seedResult = await saveWeekSlotMapDB(nowWeek, localMap, null);
          if (!seedResult.conflict) weekVersionRef.current[nowWeek] = seedResult.newVersion ?? null;
        } else {
          // Brand-new week: seed a blank map
          weekMap = blankSlotMap(data.clinics);
          const seedResult = await saveWeekSlotMapDB(nowWeek, weekMap, null);
          if (!seedResult.conflict) weekVersionRef.current[nowWeek] = seedResult.newVersion ?? null;
        }
      }

      // 3. Stale slot cleanup — runs on every load (idempotent, cheap).
      // Removes two kinds of invalid data from the Supabase week map:
      //   a) Non-OBS slot keys on OBS clinics (e.g. 'frontDesk' written by a bad generation run)
      //   b) Personid in inactive FD slots (e.g. plain 'frontDesk' on a Dr. R Mon/Fri clinic,
      //      where the card renders openingFrontDesk/closingFrontDesk instead)
      // applySlotMap already strips these from in-memory state, but the Supabase row must also
      // be cleaned so other clients load clean data and don't get phantom "already assigned" flags.
      const staleRemovals = [];  // { action, personName, day }
      {
        const clinicById = new Map(data.clinics.map(c => [c.id, c]));
        const personById = new Map((data.people ?? []).map(p => [p.id, p]));
        // Per-week clinic config: may override provider (and open/times) for the week.
        // Must apply these overrides before calling getActiveFDSlots so the stale-slot
        // check uses the same provider that the board and applySlotMap use.
        const weekClinicConfig = weekMap.__clinicConfig ?? {};
        const ALL_FD = new Set(['openingFrontDesk', 'closingFrontDesk', 'frontDesk']);
        let weekMapDirty = false;
        const cleanedWeekMap = { ...weekMap };

        for (const [clinicId, slots] of Object.entries(cleanedWeekMap)) {
          if (clinicId.startsWith('task:')) continue;
          if (clinicId === '__clinicConfig') continue; // skip per-week clinic config metadata
          if (!slots || typeof slots !== 'object') continue;
          const rawClinic = clinicById.get(clinicId);
          if (!rawClinic) continue;
          // Apply __clinicConfig overrides so the provider/location match what the board sees.
          const configOverride = weekClinicConfig[clinicId] ?? {};
          const clinic = Object.keys(configOverride).length > 0 ? { ...rawClinic, ...configOverride } : rawClinic;

          const isObs = clinic.location?.toLowerCase() === 'obs';
          const activeFD = isObs ? null : new Set(getActiveFDSlots(clinic));
          const cleanSlots = { ...slots };
          let clinicDirty = false;

          for (const [slotKey, slotVal] of Object.entries(slots)) {
            const pid = getSlotPersonId(slotVal);
            let stale = false;
            if (isObs && !OBS_SLOT_TYPES.includes(slotKey)) {
              stale = true;  // non-OBS slot key on OBS clinic
            } else if (!isObs && ALL_FD.has(slotKey) && !activeFD.has(slotKey)) {
              stale = true;  // inactive FD slot
            }
            if (stale) {
              if (pid) {
                const personName = personById.get(pid)?.name ?? pid;
                const msg = `Removed stale hidden assignment: ${personName} from ${slotKey} @ ${clinic.location} ${clinic.day}`;
                console.warn(`[Shiftcraft init] ${msg}`);
                staleRemovals.push({ action: msg, personName, day: clinic.day });
              }
              // Clear the slot value (preserve shape for OBS object slots)
              cleanSlots[slotKey] = (typeof slotVal === 'object' && slotVal !== null)
                ? { ...slotVal, personId: null }
                : null;
              clinicDirty = true;
            }
          }

          if (clinicDirty) {
            cleanedWeekMap[clinicId] = cleanSlots;
            weekMapDirty = true;
          }
        }

        if (weekMapDirty) {
          weekMap = cleanedWeekMap;
          const cleanResult = await saveWeekSlotMapDB(nowWeek, weekMap, weekVersionRef.current[nowWeek] ?? null);
          if (!cleanResult.conflict && cleanResult.newVersion != null) weekVersionRef.current[nowWeek] = cleanResult.newVersion;
          console.log(`[Shiftcraft init] Cleaned ${staleRemovals.length} stale slot assignment(s) and saved to Supabase`);
        }
      }

      // Shadow clinic cleanup — DISABLED
      // Previously blanked slot assignments on "shadow" clinics (duplicate location:day entries).
      // Disabled because it ran on new devices/browsers and risked blanking valid data until
      // the deduplication logic can be fully verified against production clinic configurations.
      // Just set the flag so it never runs on any device.
      if (!localStorage.getItem('shiftcraft.migration.clearshadowslots')) {
        try { localStorage.setItem('shiftcraft.migration.clearshadowslots', '1'); } catch { /* ignore */ }
      }

      // Snapshot original clinic config BEFORE per-week overrides are applied.
      // This ref serves as the fallback for weeks whose slot maps predate per-week config.
      originalClinicDefsRef.current = data.clinics.map(c => ({
        id: c.id, open: c.open, startTime: c.startTime, endTime: c.endTime, patientCount: c.patientCount, provider: c.provider,
      }));
      // Snapshot task definitions from the global record BEFORE per-week task lists overwrite them.
      // toDefinitionData uses this baseline so that adding/removing tasks in one week
      // does not write those per-week instances back to the global SCHEDULE_KEY record.
      originalTaskDefsRef.current = (data.additionalTasks ?? []).map(
        ({ assignedPersonId: _, ...t }) => t
      );

      const applied = applySlotMap(data.clinics, data.additionalTasks, weekMap);

      // 5. Load changelog; prepend any stale-data removal entries from the cleanup above
      const cl = await loadChangelogDB();

      if (cancelled) return;

      const removalEntries = staleRemovals.map(r => ({
        timestamp: Date.now(),
        action: r.action,
        personName: r.personName,
        day: r.day,
        detail: '',
      }));
      const initialChangelog = removalEntries.length > 0
        ? [...removalEntries, ...cl].slice(0, 500)
        : cl;
      if (removalEntries.length > 0) {
        saveChangelogDB(initialChangelog);
      }

      setGlobalData({ ...data, ...applied });
      setChangelog(initialChangelog);

      // 6. Load placement history + dismissed patterns (graceful — app works without them)
      const [historyResult, dismissedResult] = await Promise.all([
        loadPlacementHistoryDB(),
        loadDismissedPatternsDB(),
      ]);
      if (!cancelled) {
        if (historyResult.status === 'ok') {
          historyRef.current = historyResult.data ?? [];
          setPlacementHistory(historyResult.data ?? []);
        }
        if (dismissedResult.status === 'ok') {
          setDismissedPatterns(dismissedResult.data ?? []);
        }
      }

      // 7. Load posted snapshot for current week (graceful — app works without it)
      const snapResult = await fetchLatestPostedSnapshotDB(weekKey(nowWeek));
      if (!cancelled) {
        const snapValue = snapResult.status === 'ok' ? snapResult.data : null;
        setPostedSnapshots({ [nowWeek]: snapValue });
        // Dirty check: if week has assignments newer than the snapshot, mark dirty.
        // Strip __clinicConfig before comparing — clinic config changes are not schedule changes.
        const currentMap = extractSlotMap(applied.clinics, applied.additionalTasks ?? []);
        const isEmpty = !hasAnyAssignment(currentMap);
        const snapshotMatches = snapValue && sortedJSON(stripClinicConfig(currentMap)) === sortedJSON(stripClinicConfig(snapValue.snapshot ?? {}));
        if (!isEmpty && !snapshotMatches) {
          setDirtyWeeks(new Set([nowWeek]));
        }
      }

      setIsLoading(false);
    }

    init();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep globalDataRef in sync so Realtime handlers can read current state without stale closures.
  useEffect(() => { globalDataRef.current = globalData; }, [globalData]);

  // ─── Persist global definitions to Supabase ──
  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isLoading || !globalData) return;
    if (isFirstRender.current) { isFirstRender.current = false; return; }
    // Skip when update came from week navigation — the global schedule definition did
    // not change, so writing it back would be redundant and fire a misleading toast.
    if (skipDefinitionSaveRef.current) { skipDefinitionSaveRef.current = false; return; }
    // Skip saving when this render was triggered by a Realtime SCHEDULE_KEY broadcast
    // (our own echo or another manager's save) — UNLESS clinics were explicitly added or
    // removed in this session. Clinic structure changes must always be written, even if
    // a Realtime echo happens to land in the same render batch and set scheduleFromRemoteRef.
    const clinicsChanged = clinicStructureChangedRef.current;
    if (clinicsChanged) clinicStructureChangedRef.current = false;
    if (scheduleFromRemoteRef.current) {
      scheduleFromRemoteRef.current = false;
      if (!clinicsChanged) return; // only skip if no clinic structure change pending
    }
    setSaveStatus('saving');
    // Pass originalClinicDefsRef / originalTaskDefsRef so toDefinitionData restores the
    // global-baseline values instead of writing the current week's per-week state
    // (open/times/patientCount AND task instances) to the global record.
    // Also pass scheduleLoadedAtRef.current so the save is rejected if another session
    // already wrote a newer version while this tab was open (stale-session guard).
    // When clinics were explicitly added/removed, bypass the stale-session guard (null loadedAt)
    // AND the clinic preservation guard (allowClinicDeletion:true) so the change wins over any
    // concurrent session's stale broadcast. For normal auto-saves, use the timestamp guard.
    const saveLoadedAt = clinicsChanged ? null : scheduleLoadedAtRef.current;
    const saveOpts = clinicsChanged ? { allowClinicDeletion: true } : {};
    saveScheduleDB(toDefinitionData(globalData, originalClinicDefsRef.current, originalTaskDefsRef.current), saveLoadedAt, saveOpts).then(({ error, skipped, savedAt }) => {
      if (skipped) {
        // Another session saved newer data — reload to pick up the latest state.
        setSaveStatus('idle');
        loadScheduleDB().then(res => {
          if (res.status === 'ok') {
            scheduleLoadedAtRef.current = res.updatedAt ?? null;
            scheduleFromRemoteRef.current = true;
            setGlobalData(g => {
              if (!g) return g;
              const currentMap = extractSlotMap(g.clinics, g.additionalTasks);
              const applied = applySlotMap(
                res.data.clinics ?? g.clinics,
                res.data.additionalTasks ?? g.additionalTasks,
                currentMap,
              );
              return { ...res.data, taskTypes: BUILTIN_TASK_TYPES.slice(), ...applied };
            });
          }
        });
        return;
      }
      if (error) {
        setSaveStatus('error');
        clearTimeout(saveStatusTimerRef.current);
      } else {
        if (savedAt) scheduleLoadedAtRef.current = savedAt;
        setSaveStatus('saved');
        clearTimeout(saveStatusTimerRef.current);
        saveStatusTimerRef.current = setTimeout(() => setSaveStatus('idle'), 3000);
      }
    });
  }, [globalData, isLoading]);

  // ─── Theme (stays per-device in localStorage) ─
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('shiftcraft.theme', theme);
  }, [theme]);

  // ─── People localStorage backup ──────────────
  // Written every time the people list changes so we always have a local copy to
  // recover from if the DB is corrupted by a concurrent stale session.
  useEffect(() => {
    if (!globalData?.people?.length) return;
    try {
      localStorage.setItem('shiftcraft.people.backup', JSON.stringify(globalData.people));
    } catch (_) { /* ignore quota errors */ }
  }, [globalData?.people]);

  // ─── Keep stable refs in sync ────────────────
  useEffect(() => { managerInitialsRef.current = managerInitials; }, [managerInitials]);

  // Reset session-schedule-changed flag whenever admin mode is entered (not exited — the flag
  // must remain true through the exit flow so the prompt can fire correctly if a post is needed).
  useEffect(() => {
    if (isAdmin) sessionScheduleChangedRef.current = false;
  }, [isAdmin]);

  // ─── Changelog ────────────────────────────────
  useEffect(() => {
    if (isLoading) return;
    // Skip saving when this render was triggered by a Realtime push from another client.
    // Without this guard the save would echo back and trigger a Realtime loop.
    if (changelogFromRemoteRef.current) {
      changelogFromRemoteRef.current = false;
      return;
    }
    saveChangelogDB(changelog.slice(0, 500));
  }, [changelog, isLoading]);

  // ─── Real-time sync ──────────────────────────
  // Per-week channel with Presence + postgres_changes + reconnect handling.
  // Channel is recreated whenever the viewed week changes so Presence is
  // automatically scoped to people looking at the same week.
  useEffect(() => {
    if (isLoading) return;

    const wk = weekKey(currentWeek);
    let wasDisconnected = false;

    const channel = supabase
      .channel(`shiftcraft:week:${currentWeek}`)

      // ── postgres_changes — slot, definition, and changelog updates ──
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'schedule_data',
      }, (payload) => {
        const { key, value, version } = payload.new ?? {};

        if (key === wk) {
          // Echo suppression: if our local version is already ≥ remote version,
          // this is our own broadcast — skip to avoid overwriting in-flight edits.
          const local = weekVersionRef.current[currentWeek];
          if (local !== null && local !== undefined && version !== null && version <= local) return;
          // Apply remote slot update and record the new version.
          weekVersionRef.current[currentWeek] = version ?? null;
          setGlobalData(g => {
            if (!g) return g;
            const applied = applySlotMap(g.clinics, g.additionalTasks, value);
            return { ...g, ...applied };
          });
        } else if (key === SCHEDULE_KEY) {
          // Advance our reference timestamp so the stale-session guard knows
          // we're now in sync with the version that just arrived.
          if (payload.new?.updated_at) scheduleLoadedAtRef.current = payload.new.updated_at;
          // If another manager added new clinics, track them in the original-defs
          // ref so toDefinitionData can correctly restore per-week baselines for them.
          if (originalClinicDefsRef.current && Array.isArray(value.clinics)) {
            const existingIds = new Set(originalClinicDefsRef.current.map(d => d.id));
            const newClinics = value.clinics.filter(c => !existingIds.has(c.id));
            if (newClinics.length > 0) {
              originalClinicDefsRef.current = [
                ...originalClinicDefsRef.current,
                ...newClinics.map(c => ({ id: c.id, open: c.open, startTime: c.startTime, endTime: c.endTime, patientCount: c.patientCount, provider: c.provider })),
              ];
            }
          }
          // Sync the task-definition baseline from the incoming global record.
          // The global record's additionalTasks IS the task baseline (no per-week instances).
          if (Array.isArray(value.additionalTasks)) {
            originalTaskDefsRef.current = value.additionalTasks.map(
              ({ assignedPersonId: _, ...t }) => t
            );
          }
          setGlobalData(g => {
            if (!g) return g;
            const currentMap = extractSlotMap(g.clinics, g.additionalTasks);
            // Detect shadow clinics INSIDE the updater so we see the real current state,
            // including any pending addClinic batched in the same React render cycle.
            // Using globalDataRef.current outside was one render stale — if addClinic fired
            // just before this broadcast arrived, globalDataRef still had the old list and
            // would miss the new clinic, causing scheduleFromRemoteRef to suppress the save.
            const broadcastIds = new Set((value.clinics ?? []).map(c => c.id));
            const localShadowClinics = (g.clinics ?? []).filter(c => !broadcastIds.has(c.id));
            if (localShadowClinics.length > 0) {
              // Shadows present — let auto-save fire so they get written back to the global record.
              console.warn('[Shiftcraft SCHEDULE_KEY] Preserving shadow clinics through broadcast:', localShadowClinics.map(c => `${c.provider} ${c.day} ${c.location}`));
              scheduleFromRemoteRef.current = false;
            } else {
              // No shadows — suppress echo write to avoid infinite save loop.
              scheduleFromRemoteRef.current = true;
            }
            const applied = applySlotMap(
              // Append shadow clinics so they survive the broadcast replace.
              [...(value.clinics ?? g.clinics), ...localShadowClinics],
              value.additionalTasks ?? g.additionalTasks,
              currentMap,
            );
            // Merge people by staffType: preserve any local staffType group that the
            // incoming broadcast dropped entirely. Guards against stale-session broadcasts
            // wiping triage/admin/tech staff that were added after the sender's session loaded.
            const mergedPeople = mergePeopleByType(g.people ?? [], value.people);
            // Merge BUILTIN_TASK_TYPES so a broadcast from a manager with an older
            // Supabase record can never wipe built-in types (e.g. Med Transport).
            return { ...value, people: mergedPeople, taskTypes: BUILTIN_TASK_TYPES.slice(), ...applied };
          });
        } else if (key === CHANGELOG_KEY) {
          // Merge remote changelog — guard against echo loop in the save useEffect.
          if (Array.isArray(value) && value.length > 0) {
            changelogFromRemoteRef.current = true;
            setChangelog(value.slice(0, 500));
          }
        }
      })

      // ── posted_schedules — live updates when another manager posts ──
      .on('postgres_changes', {
        event: 'INSERT',
        schema: 'public',
        table: 'posted_schedules',
      }, (payload) => {
        const row = payload.new ?? {};
        if (!row.week_key) return;
        // week_key is the full weekKey string (e.g. 'shiftcraft_week_2025-W42')
        const ws = row.week_key.replace('shiftcraft_week_', '');
        const newSnap = { id: row.id, snapshot: row.snapshot, posted_at: row.posted_at, posted_by: row.posted_by };
        setPostedSnapshots(prev => ({ ...prev, [ws]: newSnap }));
        // Clear dirty state for the posted week (banner clears live for all managers)
        setDirtyWeeks(prev => { const next = new Set(prev); next.delete(ws); return next; });
      })

      // ── Presence — who else is viewing this week ──
      .on('presence', { event: 'sync' }, () => {
        const state = channel.presenceState();
        const mine = managerInitialsRef.current;
        const others = Object.values(state).flat().filter(p => p.initials && p.initials !== mine);
        setPresentManagers([...new Set(others.map(p => p.initials))]);
        // Build focused-slot map: { [initials]: { clinicId, slotType } }
        const slots = {};
        for (const p of others) {
          if (p.focusSlot) slots[p.initials] = p.focusSlot;
        }
        setFocusedSlots(slots);
      })
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        const mine = managerInitialsRef.current;
        setPresentManagers(prev => {
          const next = new Set(prev);
          for (const p of newPresences) {
            if (p.initials && p.initials !== mine) next.add(p.initials);
          }
          return [...next];
        });
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        const leaving = new Set(leftPresences.map(p => p.initials));
        setPresentManagers(prev => prev.filter(i => !leaving.has(i)));
        setFocusedSlots(prev => {
          const next = { ...prev };
          for (const p of leftPresences) { if (p.initials) delete next[p.initials]; }
          return next;
        });
      })

      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          if (wasDisconnected) {
            // Reconnected after sleep/network blip — refetch to catch up on missed changes.
            // IMPORTANT: set scheduleFromRemoteRef BEFORE each setGlobalData so the
            // autosave effect treats these updates as "came from remote" and does not
            // write stale local state back to the DB.
            wasDisconnected = false;

            // 1. Reload week slot map (assignments).
            const r = await loadWeekSlotMapDB(currentWeek);
            if (r.status === 'ok') {
              weekVersionRef.current[currentWeek] = r.version ?? null;
              scheduleFromRemoteRef.current = true;
              setGlobalData(g => {
                if (!g) return g;
                const applied = applySlotMap(g.clinics, g.additionalTasks, r.data);
                return { ...g, ...applied };
              });
            }

            // 2. Also reload global schedule (people, clinics, tasks).
            // The channel may have been offline for hours and missed Realtime broadcasts
            // that updated people (e.g. triage staff added while we were disconnected).
            // Without this reload, the reconnected session holds stale globalData.people
            // and the next autosave-triggering event would overwrite the DB with no-triage.
            const schedR = await loadScheduleDB();
            if (schedR.status === 'ok') {
              scheduleLoadedAtRef.current = schedR.updatedAt ?? null;
              scheduleFromRemoteRef.current = true;
              setGlobalData(g => {
                if (!g) return g;
                const currentMap = extractSlotMap(g.clinics, g.additionalTasks);
                const applied = applySlotMap(
                  schedR.data.clinics ?? g.clinics,
                  schedR.data.additionalTasks ?? g.additionalTasks,
                  currentMap,
                );
                // Merge people: keep any local staffType group not present in the fresh DB data
                // (e.g. if the DB was corrupted while we were offline, don't make it worse).
                const mergedPeople = mergePeopleByType(g.people ?? [], schedR.data.people);
                return { ...schedR.data, people: mergedPeople, taskTypes: BUILTIN_TASK_TYPES.slice(), ...applied };
              });
            }
          }
          // Track presence if manager is already logged in.
          const initials = managerInitialsRef.current;
          if (initials) channel.track({ initials, joinedAt: Date.now() });
        } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR' || status === 'CLOSED') {
          wasDisconnected = true;
        }
      });

    rtChannelRef.current = channel;

    return () => {
      supabase.removeChannel(channel);
      rtChannelRef.current = null;
      setPresentManagers([]);
    };
  // currentWeek intentionally in deps: recreate channel on week navigation.
  }, [isLoading, currentWeek]);

  // ── Presence tracking — manager login / logout ──
  // Runs when admin status changes while the channel is already subscribed.
  useEffect(() => {
    const ch = rtChannelRef.current;
    if (!ch) return;
    if (isAdmin && managerInitials) {
      ch.track({ initials: managerInitials, joinedAt: Date.now() });
    } else {
      ch.untrack();
    }
  }, [isAdmin, managerInitials]);

  // Broadcast which slot this manager currently has open (slot focus presence).
  // Called by SlotRow when its popover opens/closes.
  const trackSlotFocus = useCallback((clinicId, slotType) => {
    const ch = rtChannelRef.current;
    if (!ch || !managerInitials) return;
    ch.track({ initials: managerInitials, joinedAt: Date.now(), focusSlot: { clinicId, slotType } });
  }, [managerInitials]);

  const untrackSlotFocus = useCallback(() => {
    const ch = rtChannelRef.current;
    if (!ch || !managerInitials) return;
    ch.track({ initials: managerInitials, joinedAt: Date.now() });
  }, [managerInitials]);

  // ─── Absence load + realtime ─────────────────
  useEffect(() => {
    fetchAllAbsencesDB().then(({ data }) => {
      if (data) setAbsences(data);
    });
    const channel = subscribeAbsences((payload) => {
      setAbsences(prev => {
        if (payload.eventType === 'INSERT') {
          if (prev.some(a => a.id === payload.new.id)) return prev; // already added optimistically
          return [...prev, payload.new].sort((a, b) => a.start_date.localeCompare(b.start_date));
        }
        if (payload.eventType === 'UPDATE') {
          return prev.map(a => a.id === payload.new.id ? payload.new : a)
            .sort((a, b) => a.start_date.localeCompare(b.start_date));
        }
        if (payload.eventType === 'DELETE') {
          return prev.filter(a => a.id !== payload.old.id);
        }
        return prev;
      });
    });
    return () => supabase.removeChannel(channel);
  }, []);

  const addAbsence = useCallback(async (payload) => {
    const { error, data } = await saveAbsenceDB(payload);
    if (error) {
      console.error('[Shiftcraft] addAbsence error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    // realtime will update state; set optimistically too for instant feedback.
    // Guard against duplicate: if the realtime event arrived first and already
    // added this row, skip the optimistic add (same dedup logic as the realtime handler).
    setAbsences(prev => {
      if (prev.some(a => a.id === data.id)) return prev;
      return [...prev, data].sort((a, b) => a.start_date.localeCompare(b.start_date));
    });
    return { error: null, data };
  }, []);

  const editAbsence = useCallback(async (id, payload) => {
    const { error, data } = await updateAbsenceDB(id, payload);
    if (error) {
      console.error('[Shiftcraft] editAbsence error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setAbsences(prev => prev.map(a => a.id === id ? data : a)
      .sort((a, b) => a.start_date.localeCompare(b.start_date)));
    return { error: null, data };
  }, []);

  const removeAbsence = useCallback(async (id) => {
    const { error } = await deleteAbsenceDB(id);
    if (error) {
      console.error('[Shiftcraft] removeAbsence error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setAbsences(prev => prev.filter(a => a.id !== id));
    return { error: null };
  }, []);

  // ─── Calendar overrides load + realtime ──────────
  useEffect(() => {
    fetchAllCalendarOverridesDB().then(({ data }) => {
      if (data) setCalendarOverrides(data);
    });
    const channel = subscribeCalendarOverrides((payload) => {
      setCalendarOverrides(prev => {
        if (payload.eventType === 'INSERT') {
          if (prev.some(o => o.id === payload.new.id)) return prev; // already added optimistically
          return [...prev, payload.new].sort((a, b) => a.date.localeCompare(b.date));
        }
        if (payload.eventType === 'UPDATE')
          return prev.map(o => o.id === payload.new.id ? payload.new : o);
        if (payload.eventType === 'DELETE')
          return prev.filter(o => o.id !== payload.old.id);
        return prev;
      });
    });
    return () => supabase.removeChannel(channel);
  }, []);

  const addCalendarOverride = useCallback(async (payload) => {
    const { error, data } = await saveCalendarOverrideDB(payload);
    if (error) {
      console.error('[Shiftcraft] addCalendarOverride error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setCalendarOverrides(prev => [...prev, data].sort((a, b) => a.date.localeCompare(b.date)));
    return { error: null, data };
  }, []);

  const removeCalendarOverride = useCallback(async (id) => {
    const { error } = await deleteCalendarOverrideDB(id);
    if (error) {
      console.error('[Shiftcraft] removeCalendarOverride error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setCalendarOverrides(prev => prev.filter(o => o.id !== id));
    return { error: null };
  }, []);

  // ─── Research assignments load + realtime ────
  useEffect(() => {
    fetchAllResearchAssignmentsDB().then(result => {
      if (result.status === 'table_missing') {
        console.warn('[Shiftcraft] research_assignments table not found in Supabase — research feature disabled');
        setResearchTableReady(false);
        return;
      }
      setResearchTableReady(true);
      if (result.data) setResearchAssignments(result.data);
    });
    const channel = subscribeResearchAssignments((payload) => {
      setResearchAssignments(prev => {
        if (payload.eventType === 'INSERT') {
          if (prev.some(r => r.id === payload.new.id)) return prev; // already added optimistically
          return [...prev, payload.new].sort((a, b) => a.date.localeCompare(b.date));
        }
        if (payload.eventType === 'UPDATE')
          return prev.map(r => r.id === payload.new.id ? payload.new : r)
            .sort((a, b) => a.date.localeCompare(b.date));
        if (payload.eventType === 'DELETE')
          return prev.filter(r => r.id !== payload.old.id);
        return prev;
      });
    });
    return () => supabase.removeChannel(channel);
  }, []);

  const addResearchAssignment = useCallback(async (payload) => {
    const { error, data } = await saveResearchAssignmentDB(payload);
    if (error) {
      console.error('[Shiftcraft] addResearchAssignment error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setResearchAssignments(prev => [...prev, data].sort((a, b) => a.date.localeCompare(b.date)));
    return { error: null, data };
  }, []);

  const editResearchAssignment = useCallback(async (id, payload) => {
    const { error, data } = await updateResearchAssignmentDB(id, payload);
    if (error) {
      console.error('[Shiftcraft] editResearchAssignment error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setResearchAssignments(prev => prev.map(r => r.id === id ? data : r)
      .sort((a, b) => a.date.localeCompare(b.date)));
    return { error: null, data };
  }, []);

  const removeResearchAssignment = useCallback(async (id) => {
    const { error } = await deleteResearchAssignmentDB(id);
    if (error) {
      console.error('[Shiftcraft] removeResearchAssignment error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
      return { error };
    }
    setResearchAssignments(prev => prev.filter(r => r.id !== id));
    return { error: null };
  }, []);

  // ─── On-call load ────────────────────────────
  useEffect(() => {
    fetchOncallOverridesDB().then(result => {
      if (result.status === 'ok') setOncallOverrides(result.data ?? []);
    });
  }, []);

  useEffect(() => {
    loadOncallSettingsDB().then(result => {
      if (result.status === 'ok' && result.data) {
        let loaded = result.data;

        // ── On-call rotation migrations ──
        // All migrations modify `loaded` in memory only.
        // A single DB save happens at the end to avoid async race conditions
        // (prior approach: multiple fire-and-forget saves could race, v1 overwriting v6).
        let oncallMigrationRan = false;

        // v1: mark as done so it never re-runs, but do NOT re-apply it —
        // applying the old Yadi/Jocelyn rotation would race with v7 below.
        if (!localStorage.getItem('shiftcraft.migration.oncall_rotation_v1')) {
          try { localStorage.setItem('shiftcraft.migration.oncall_rotation_v1', '1'); } catch { /* ignore */ }
        }

        // Clear all prior bad migration keys.
        try {
          localStorage.removeItem('shiftcraft.migration.oncall_rotation_v2');
          localStorage.removeItem('shiftcraft.migration.oncall_rotation_v3');
          localStorage.removeItem('shiftcraft.migration.oncall_rotation_v4');
          localStorage.removeItem('shiftcraft.migration.oncall_rotation_v5');
          localStorage.removeItem('shiftcraft.migration.oncall_rotation_v6');
        } catch { /* ignore */ }

        // v7: definitive rotation — Jocelyn→Tiffany, Yadi→Thao, Alondra→Alondra R.
        // Same positions in array so anchor W30 + blockWeeks 4 math produces correct dates:
        //   W42-W45 → Lizbeth  (Oct 12 – Nov 8)
        //   W46-W49 → Tiffany  (Nov 9  – Dec 6)   replaces Jocelyn
        //   W50-W53 → Jaron    (Dec 7  – Jan 3)
        //   W01-W04 → Thao     (Jan 4  – Jan 31)  replaces Yadi
        //   W05-W08 → Itzel    (Feb 1  – Feb 28)
        //   W09-W12 → Alondra R.(Mar 1 – Mar 28)
        //   W13-W16 → Lizbeth  (Mar 29 – Apr 25)
        if (!localStorage.getItem('shiftcraft.migration.oncall_rotation_v7')) {
          const departing = new Set(['jocelyn', 'yadi']);
          loaded = {
            ...loaded,
            rotation: ['Thao', 'Itzel', 'Alondra R.', 'Lizbeth', 'Tiffany', 'Jaron'],
            blockWeeks: 4,
            anchorWeek: '2026-W30',
            techDateOverrides: (loaded.techDateOverrides ?? []).filter(
              e => !departing.has((e.person ?? '').trim().toLowerCase())
            ),
          };
          oncallMigrationRan = true;
          // Delete any fake week-keyed overrides written by v2–v5.
          const fakeKeys = [
            '2026-W42','2026-W43','2026-W44','2026-W45',
            '2026-W46','2026-W47','2026-W48','2026-W49',
            '2026-W50','2026-W51','2026-W52','2026-W53',
            '2027-W01','2027-W02','2027-W03','2027-W04',
            '2027-W05','2027-W06','2027-W07','2027-W08',
            '2027-W09','2027-W10','2027-W11','2027-W12',
            '2027-W13','2027-W14','2027-W15',
          ];
          for (const week_key of fakeKeys) {
            deleteOncallOverrideDB(week_key); // fire-and-forget
          }
          setOncallOverrides(prev =>
            (prev ?? []).filter(o => !fakeKeys.includes(o.week_key))
          );
          try { localStorage.setItem('shiftcraft.migration.oncall_rotation_v7', '1'); } catch { /* ignore */ }
        }

        if (oncallMigrationRan) {
          saveOncallSettingsDB(loaded); // single save — no race condition
        }

        // One-time migration: seed Doctor On Call schedule if not yet present
        if (!loaded.doctorOncall) {
          const withDefaults = { ...loaded, doctorOncall: DEFAULT_DOCTOR_ONCALL };
          setOncall(withDefaults);
          saveOncallSettingsDB(withDefaults); // fire-and-forget
        } else {
          setOncall(loaded);
        }
      } else {
        // empty or error — start with default (dormant) settings + seeded doctor schedule
        const defaults = { rotation: [], blockWeeks: 4, anchorWeek: null, doctorOncall: DEFAULT_DOCTOR_ONCALL };
        setOncall(defaults);
        if (result.status === 'empty') saveOncallSettingsDB(defaults); // seed on first load
      }
    });
  }, []);

  const saveOncall = useCallback(async (settings) => {
    setOncall(settings);
    const { error } = await saveOncallSettingsDB(settings);
    if (error) {
      console.error('[Shiftcraft] saveOncall error:', error);
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
    }
    return { error: error ?? null };
  }, []);

  const saveOncallOverride = useCallback(async (payload) => {
    const result = await saveOncallOverrideDB(payload);
    if (!result.error) {
      setOncallOverrides(prev => {
        const next = prev.filter(o => o.week_key !== payload.week_key);
        return [...next, result.data ?? payload];
      });
    } else {
      // Surface DB failures — no auto-dismiss, manager must acknowledge or retry
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
    }
    return result;
  }, []);

  const deleteOncallOverride = useCallback(async (weekKey) => {
    const result = await deleteOncallOverrideDB(weekKey);
    if (!result.error) {
      setOncallOverrides(prev => prev.filter(o => o.week_key !== weekKey));
    } else {
      setSaveStatus('error');
      clearTimeout(saveStatusTimerRef.current);
    }
    return result;
  }, []);

  const addLog = useCallback((entry) => {
    setChangelog(prev => [{
      ...entry,
      timestamp: Date.now(),
      initials: entry.initials ?? managerInitials ?? undefined,
    }, ...prev]);
  }, [managerInitials]);

  // ─── Week navigation ────────────────────────
  const navigateWeek = useCallback(async (delta) => {
    if (!globalData) return;

    // No save here — every individual mutation (assignSlot etc.) already saves immediately
    // to Supabase. Saving again on navigation would produce misleading "✓ Saved" toasts
    // and perform redundant writes. Navigation is strictly read-only.

    // Compute target week
    const monday = mondayOfWeek(currentWeek);
    const targetMonday = new Date(Date.UTC(
      monday.getUTCFullYear(),
      monday.getUTCMonth(),
      monday.getUTCDate() + delta * 7,
    ));
    const tmp = new Date(targetMonday);
    const dow = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dow);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNum = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
    const next = `${tmp.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;

    // Load target week — 3-way result: never write blank data on error
    const weekResult = await loadWeekSlotMapDB(next);
    let map;
    if (weekResult.status === 'ok') {
      map = weekResult.data;
      weekVersionRef.current[next] = weekResult.version ?? null;
    } else if (weekResult.status === 'empty') {
      const localMap = readLocalWeekSlotMap(next);
      if (localMap) {
        map = localMap;
        const sr = await saveWeekSlotMapDB(next, localMap, null);
        if (!sr.conflict) weekVersionRef.current[next] = sr.newVersion ?? null;
      } else {
        map = blankSlotMap(globalData.clinics);
        const sr = await saveWeekSlotMapDB(next, map, null);
        if (!sr.conflict) weekVersionRef.current[next] = sr.newVersion ?? null;
      }
    } else {
      // Load error — do not navigate, keep current week, show error
      setSaveStatus('error');
      return;
    }

    // Load snapshot for the new week in parallel with state updates
    const snapResult = await fetchLatestPostedSnapshotDB(weekKey(next));
    const snapValue = snapResult.status === 'ok' ? snapResult.data : null;

    setCurrentWeek(next);
    skipDefinitionSaveRef.current = true; // week navigation is read-only — skip auto-save
    setGlobalData(g => {
      // Reset per-week clinic config to original global defaults before applying
      // the target week's slot map. This prevents the previously-viewed week's
      // per-week config from bleeding into a week whose slot map has no __clinicConfig.
      let baseClinics = g.clinics;
      if (originalClinicDefsRef.current) {
        const defsById = new Map(originalClinicDefsRef.current.map(d => [d.id, d]));
        baseClinics = g.clinics.map(c => {
          const def = defsById.get(c.id);
          return def ? { ...c, open: def.open, startTime: def.startTime, endTime: def.endTime, patientCount: def.patientCount, provider: def.provider } : c;
        });
      }
      // Pass the global task baseline so weeks without __tasks fall back to the
      // global list (migration path) rather than the current week's per-week tasks.
      const applied = applySlotMap(baseClinics, originalTaskDefsRef.current ?? g.additionalTasks, map);
      return { ...g, ...applied };
    });
    setPostedSnapshots(prev => ({ ...prev, [next]: snapValue }));
    // Track dirty state for week picker dots. Strip __clinicConfig before comparing —
    // clinic config changes are not schedule assignments and should not mark a week dirty.
    if (hasAnyAssignment(map) && !(snapValue && sortedJSON(stripClinicConfig(map)) === sortedJSON(stripClinicConfig(snapValue.snapshot ?? {})))) {
      setDirtyWeeks(prev => new Set([...prev, next]));
    }
  }, [currentWeek, globalData]);

  const jumpToWeek = useCallback(async (targetWeek) => {
    if (!globalData || currentWeek === targetWeek) return;

    // No save here — same reasoning as navigateWeek: each mutation already saves immediately.

    const weekResult = await loadWeekSlotMapDB(targetWeek);
    let map;
    if (weekResult.status === 'ok') {
      map = weekResult.data;
      weekVersionRef.current[targetWeek] = weekResult.version ?? null;
    } else if (weekResult.status === 'empty') {
      const localMap = readLocalWeekSlotMap(targetWeek);
      if (localMap) {
        map = localMap;
        const sr = await saveWeekSlotMapDB(targetWeek, localMap, null);
        if (!sr.conflict) weekVersionRef.current[targetWeek] = sr.newVersion ?? null;
      } else {
        map = blankSlotMap(globalData.clinics);
        const sr = await saveWeekSlotMapDB(targetWeek, map, null);
        if (!sr.conflict) weekVersionRef.current[targetWeek] = sr.newVersion ?? null;
      }
    } else {
      setSaveStatus('error');
      return;
    }

    const snapResult2 = await fetchLatestPostedSnapshotDB(weekKey(targetWeek));
    const snapValue2 = snapResult2.status === 'ok' ? snapResult2.data : null;

    setCurrentWeek(targetWeek);
    skipDefinitionSaveRef.current = true; // week navigation is read-only — skip auto-save
    setGlobalData(g => {
      // Reset per-week clinic config to original global defaults before applying the target week's map.
      let baseClinics = g.clinics;
      if (originalClinicDefsRef.current) {
        const defsById = new Map(originalClinicDefsRef.current.map(d => [d.id, d]));
        baseClinics = g.clinics.map(c => {
          const def = defsById.get(c.id);
          return def ? { ...c, open: def.open, startTime: def.startTime, endTime: def.endTime, patientCount: def.patientCount, provider: def.provider } : c;
        });
      }
      // Pass the global task baseline so weeks without __tasks fall back to the
      // global list (migration path) rather than the current week's per-week tasks.
      const applied = applySlotMap(baseClinics, originalTaskDefsRef.current ?? g.additionalTasks, map);
      return { ...g, ...applied };
    });
    setPostedSnapshots(prev => ({ ...prev, [targetWeek]: snapValue2 }));
    if (hasAnyAssignment(map) && !(snapValue2 && sortedJSON(stripClinicConfig(map)) === sortedJSON(stripClinicConfig(snapValue2.snapshot ?? {})))) {
      setDirtyWeeks(prev => new Set([...prev, targetWeek]));
    }
  }, [currentWeek, globalData]);

  const weekIsEmpty = useCallback(() => {
    if (!globalData) return true;
    // Only check rendered slots — inactive FD slots hold stale data and must be invisible.
    const allSlotPersonIds = globalData.clinics.flatMap(c =>
      getRenderedSlotEntries(c).map(([, sv]) => getSlotPersonId(sv))
    );
    const allTasks = globalData.additionalTasks.map(t => t.assignedPersonId);
    return [...allSlotPersonIds, ...allTasks].every(v => v == null);
  }, [globalData]);

  const copyFromTwoWeeksAgo = useCallback(async () => {
    if (!globalData) return null;
    const monday = mondayOfWeek(currentWeek);
    monday.setUTCDate(monday.getUTCDate() - 14);
    const prevWeek = isoWeek(monday);

    const prevResult = await loadWeekSlotMapDB(prevWeek);
    let prevMap;
    if (prevResult.status === 'ok') {
      prevMap = prevResult.data;
    } else if (prevResult.status === 'empty') {
      prevMap = readLocalWeekSlotMap(prevWeek);
    } else {
      return null; // load error — do nothing
    }
    if (!prevMap) return null;

    // Strip __clinicConfig and __tasks from the source: copy assignments only.
    // The current week keeps its own clinic config and task list, not two-weeks-ago's.
    const { __clinicConfig: _srcCC, __tasks: _srcTasks, ...prevAssignments } = prevMap;
    // Merge: current week's clinic config + two-weeks-ago assignments
    const mergedMap = { ...extractSlotMap(globalData.clinics, globalData.additionalTasks), ...prevAssignments };
    const result = await doSaveWeek(currentWeek, mergedMap);
    if (result === 'error') return null;
    setGlobalData(g => {
      // Apply only assignments — no __clinicConfig in prevAssignments so clinic config unchanged
      const applied = applySlotMap(g.clinics, g.additionalTasks, prevAssignments);
      return { ...g, ...applied };
    });
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
    return mondayOfWeek(prevWeek);
  }, [currentWeek, globalData, doSaveWeek]);

  // ─── Week import (from backup file) ────────
  // Saves the provided slotMap to Supabase for the target week,
  // then navigates to that week so the restored data is visible.
  const importWeekData = useCallback(async (weekStr, slotMap) => {
    // Save imported map to Supabase first
    const result = await doSaveWeek(weekStr, slotMap);
    if (result !== 'ok') return false;

    if (weekStr === currentWeek) {
      // Already viewing this week — apply to local state immediately
      setGlobalData(g => {
        if (!g) return g;
        const applied = applySlotMap(g.clinics, g.additionalTasks, slotMap);
        return { ...g, ...applied };
      });
    } else {
      // Viewing a different week — save it first, then switch
      if (globalData) {
        const currentMap = extractSlotMap(globalData.clinics, globalData.additionalTasks);
        await doSaveWeek(currentWeek, currentMap);
      }
      setCurrentWeek(weekStr);
      setGlobalData(g => {
        if (!g) return g;
        const applied = applySlotMap(g.clinics, g.additionalTasks, slotMap);
        return { ...g, ...applied };
      });
    }
    setDirtyWeeks(prev => new Set([...prev, weekStr]));
    return true;
  }, [currentWeek, globalData, doSaveWeek]);

  const clearWeek = useCallback(async () => {
    if (!globalData) return;
    sessionScheduleChangedRef.current = true;
    // Delete the week row entirely — a cleared week must have zero leftover data in Supabase.
    // On next load the init() path will see status:'empty' and seed a fresh blank map.
    // Save a blank map (slots cleared, __tasks: []) so the DB row reflects the cleared
    // state immediately — other managers see a blank week, not a deleted row.
    // Task instances are per-week; a cleared week has no tasks.
    const blankMap = blankSlotMap(globalData.clinics);
    const result = await doSaveWeek(currentWeek, blankMap);
    if (result === 'error') return;
    const clinics = globalData.clinics.map(c => ({
      ...c,
      slots: c.location === 'OBS' ? blankObsSlots() : blankStandardSlots(),
    }));
    setGlobalData(prev => ({ ...prev, clinics, additionalTasks: [] }));
    // A cleared week with a prior snapshot is now dirty (snapshot ≠ blank)
    if (postedSnapshots[currentWeek]) {
      setDirtyWeeks(prev => new Set([...prev, currentWeek]));
    }
  }, [currentWeek, globalData, postedSnapshots, doSaveWeek]);

  // ─── History helpers ─────────────────────────
  const MAX_HISTORY_WEEKS = 52;

  /** Append new history entries, prune to 52-week rolling window, persist. */
  const appendHistory = useCallback((newEntries) => {
    if (!newEntries.length) return;
    const cutoff = isoWeek(new Date(Date.now() - MAX_HISTORY_WEEKS * 7 * 24 * 60 * 60 * 1000));
    const pruned = [...historyRef.current, ...newEntries].filter(e => (e.weekStr ?? '') >= cutoff);
    historyRef.current = pruned;
    setPlacementHistory(pruned);
    savePlacementHistoryDB(pruned); // fire-and-forget
  }, []);

  // ─── Post week ────────────────────────────────
  // Writes a snapshot of the current live data to posted_schedules.
  // Returns { error, snapshot } — TopBar handles downloads and logging on success.
  const postWeek = useCallback(async (initials) => {
    if (!globalData) return { error: 'No data' };
    const slotMap = extractSlotMap(globalData.clinics, globalData.additionalTasks);
    const wk = weekKey(currentWeek);
    const { error, data: row } = await savePostedSnapshotDB(wk, slotMap, initials);
    if (error) {
      console.error('[Shiftcraft] Post failed:', error);
      return { error };
    }
    const newSnap = {
      id: row?.id,
      snapshot: slotMap,
      posted_at: row?.posted_at ?? new Date().toISOString(),
      posted_by: initials,
    };
    setPostedSnapshots(prev => ({ ...prev, [currentWeek]: newSnap }));
    setDirtyWeeks(prev => { const next = new Set(prev); next.delete(currentWeek); return next; });
    return { error: null, snapshot: slotMap };
  }, [globalData, currentWeek]);

  const dismissPattern = useCallback((key) => {
    setDismissedPatterns(prev => {
      const next = [...new Set([...prev, key])];
      saveDismissedPatternsDB(next);
      return next;
    });
  }, []);

  const undismissPattern = useCallback((key) => {
    setDismissedPatterns(prev => {
      const next = prev.filter(k => k !== key);
      saveDismissedPatternsDB(next);
      return next;
    });
  }, []);

  // ─── Clinic mutations ───────────────────────
  // Update the global baseline (originalClinicDefsRef) for a clinic.
  // Call this from Setup context so that provider/time edits persist to the global record.
  // Do NOT call this from the board — board edits are per-week only.
  const updateClinicBaseline = useCallback((clinicId, changes) => {
    if (!originalClinicDefsRef.current) return;
    const BASELINE_FIELDS = new Set(['open', 'startTime', 'endTime', 'patientCount', 'provider']);
    const baselineChanges = Object.fromEntries(
      Object.entries(changes).filter(([k]) => BASELINE_FIELDS.has(k))
    );
    if (!Object.keys(baselineChanges).length) return;
    originalClinicDefsRef.current = originalClinicDefsRef.current.map(d =>
      d.id === clinicId ? { ...d, ...baselineChanges } : d
    );
  }, []);

  const updateClinic = useCallback(async (clinicId, changes) => {
    if (!globalData) return;
    const prevData = globalData;
    const prev = globalData.clinics.find(c => c.id === clinicId);

    // When provider changes and the FD mode switches (split ↔ single), migrate the
    // assigned person to the new active slot so they don't silently disappear.
    //   split  = openingFrontDesk + closingFrontDesk  (Dr. A all days; Dr. R Mon/Fri)
    //   single = frontDesk                             (everyone else)
    let resolvedChanges = changes;
    if (prev && 'provider' in changes) {
      const oldActiveFD = getActiveFDSlots(prev);
      const newActiveFD = getActiveFDSlots({ ...prev, ...changes });
      const oldIsSplit  = oldActiveFD.includes('openingFrontDesk');
      const newIsSplit  = newActiveFD.includes('openingFrontDesk');
      if (oldIsSplit !== newIsSplit) {
        const slots = { ...(prev.slots ?? {}) };
        if (oldIsSplit && !newIsSplit) {
          // Split → single: prefer the closingFrontDesk person, fall back to openingFrontDesk
          const pid = getSlotPersonId(slots.closingFrontDesk) ?? getSlotPersonId(slots.openingFrontDesk);
          slots.frontDesk        = pid ?? null;
          slots.openingFrontDesk = null;
          slots.closingFrontDesk = null;
        } else {
          // Single → split: put frontDesk person into closingFrontDesk (longer shift, more like a full-day FD)
          const pid = getSlotPersonId(slots.frontDesk);
          slots.closingFrontDesk = pid ?? null;
          slots.frontDesk        = null;
        }
        resolvedChanges = { ...changes, slots };
      }
    }

    const clinics = globalData.clinics.map(c => c.id === clinicId ? { ...c, ...resolvedChanges } : c);
    const map = extractSlotMap(clinics, globalData.additionalTasks);
    setGlobalData(p => ({ ...p, clinics }));
    // Log open/close toggles
    if (prev && 'open' in changes && changes.open !== prev.open) {
      const action = changes.open
        ? `Clinic opened: ${prev.provider} @ ${prev.location} on ${prev.day}`
        : `Clinic closed: ${prev.provider} @ ${prev.location} on ${prev.day}`;
      setChangelog(log => [{ timestamp: Date.now(), action, personName: '', day: prev.day, detail: '', initials: managerInitials ?? undefined }, ...log].slice(0, 500));
    }
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(p => new Set([...p, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  const assignSlot = useCallback(async (clinicId, slotType, personId) => {
    if (!globalData) return;

    const targetClinic = globalData.clinics.find(c => c.id === clinicId);
    if (!targetClinic) return;
    const isObsAssignment = targetClinic.location?.toLowerCase() === 'obs';

    // Hard block: absent persons cannot be manually assigned
    if (personId && targetClinic) {
      const _person = globalData.people.find(p => p.id === personId);
      const monday = mondayOfWeek(currentWeek);
      const pKey = (_person?.name ?? '').trim().toLowerCase();
      const slotTimes = slotEffectiveRange(slotType, targetClinic);
      if (getBlockingAbsence(pKey, targetClinic.day, monday, absences, slotTimes.start, slotTimes.end)) return;
    }

    // Guard: block writes to inactive FD slots (e.g. plain frontDesk on Dr. R Mon/Fri).
    // The popover only renders active slots, so this should never trigger normally —
    // it catches any code path that bypasses the popover (drag-and-drop, etc.).
    if (!isObsAssignment) {
      const ALL_FD = new Set(['openingFrontDesk', 'closingFrontDesk', 'frontDesk']);
      const activeFD = new Set(getActiveFDSlots(targetClinic));
      if (ALL_FD.has(slotType) && !activeFD.has(slotType)) {
        console.error(
          `[Shiftcraft] assignSlot: BLOCKED write to inactive FD slot "${slotType}" ` +
          `on ${targetClinic.provider} ${targetClinic.day}. Active: ${[...activeFD].join(', ')}`
        );
        return;
      }
    }

    let clinics = globalData.clinics;
    const logEntries = [];
    const person = personId ? globalData.people.find(p => p.id === personId) : null;

    // OBS precedence: when assigning someone TO an OBS slot, auto-remove any existing
    // same-day non-OBS assignments for that person and write a changelog entry.
    // Uses name-based canonical identity — checks all same-name records, not just this ID.
    if (isObsAssignment && personId) {
      const personName = person?.name?.trim().toLowerCase() ?? '';
      const samePersonIds = new Set(
        (globalData.people ?? [])
          .filter(q => q.name.trim().toLowerCase() === personName)
          .map(q => q.id)
      );
      clinics = clinics.map(c => {
        if (c.location?.toLowerCase() === 'obs') return c; // keep OBS clinics as-is
        if (c.day !== targetClinic.day || !c.open) return c;
        // Remove any same-name record from every slot in same-day non-OBS clinics
        const newSlots = { ...c.slots };
        let changed = false;
        const FD_SLOTS = new Set(['frontDesk', 'openingFrontDesk', 'closingFrontDesk']);
        for (const [st, sv] of Object.entries(newSlots)) {
          if (FD_SLOTS.has(st)) continue; // never auto-remove front desk via OBS precedence
          if (!samePersonIds.has(getSlotPersonId(sv))) continue;
          if (typeof sv === 'object' && sv !== null) {
            newSlots[st] = { ...sv, personId: null };
          } else {
            newSlots[st] = null;
          }
          changed = true;
          logEntries.push({
            timestamp: Date.now(),
            action: `Removed ${person?.name ?? personId} from ${st} @ ${c.location} — OBS precedence`,
            personName: person?.name ?? '—',
            day: c.day,
            detail: '',
          });
        }
        return changed ? { ...c, slots: newSlots } : c;
      });
    }

    // Apply the intended assignment
    clinics = clinics.map(c => {
      if (c.id !== clinicId) return c;
      const existing = c.slots[slotType];
      const times = (existing && typeof existing === 'object')
        ? { start: existing.start, end: existing.end }
        : { start: null, end: null };
      return { ...c, slots: { ...c.slots, [slotType]: { personId: personId ?? null, ...times } } };
    });

    const map = extractSlotMap(clinics, globalData.additionalTasks);
    const prevData = globalData;
    setGlobalData(prev => ({ ...prev, clinics }));

    // Log auto-removals first, then the actual assignment
    const mainAction = personId
      ? `${person?.name} assigned to ${slotType} @ ${targetClinic.location} (${targetClinic.provider}) on ${targetClinic.day}`
      : `Slot removed: ${slotType} @ ${targetClinic.location} (${targetClinic.provider}) on ${targetClinic.day}`;
    const allEntries = [
      ...logEntries.map(e => ({ ...e, initials: e.initials ?? managerInitials ?? undefined })),
      { timestamp: Date.now(), action: mainAction, personName: person?.name ?? '—', day: targetClinic.day, detail: '', initials: managerInitials ?? undefined },
    ];
    setChangelog(log => [...allEntries, ...log].slice(0, 500));

    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));

    // Record history entry for manual slot assignments (not for removals).
    if (personId && targetClinic) {
      const existingSlotVal = targetClinic.slots[slotType];
      const previousPersonId = getSlotPersonId(existingSlotVal);
      const source = previousPersonId && previousPersonId !== personId ? 'manual-edit' : 'manual-add';
      const loc = (targetClinic.location ?? '').toLowerCase().replace(/\s+/g, '_');
      appendHistory([{
        personName:      person?.name ?? personId,
        day:             targetClinic.day,
        location:        loc,
        slotType,
        weekStr:         currentWeek,
        source,
        managerInitials: managerInitials ?? null,
        createdAt:       new Date().toISOString(),
      }]);
    }
  }, [currentWeek, globalData, doSaveWeek, managerInitials, appendHistory, absences]);

  const updateSlotTime = useCallback(async (clinicId, slotType, start, end) => {
    if (!globalData) return;
    const prevData = globalData;
    const clinic = globalData.clinics.find(c => c.id === clinicId);
    const clinics = globalData.clinics.map(c => {
      if (c.id !== clinicId) return c;
      const existing = c.slots[slotType];
      const personId = (existing && typeof existing === 'object')
        ? existing.personId
        : (typeof existing === 'string' ? existing : null);
      return { ...c, slots: { ...c.slots, [slotType]: { personId, start, end } } };
    });
    const map = extractSlotMap(clinics, globalData.additionalTasks);
    setGlobalData(prev => ({ ...prev, clinics }));
    if (clinic) {
      const slotLabel = SLOT_DISPLAY_LABELS[slotType] ?? slotType;
      const endStr = end === 'close' ? 'Close' : end != null ? minutesToTime(end) : '?';
      const action = `${slotLabel} time set @ ${clinic.location} (${clinic.provider}) on ${clinic.day}: ${start != null ? minutesToTime(start) : '?'} – ${endStr}`;
      setChangelog(log => [{ timestamp: Date.now(), action, personName: '', day: clinic.day, detail: '', initials: managerInitials ?? undefined }, ...log].slice(0, 500));
    }
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  const assignTask = useCallback(async (taskId, personId) => {
    if (!globalData) return;

    // Hard block: absent persons cannot be manually assigned
    if (personId) {
      const task = globalData.additionalTasks.find(t => t.id === taskId);
      const person = globalData.people.find(p => p.id === personId);
      if (task) {
        const monday = mondayOfWeek(currentWeek);
        const pKey = (person?.name ?? '').trim().toLowerCase();
        const tStart = (task.start != null && task.start !== 'close') ? task.start : null;
        const tEnd   = (task.end   != null && task.end   !== 'close') ? task.end   : null;
        if (getBlockingAbsence(pKey, task.day, monday, absences, tStart, tEnd)) return;
      }
    }

    const prevData = globalData;
    const additionalTasks = globalData.additionalTasks.map(t =>
      t.id === taskId ? { ...t, assignedPersonId: personId } : t
    );
    const map = extractSlotMap(globalData.clinics, additionalTasks);
    setGlobalData(prev => ({ ...prev, additionalTasks }));

    const task = additionalTasks.find(t => t.id === taskId);
    const person = personId ? globalData.people.find(p => p.id === personId) : null;
    if (task) {
      const action = personId
        ? `${person?.name} assigned to ${task.label}${task.locationTag ? ` (${task.locationTag})` : ''} on ${task.day}`
        : `${task.label} unassigned on ${task.day}`;
      setChangelog(log => [{
        timestamp: Date.now(), action,
        personName: person?.name ?? '—', day: task.day, detail: '',
        initials: managerInitials ?? undefined,
      }, ...log].slice(0, 500));
    }

    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials, absences]);

  const addTask = useCallback(async (task) => {
    if (!globalData) return;
    const prevData = globalData;
    const additionalTasks = [...(globalData.additionalTasks ?? []), task];
    const map = extractSlotMap(globalData.clinics, additionalTasks);
    setGlobalData(prev => ({ ...prev, additionalTasks }));
    const endStr = task.end === 'close' ? 'Close' : task.end != null ? minutesToTime(task.end) : null;
    const timeStr = task.start != null && endStr ? ` ${minutesToTime(task.start)} – ${endStr}` : '';
    const action = `Task created: ${task.label}${task.locationTag ? ` @ ${task.locationTag}` : ''} on ${task.day}${timeStr}`;
    setChangelog(log => [{ timestamp: Date.now(), action, personName: '', day: task.day, detail: '', initials: managerInitials ?? undefined }, ...log].slice(0, 500));
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  const removeTask = useCallback(async (taskId) => {
    if (!globalData) return;
    const prevData = globalData;
    const task = globalData.additionalTasks.find(t => t.id === taskId);
    const additionalTasks = (globalData.additionalTasks ?? []).filter(t => t.id !== taskId);
    const map = extractSlotMap(globalData.clinics, additionalTasks);
    setGlobalData(prev => ({ ...prev, additionalTasks }));
    if (task) {
      const action = `Task removed: ${task.label}${task.locationTag ? ` @ ${task.locationTag}` : ''} on ${task.day}`;
      setChangelog(log => [{ timestamp: Date.now(), action, personName: '', day: task.day, detail: '', initials: managerInitials ?? undefined }, ...log].slice(0, 500));
    }
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  const updateTaskTime = useCallback(async (taskId, start, end) => {
    if (!globalData) return;
    const prevData = globalData;
    const task = globalData.additionalTasks.find(t => t.id === taskId);
    const additionalTasks = (globalData.additionalTasks ?? []).map(t =>
      t.id === taskId ? { ...t, start, end } : t
    );
    const map = extractSlotMap(globalData.clinics, additionalTasks);
    setGlobalData(prev => ({ ...prev, additionalTasks }));
    if (task) {
      const endStr = end === 'close' ? 'Close' : end != null ? minutesToTime(end) : '?';
      const timeStr = start != null ? `${minutesToTime(start)} – ${endStr}` : '';
      const action = `Task time updated: ${task.label}${task.locationTag ? ` @ ${task.locationTag}` : ''} on ${task.day}${timeStr ? ' → ' + timeStr : ''}`;
      setChangelog(log => [{ timestamp: Date.now(), action, personName: '', day: task.day, detail: '', initials: managerInitials ?? undefined }, ...log].slice(0, 500));
    }
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  const updateTask = useCallback(async (taskId, changes) => {
    if (!globalData) return;
    const prevData = globalData;
    const prev = globalData.additionalTasks.find(t => t.id === taskId);
    const additionalTasks = globalData.additionalTasks.map(t =>
      t.id === taskId ? { ...t, ...changes } : t
    );
    const map = extractSlotMap(globalData.clinics, additionalTasks);
    setGlobalData(g => ({ ...g, additionalTasks }));
    const updated = { ...prev, ...changes };
    // Log content changes (label / location / time)
    const changed = [];
    if (changes.label != null && changes.label !== prev?.label) changed.push(`renamed to "${changes.label}"`);
    if ('locationTag' in changes && changes.locationTag !== prev?.locationTag) changed.push(`location → ${changes.locationTag || 'none'}`);
    if (('start' in changes || 'end' in changes) && !('assignedPersonId' in changes)) {
      const s = updated.start; const e = updated.end;
      const endStr = e === 'close' ? 'Close' : e != null ? minutesToTime(e) : '?';
      if (s != null) changed.push(`time → ${minutesToTime(s)} – ${endStr}`);
    }
    if (changed.length > 0) {
      setChangelog(log => [{
        timestamp: Date.now(),
        action: `Task edited: ${prev?.label || 'task'} on ${updated.day} (${changed.join(', ')})`,
        personName: '', day: updated.day, detail: '',
        initials: managerInitials ?? undefined,
      }, ...log].slice(0, 500));
    }
    // Log assignment changes
    if ('assignedPersonId' in changes && changes.assignedPersonId !== prev?.assignedPersonId) {
      const person = changes.assignedPersonId
        ? globalData.people.find(p => p.id === changes.assignedPersonId)
        : null;
      const action = changes.assignedPersonId
        ? `${person?.name} assigned to ${updated.label}${updated.locationTag ? ` (${updated.locationTag})` : ''} on ${updated.day}`
        : `${updated.label} unassigned on ${updated.day}`;
      setChangelog(log => [{
        timestamp: Date.now(), action,
        personName: person?.name ?? '—', day: updated.day, detail: '',
        initials: managerInitials ?? undefined,
      }, ...log].slice(0, 500));
    }
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek, managerInitials]);

  // ─── Person mutations ───────────────────────
  const updatePerson = useCallback((personId, changes) => {
    setGlobalData(prev => ({
      ...prev,
      people: prev.people.map(p => p.id === personId ? { ...p, ...changes } : p),
    }));
  }, []);

  // Force-writes the current in-memory globalData to Supabase, bypassing the stale-session
  // timestamp guard.  The staff-preservation guard still runs so DB-only staff are kept.
  // Use this to recover when another session corrupted the DB with stale people data.
  const forceSyncToDb = useCallback(async () => {
    if (!globalData) return;
    setSaveStatus('saving');
    const { error, savedAt } = await saveScheduleDB(
      toDefinitionData(globalData, originalClinicDefsRef.current, originalTaskDefsRef.current),
      // Pass null for loadedAt → bypass the timestamp stale guard entirely
    );
    if (error) {
      setSaveStatus('error');
    } else {
      if (savedAt) scheduleLoadedAtRef.current = savedAt;
      setSaveStatus('saved');
      clearTimeout(saveStatusTimerRef.current);
      saveStatusTimerRef.current = setTimeout(() => setSaveStatus('idle'), 3000);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalData]);

  const addPerson = useCallback((person) => {
    setGlobalData(prev => ({ ...prev, people: [...prev.people, person] }));
  }, []);

  const reorderPeople = useCallback((newOrder) => {
    setGlobalData(prev => ({ ...prev, people: newOrder }));
  }, []);

  const applyBulkAssignments = useCallback(async (assignments, { clearFirst = false } = {}) => {
    if (!globalData) return;
    let clinics = globalData.clinics;
    if (clearFirst) {
      clinics = clinics.map(c =>
        c.open
          ? { ...c, slots: c.location === 'OBS' ? blankObsSlots() : blankStandardSlots() }
          : c
      );
    }
    for (const { clinicId, slot, personId } of assignments) {
      const targetClinic = clinics.find(c => c.id === clinicId);
      if (targetClinic) {
        const isObsClinic = targetClinic.location?.toLowerCase() === 'obs';
        const isObsSlot   = OBS_SLOT_TYPES.includes(slot);
        if (isObsClinic && !isObsSlot) {
          console.error(`[Shiftcraft] applyBulkAssignments: BLOCKED writing non-OBS slot "${slot}" to OBS clinic "${clinicId}". This is a bug in the solver or adapter.`);
          continue;
        }
        if (!isObsClinic && isObsSlot) {
          console.error(`[Shiftcraft] applyBulkAssignments: BLOCKED writing OBS slot "${slot}" to regular clinic "${clinicId}". This is a bug in the solver or adapter.`);
          continue;
        }
      }
      clinics = clinics.map(c => {
        if (c.id !== clinicId) return c;
        let newSlotVal;
        if (slot === 'middle' || slot === 'training' || slot === 'training2' || slot === 'scribe') {
          const existing = c.slots[slot];
          const times = (existing && typeof existing === 'object')
            ? { start: existing.start, end: existing.end }
            : { start: null, end: null };
          newSlotVal = { personId, ...times };
        } else {
          newSlotVal = personId;
        }
        return { ...c, slots: { ...c.slots, [slot]: newSlotVal } };
      });
    }
    const map = extractSlotMap(clinics, globalData.additionalTasks);
    const prevData = globalData;
    setGlobalData(prev => ({ ...prev, clinics }));
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));

    // Record generated assignments in history for pattern learning.
    const clinicById  = new Map(globalData.clinics.map(c => [c.id, c]));
    const personById  = new Map((globalData.people ?? []).map(p => [p.id, p]));
    const histEntries = assignments
      .filter(a => a.personId)
      .map(a => {
        const clinic  = clinicById.get(a.clinicId);
        const person  = personById.get(a.personId);
        if (!clinic || !person) return null;
        const loc = (clinic.location ?? '').toLowerCase().replace(/\s+/g, '_');
        return {
          personName:      person.name,
          day:             clinic.day,
          location:        loc,
          slotType:        a.slot,
          weekStr:         currentWeek,
          source:          'generated',
          managerInitials: null,
          createdAt:       new Date().toISOString(),
        };
      })
      .filter(Boolean);
    appendHistory(histEntries);
  }, [currentWeek, globalData, doSaveWeek, appendHistory]);

  const restoreClinicSlots = useCallback(async (slotSnapshot) => {
    if (!globalData) return;
    const prevData = globalData;
    const clinics = globalData.clinics.map(c => ({
      ...c,
      slots: slotSnapshot[c.id] ?? c.slots,
    }));
    const map = extractSlotMap(clinics, globalData.additionalTasks);
    setGlobalData(prev => ({ ...prev, clinics }));
    const result = await doSaveWeek(currentWeek, map);
    if (result === 'error') { setGlobalData(prevData); return; }
    setDirtyWeeks(prev => new Set([...prev, currentWeek]));
  }, [currentWeek, globalData, doSaveWeek]);

  const deletePerson = useCallback((personId) => {
    // Best-effort: clear this person from all Supabase week rows
    (async () => {
      try {
        const { data: rows } = await supabase
          .from('schedule_data')
          .select('key, value')
          .like('key', 'shiftcraft_week_%');
        if (rows) {
          for (const row of rows) {
            const map = row.value;
            let changed = false;
            for (const slotKey of Object.keys(map)) {
              const val = map[slotKey];
              if (val === personId) {
                map[slotKey] = null; changed = true;
              } else if (val && typeof val === 'object') {
                for (const slot of Object.keys(val)) {
                  const sv = val[slot];
                  if (sv === personId) {
                    val[slot] = null; changed = true;
                  } else if (sv && typeof sv === 'object' && sv.personId === personId) {
                    val[slot] = { ...sv, personId: null }; changed = true;
                  }
                }
              }
            }
            if (changed) saveWeekSlotMapDB(row.key.replace('shiftcraft_week_', ''), map);
          }
        }
      } catch { /* ignore */ }
    })();

    setGlobalData(prev => {
      const clinics = prev.clinics.map(c => ({
        ...c,
        slots: Object.fromEntries(
          Object.entries(c.slots).map(([k, v]) => {
            if (v === personId) return [k, null];
            if (v && typeof v === 'object' && v.personId === personId) return [k, { ...v, personId: null }];
            return [k, v];
          })
        ),
      }));
      const additionalTasks = (prev.additionalTasks ?? []).map(t =>
        t.assignedPersonId === personId ? { ...t, assignedPersonId: null } : t
      );
      return {
        ...prev,
        people: prev.people.filter(p => p.id !== personId),
        clinics,
        additionalTasks,
      };
    });
  }, []);

  // ─── Clinic/location mutations ──────────────
  const addClinic = useCallback((clinic) => {
    setGlobalData(prev => {
      // Allow multiple clinics at the same location:day (shadow clinics for alternating providers).
      // Only block exact id duplicates.
      if (prev.clinics.some(c => c.id === clinic.id)) {
        console.warn(`[addClinic] Blocked duplicate clinic id: ${clinic.id}`);
        return prev;
      }
      // Track the new clinic's initial config as the per-week baseline so that
      // future per-week mutations on this clinic (open/times/patientCount) are
      // correctly restored to these values before writing to the global record.
      if (originalClinicDefsRef.current) {
        originalClinicDefsRef.current = [
          ...originalClinicDefsRef.current,
          { id: clinic.id, open: clinic.open, startTime: clinic.startTime, endTime: clinic.endTime, patientCount: clinic.patientCount, provider: clinic.provider },
        ];
      }
      // Flag the auto-save to fire unconditionally — even if a Realtime echo lands
      // in the same render batch and sets scheduleFromRemoteRef, the clinic add must persist.
      clinicStructureChangedRef.current = true;
      return { ...prev, clinics: [...prev.clinics, clinic] };
    });
  }, []);

  const removeClinic = useCallback((clinicId) => {
    // Keep the ref in sync so it does not grow stale entries.
    if (originalClinicDefsRef.current) {
      originalClinicDefsRef.current = originalClinicDefsRef.current.filter(d => d.id !== clinicId);
    }
    // Flag the auto-save to fire unconditionally so the deletion persists.
    clinicStructureChangedRef.current = true;
    setGlobalData(prev => {
      const newClinics = prev.clinics.filter(c => c.id !== clinicId);
      return { ...prev, clinics: newClinics };
    });
  }, []);

  const addLocation = useCallback((loc) => {
    setGlobalData(prev => ({ ...prev, locations: [...prev.locations, loc] }));
  }, []);

  const removeLocation = useCallback((loc) => {
    setGlobalData(prev => ({ ...prev, locations: prev.locations.filter(l => l !== loc) }));
  }, []);

  // ─── Changelog mutations ────────────────────
  const clearChangelog = useCallback(() => {
    setChangelog([]);
    saveChangelogDB([]);
  }, []);

  const data = globalData;

  // ─── Derived: history scores for solver tiebreaking ──
  const historyScores = useMemo(() => computeHistoryScores(placementHistory), [placementHistory]);

  // ─── Materialize research assignments for current week ──
  // Research records for dates that fall in the current week become Additional Task
  // objects so they appear on the board, in WeekRows, and count toward hours.
  // They are NOT added to data.additionalTasks (which feeds the slot map) — they
  // live in effectiveAdditionalTasks alongside manual tasks.
  const materializedResearch = useMemo(() => {
    if (!researchAssignments.length || !globalData) return [];
    const monday = mondayOfWeek(currentWeek);
    const DAYS_LIST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const result = [];
    for (const ra of researchAssignments) {
      let dayName = null;
      for (let i = 0; i < 5; i++) {
        const d = new Date(monday);
        d.setUTCDate(monday.getUTCDate() + i);
        if (d.toISOString().slice(0, 10) === ra.date) {
          dayName = DAYS_LIST[i];
          break;
        }
      }
      if (!dayName) continue;
      const person = (globalData.people ?? []).find(p =>
        p.name.trim().toLowerCase() === (ra.person_name ?? '').trim().toLowerCase()
      );
      result.push({
        id: `research:${ra.id}`,
        label: 'Research',
        day: dayName,
        locationTag: null,
        assignedPersonId: person?.id ?? null,
        isLocationSpecific: false,
        start: ra.start_min ?? null,
        end: ra.end_min ?? null,
        _isResearch: true,
        _researchId: ra.id,
        _note: ra.note ?? null,
      });
    }
    return result;
  }, [researchAssignments, globalData, currentWeek]);

  // effectiveAdditionalTasks = manual tasks + materialized research for current week.
  // Use this everywhere display/hours matter. Do NOT use it in slot eligibility checks
  // (SlotPopover, UnassignedStaff) — research does not block clinic slots.
  const effectiveAdditionalTasks = useMemo(
    () => [...(globalData?.additionalTasks ?? []), ...materializedResearch],
    [globalData, materializedResearch],
  );

  // ─── Week label ─────────────────────────────
  const weekMonday = mondayOfWeek(currentWeek);
  const weekLabel = weekMonday.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', timeZone: 'UTC',
  });

  const postedSnapshot = postedSnapshots[currentWeek] ?? null;

  const isDirty = useMemo(() => {
    if (!globalData) return false;
    const snap = postedSnapshots[currentWeek];
    if (snap === undefined) return false; // still loading
    const liveMap = extractSlotMap(globalData.clinics, globalData.additionalTasks);
    if (snap === null) {
      // Never posted — dirty only if the week has assignments worth posting
      return hasAnyAssignment(liveMap);
    }
    // Strip __clinicConfig before comparing — clinic config changes are not schedule assignments
    return sortedJSON(stripClinicConfig(liveMap)) !== sortedJSON(stripClinicConfig(snap.snapshot ?? {}));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalData, currentWeek, postedSnapshots]);

  // What the board renders: live data for managers, snapshot-applied data for staff.
  // null = staff view, week never posted → show "not yet posted" placeholder.
  const boardClinics = useMemo(() => {
    if (!globalData) return null;
    if (isAdmin) return globalData.clinics;
    const snap = postedSnapshots[currentWeek];
    if (snap == null) return null; // undefined (loading) or null (never posted)
    return applySlotMap(globalData.clinics, globalData.additionalTasks, snap.snapshot).clinics;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, globalData, currentWeek, postedSnapshots]);

  const doctorOffClinicIds = useMemo(() => {
    if (!globalData || !absences.length) return new Set();
    const monday = mondayOfWeek(currentWeek);
    const DAYS_LIST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const doctorOffDays = new Map(); // providerName → Set<dayName>
    for (const absence of absences) {
      if (absence.type !== 'DoctorOff') continue;
      const doctorName = absence.person_name;
      for (let i = 0; i < 5; i++) {
        const date = new Date(monday);
        date.setUTCDate(monday.getUTCDate() + i);
        const dateStr = date.toISOString().slice(0, 10);
        if (absence.start_date <= dateStr && absence.end_date >= dateStr) {
          if (!doctorOffDays.has(doctorName)) doctorOffDays.set(doctorName, new Set());
          doctorOffDays.get(doctorName).add(DAYS_LIST[i]);
        }
      }
    }
    if (!doctorOffDays.size) return new Set();
    const ids = new Set();
    for (const clinic of getBoardClinics(globalData.clinics)) {
      if (!clinic.open) continue;
      const offDays = doctorOffDays.get(clinic.provider);
      if (offDays?.has(clinic.day)) ids.add(clinic.id);
    }
    return ids;
  }, [absences, globalData, currentWeek]);

  // ─── Holiday closure enforcement ──────────────────────────────────────────────
  const holidayClosedClinicIds = useMemo(() => {
    if (!globalData) return new Set();
    const monday = mondayOfWeek(currentWeek);
    const year = monday.getUTCFullYear();
    const federalHolidays = [
      ...getFederalHolidays(year - 1),
      ...getFederalHolidays(year),
      ...getFederalHolidays(year + 1),
    ];
    const closureMap = buildClosureMap(federalHolidays, calendarOverrides ?? []);
    const DAYS_LIST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const weekDateMap = {};
    for (let i = 0; i < 5; i++) {
      const d = new Date(monday);
      d.setUTCDate(monday.getUTCDate() + i);
      weekDateMap[DAYS_LIST[i]] = d.toISOString().slice(0, 10);
    }
    const { closedClinicIds } = computeClinicHolidaySets(closureMap, getBoardClinics(globalData.clinics), weekDateMap);
    return closedClinicIds;
  }, [calendarOverrides, globalData, currentWeek]);

  // ─── Holiday-worked tag (clinics open on a partial-holiday date) ──────────────
  const holidayWorkedMap = useMemo(() => {
    if (!globalData) return new Map();
    const monday = mondayOfWeek(currentWeek);
    const year = monday.getUTCFullYear();
    const federalHolidays = [
      ...getFederalHolidays(year - 1),
      ...getFederalHolidays(year),
      ...getFederalHolidays(year + 1),
    ];
    const closureMap = buildClosureMap(federalHolidays, calendarOverrides ?? []);
    const DAYS_LIST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const weekDateMap = {};
    for (let i = 0; i < 5; i++) {
      const d = new Date(monday);
      d.setUTCDate(monday.getUTCDate() + i);
      weekDateMap[DAYS_LIST[i]] = d.toISOString().slice(0, 10);
    }
    const { workedHolidayMap } = computeClinicHolidaySets(closureMap, getBoardClinics(globalData.clinics), weekDateMap);
    return workedHolidayMap;
  }, [calendarOverrides, globalData, currentWeek]);

  // ─── Triage board ─────────────────────────────
  const [triageData, setTriageData] = useState(null);

  useEffect(() => {
    if (!currentWeek) return;
    loadTriageWeekDB(currentWeek).then(result => {
      setTriageData(result.status === 'ok' ? result.data : null);
    });
  }, [currentWeek]);

  const saveTriageWeekFn = useCallback(async (payload) => {
    setTriageData(payload);
    const { error } = await saveTriageWeekDB(currentWeek, payload);
    if (error) console.error('[Shiftcraft] Save triage error:', error);
    return { error };
  }, [currentWeek]);

  const dismissSaveError = useCallback(() => {
    if (saveStatus === 'error') {
      clearTimeout(saveStatusTimerRef.current);
      setSaveStatus('idle');
    }
  }, [saveStatus]);

  return (
    <AppContext.Provider value={{
      data,
      isLoading,
      loadError,
      saveStatus,
      dismissSaveError,
      lastSaved,
      isAdmin, setIsAdmin,
      managerInitials, setManagerInitials,
      theme, setTheme,
      currentWeek, weekLabel, weekMonday,
      navigateWeek, jumpToWeek, weekIsEmpty, copyFromTwoWeeksAgo, clearWeek, importWeekData,
      updateClinic, updateClinicBaseline, assignSlot, updateSlotTime,
      assignTask, addTask, removeTask, updateTask, updateTaskTime,
      updatePerson, addPerson, deletePerson, reorderPeople, forceSyncToDb,
      applyBulkAssignments, restoreClinicSlots,
      addClinic, removeClinic, addLocation, removeLocation,
      changelog, clearChangelog, addLog,
      placementHistory, dismissedPatterns, historyScores,
      dismissPattern, undismissPattern,
      presentManagers, focusedSlots, trackSlotFocus, untrackSlotFocus, conflictToast, setConflictToast,
      absences, addAbsence, editAbsence, removeAbsence,
      calendarOverrides, addCalendarOverride, removeCalendarOverride,
      oncall, saveOncall, oncallOverrides, saveOncallOverride, deleteOncallOverride,
      onCallThisWeek: getOnCallPerson(currentWeek, oncall),
      isDirty, postedSnapshot, dirtyWeeks, boardClinics, postWeek,
      sessionScheduleChangedRef,
      doctorOffClinicIds,
      holidayClosedClinicIds,
      holidayWorkedMap,
      researchAssignments, researchTableReady,
      addResearchAssignment, editResearchAssignment, removeResearchAssignment,
      effectiveAdditionalTasks,
      triageData, saveTriageWeek: saveTriageWeekFn,
    }}>
      {children}
    </AppContext.Provider>
  );
}

export const useApp = () => useContext(AppContext);
