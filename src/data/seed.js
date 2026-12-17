export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
export const ROLES = ['Scribe', 'Opener', 'Middle', 'Closing', 'Training', 'Pre-Op/PACU', 'Sterile Processing', 'Circulator', 'Scrub Tech'];
export const SLOT_TYPES = ['openingFrontDesk', 'closingFrontDesk', 'frontDesk', 'scribe', 'scribe2', 'opener', 'opener2', 'closing', 'closing2', 'middle', 'training', 'training2'];

export const SLOT_DISPLAY_LABELS = {
  openingFrontDesk: 'Open FD',
  closingFrontDesk: 'Close FD',
  frontDesk: 'Front Desk',
  scribe: 'Scribe',
  scribe2: 'Scribe #2',
  opener: 'Opener',
  opener2: 'Opener #2',
  closing: 'Closing',
  closing2: 'Closing #2',
  middle: 'Middle',
  training: 'Training',
  training2: 'Training',
  preop: 'Pre-Op/PACU',
  preop2: 'Pre-Op/PACU',
  sterile: 'Sterile Processing',
  circulator: 'Circulator',
  scrub: 'Scrub Tech',
};
export const OBS_SLOT_TYPES = ['preop', 'preop2', 'sterile', 'circulator', 'scrub'];
export const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'PRN'];
export const SKILLS = ['Workup', 'Treatments', 'FAs', 'Autoclave & Closing'];
export const ADMIN_SKILLS = ['Triage', 'Front Desk', 'Surgery Scheduling'];
export const ACCOMMODATION_TYPES = [
  'extended_lunch',
  'early_leave',
  'no_half_days',
  'no_back_to_back_locations',
  'late_start',
];
export const EARLY_LEAVE_REASONS = ['school', 'childcare', 'medical', 'personal'];

/**
 * Standing per-clinic tasks — shown as checkboxes on applicable clinic cards (manager view).
 * Checkbox existence is a standing feature (every week); checked state + assignee is per-week only.
 * provider filter: if set, only matches clinics with that provider.
 */
export const STANDING_CLINIC_TASKS = [
  { label: 'Inventory',      location: 'Phoenix',    day: 'Mon' },
  { label: 'Inventory',      location: 'Estrella',   day: 'Mon' },
  { label: 'Imaging Upload', location: 'Estrella',   day: 'Mon' },
  { label: 'Inventory',      location: 'Chandler',   day: 'Mon' },
  { label: 'Imaging Upload', location: 'Phoenix',    day: 'Tue', provider: 'Dr. B' },
  { label: 'Inventory',      location: 'Scottsdale', day: 'Fri' },
];

export function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

export function minutesToTime(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hour = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${hour}${m > 0 ? ':' + String(m).padStart(2, '0') : ''} ${ampm}`;
}

export function minutesToTimeInput(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
export function timeInputToMinutes(str) {
  if (!str) return null;
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}
// Extract personId from any slot value (handles both string and new object form)
export function getSlotPersonId(slotVal) {
  if (!slotVal) return null;
  if (typeof slotVal === 'object') return slotVal.personId ?? null;
  return slotVal;
}
// Get { start, end } from a variable slot value
export function getSlotTimeObj(slotVal) {
  if (!slotVal || typeof slotVal !== 'object') return { start: null, end: null };
  return { start: slotVal.start ?? null, end: slotVal.end ?? null };
}
// Format variable slot time for display. Returns null if not set.
// null start = "Open" semantic (start of clinic); null+null = unset (returns null).
export function formatVariableSlotTime(slotVal) {
  if (!slotVal || typeof slotVal !== 'object') return null;
  const { start, end } = slotVal;
  if (start == null && end == null) return null;
  const startStr = start != null ? minutesToTime(start) : 'Open';
  const endStr = end === 'close' ? 'Close' : end != null ? minutesToTime(end) : '?';
  return `${startStr} – ${endStr}`;
}

export function accommodationLabel(acc) {
  switch (acc.type) {
    case 'extended_lunch':
      return `Extended lunch ${acc.day} ${minutesToTime(acc.start)}–${minutesToTime(acc.end)}`;
    case 'early_leave':
      return `Leave by ${minutesToTime(acc.endTime)} on ${acc.day === '*' ? 'all days' : acc.day} (${acc.reason})`;
    case 'no_half_days':
      return `No half days at ${acc.locationId}`;
    case 'no_back_to_back_locations':
      return 'No back-to-back locations same day';
    case 'late_start':
      return `Late start ${acc.day} at ${minutesToTime(acc.startTime)} (${acc.reason})`;
    default:
      return acc.type;
  }
}

export function getSlotTimeLabel(clinic, slotType) {
  const { startTime, endTime } = clinic;
  switch (slotType) {
    case 'scribe':           return null;
    case 'openingFrontDesk':
    case 'opener':
    case 'opener2':          return `Open – ${minutesToTime(Math.min(1020, endTime))}`;
    case 'closingFrontDesk':
    case 'closing':
    case 'closing2':         return `${minutesToTime(Math.max(540, startTime))} – ~Close`;
    case 'frontDesk':        return null; // shows via time editor row
    default:                 return null;
  }
}

export function getSlotLabel(slotType, location) {
  const label = SLOT_DISPLAY_LABELS[slotType] ?? (slotType.charAt(0).toUpperCase() + slotType.slice(1));
  return `${label} @ ${location}`;
}

export function formatOpenerTimeDisplay(clinic, slotVal) {
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  // Display "Open" for null start OR for stored literal openTime (migration compat — pre-fix rows
  // may hold clinic.startTime-15 as a literal; normalised to null on next save).
  const openTime = clinic ? (clinic.startTime - 15) : null;
  const startIsOpen = obj.start == null || (openTime != null && obj.start === openTime);
  const startStr = startIsOpen ? 'Open' : minutesToTime(obj.start);
  const endStr   = (obj.end == null || obj.end === 'close') ? 'Close' : minutesToTime(obj.end);
  return `${startStr} – ${endStr}`;
}

// Opening Front Desk: defaults Open → 3:30 PM
// clinic is optional; when provided, stored literal openTime is also displayed as 'Open' (migration compat)
export function formatOpeningFDTimeDisplay(slotVal, clinic) {
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  const openTime = clinic ? (clinic.startTime - 15) : null;
  const startIsOpen = obj.start == null || (openTime != null && obj.start === openTime);
  const startStr = startIsOpen ? 'Open' : minutesToTime(obj.start);
  const endStr   = obj.end === 'close' ? 'Close' : obj.end != null ? minutesToTime(obj.end) : '3:30 PM';
  return `${startStr} – ${endStr}`;
}

// Closing Front Desk overlay (plain text): defaults 10:30 AM → Close
export function formatClosingFDOverlayDisplay(slotVal) {
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  const startStr = obj.start != null ? minutesToTime(obj.start) : '10:30 AM';
  return `${startStr} – Close`;
}

// Plain-text closing display for overlays/text contexts (no ~, no JSX)
export function formatClosingOverlayDisplay(slotVal, clinic) {
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  const startStr = obj.start != null ? minutesToTime(obj.start) : minutesToTime(Math.max(540, clinic?.startTime ?? 540));
  const endStr = (obj.end != null && obj.end !== 'close') ? minutesToTime(obj.end) : 'Close';
  return `${startStr} – ${endStr}`;
}

export function formatScribeTimeDisplay(slotVal) {
  if (!slotVal || typeof slotVal !== 'object') return null; // null/null = use default labels
  const { start, end } = slotVal;
  if (start == null && end == null) return null; // show nothing (clinic card) or default label (overlay)
  const startStr = start != null ? minutesToTime(start) : '1st Patient';
  const endStr = end != null ? minutesToTime(end) : 'Close';
  return `${startStr} – ${endStr}`;
}

export function formatTaskTime(task) {
  if (!task || task.start == null) return null;
  const endStr = task.end === 'close' ? 'Close' : task.end != null ? minutesToTime(task.end) : '?';
  return `${minutesToTime(task.start)} – ${endStr}`;
}

export function lunchDeduct(h) {
  if (h < 5) return h;
  if (h <= 9) return h - 0.5;
  return h - 1;
}

function rawSlotHours(clinic, slotType) {
  const { startTime, endTime } = clinic;
  switch (slotType) {
    case 'openingFrontDesk': {
      const sv = clinic.slots?.openingFrontDesk;
      const obj = (sv && typeof sv === 'object') ? sv : {};
      const s = obj.start != null ? obj.start : (startTime - 30); // 30 min early arrival
      const e = obj.end   != null ? obj.end   : 930;              // ends 3:30 PM (no post buffer)
      return (e - s) / 60;
    }
    case 'closingFrontDesk': {
      const sv = clinic.slots?.closingFrontDesk;
      const obj = (sv && typeof sv === 'object') ? sv : {};
      const s = obj.start != null ? obj.start : 630;              // default 10:30 AM
      const e = obj.end   != null ? obj.end   : (endTime + 90);  // 1.5h post-clinic buffer
      return (e - s) / 60;
    }
    case 'frontDesk': {
      const sv = clinic.slots?.frontDesk;
      const obj = (sv && typeof sv === 'object') ? sv : {};
      const s = obj.start != null ? obj.start : (startTime - 30); // 30 min early arrival
      const e = obj.end   != null ? obj.end   : (endTime + 90);  // 1.5h post-clinic buffer
      return (e - s) / 60;
    }
    case 'scribe':
    case 'scribe2': {
      const sv = clinic.slots?.[slotType];
      const scriberStart = (sv && typeof sv === 'object') ? (sv.start ?? null) : null;
      const scriberEnd = (sv && typeof sv === 'object') ? (sv.end ?? null) : null;
      const startMin = scriberStart ?? startTime;
      const endMin = scriberEnd ?? (endTime + 75);
      return (endMin - startMin) / 60;
    }
    case 'opener': {
      const sv = clinic.slots?.opener;
      const obj = (sv && typeof sv === 'object') ? sv : {};
      const s = obj.start != null ? obj.start : (startTime - 15);
      // null/close both mean "Close" (end of clinic + 1h buffer)
      const e = (obj.end == null || obj.end === 'close') ? (endTime + 60) : obj.end;
      return (e - s) / 60;
    }
    case 'closing': {
      const sv = clinic.slots?.closing;
      const obj = (sv && typeof sv === 'object') ? sv : {};
      const s = obj.start != null ? obj.start : Math.max(540, startTime);
      // 'close' sentinel means "clinic end + 75 min buffer" (same as null default)
      const e = (obj.end == null || obj.end === 'close') ? (endTime + 75) : obj.end;
      return (e - s) / 60;
    }
    case 'middle': {
      const sv = clinic.slots?.middle;
      if (!sv || typeof sv !== 'object' || sv.start == null || sv.end == null) return 0;
      // close = end of clinic + 1h buffer (same convention as opener)
      const endMin = sv.end === 'close' ? (endTime + 60) : sv.end;
      return (endMin - sv.start) / 60;
    }
    case 'training': {
      const sv = clinic.slots?.training;
      if (!sv || typeof sv !== 'object' || sv.start == null || sv.end == null) return 0;
      const endMin = sv.end === 'close' ? (endTime + 60) : sv.end;
      return (endMin - sv.start) / 60;
    }
    case 'preop':
    case 'preop2':
    case 'sterile':
    case 'circulator':
    case 'scrub': {
      const sv = clinic.slots?.[slotType];
      const obj = (sv && typeof sv === 'object') ? sv : {};
      if (obj.start != null && obj.end != null) {
        return (obj.end - obj.start) / 60;
      }
      const provider = clinic.provider ?? '';
      if (provider.includes('Dr. R')) {
        return (endTime + 120 - (startTime - 60)) / 60;
      } else if (provider.includes('Dr. A')) {
        return (endTime + 60 - (startTime - 60)) / 60;
      }
      return 0;
    }
    default: return 0;
  }
}

export function calcSlotHours(clinic, slotType) {
  return lunchDeduct(rawSlotHours(clinic, slotType));
}

/**
 * Returns the FD slot keys actually rendered on the board card for this clinic.
 * Dr. R Mon/Fri + Dr. A (all days) → openingFrontDesk + closingFrontDesk; all others → frontDesk.
 * Used by the overlay, hours bar, and AI generation so they all agree on which
 * slots are visible — any other FD slot on the same clinic object is hidden data.
 */
export function getActiveFDSlots(clinic) {
  if (!clinic) return [];
  const useSplitFD = (clinic.provider === 'Dr. R' && (clinic.day === 'Mon' || clinic.day === 'Fri'))
    || (clinic.provider === 'Dr. A' && clinic.location !== 'Chandler');
  return useSplitFD ? ['openingFrontDesk', 'closingFrontDesk'] : ['frontDesk'];
}

const ALL_FD_SLOT_KEYS = new Set(['openingFrontDesk', 'closingFrontDesk', 'frontDesk']);

/**
 * Canonical slot iterator — returns [slotType, slotVal] pairs for ONLY the slots
 * the board card renders for a given clinic:
 *   OBS clinics  → only the four OBS slot types
 *   Regular      → all non-FD slots + only the active FD slot(s) per getActiveFDSlots()
 *
 * Use this everywhere assignment visibility matters. Never iterate Object.entries(c.slots)
 * directly in assignment-detection logic — inactive FD slots hold stale data and must
 * be invisible to all eligibility, conflict, and hours calculations.
 */
export function getRenderedSlotEntries(clinic) {
  if (!clinic) return [];
  const isObs = clinic.location?.toLowerCase() === 'obs';
  if (isObs) {
    return Object.entries(clinic.slots ?? {}).filter(([k]) => OBS_SLOT_TYPES.includes(k));
  }
  const activeFD = new Set(getActiveFDSlots(clinic));
  // opener2/closing2/scribe2 only active on Scottsdale Friday clinics
  const isScottsdaleFri = clinic.location === 'Scottsdale' && clinic.day === 'Fri';
  return Object.entries(clinic.slots ?? {}).filter(([k]) => {
    if (k === 'opener2' || k === 'closing2' || k === 'scribe2') return isScottsdaleFri;
    return !ALL_FD_SLOT_KEYS.has(k) || activeFD.has(k);
  });
}

/**
 * Returns the subset of clinics the board renders.
 * Rules:
 *   - The first clinic per (location, day) always appears (primary slot).
 *   - Additional clinics at the same location+day (shadow clinics) appear
 *     only when they are open for the week — this lets managers open a
 *     second session (e.g. Dr. A Chandler PM alongside Dr. R Chandler AM)
 *     on specific weeks without any permanent structural change.
 *   - Closed shadow clinics remain hidden.
 */
export function getBoardClinics(clinics) {
  const firstByKey = new Map();
  for (const c of clinics) {
    const key = `${c.location}:${c.day}`;
    if (!firstByKey.has(key)) firstByKey.set(key, c);
  }
  return clinics.filter(c => {
    const key = `${c.location}:${c.day}`;
    return firstByKey.get(key) === c || c.open; // primary always shows; shadow only when open
  });
}

/**
 * Single source of truth for "is this physical person assigned on this day?"
 *
 * Reads ONLY from getBoardClinics() — never from raw clinics — so shadow/duplicate
 * clinic records that the board doesn't render cannot produce phantom conflicts.
 *
 * Identity is name-based: all records with the same display name (trim+lowercase)
 * are the same physical person regardless of linkedPersonId.
 *
 * @param nameKey   person.name.trim().toLowerCase()
 * @param day       'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri'
 * @param people    all person records
 * @param clinics   raw data.clinics (getBoardClinics applied internally)
 * @returns         Array of { clinicId, slotType, clinic, personId, isObs }
 */
export function getAssignmentsForPerson(nameKey, day, people, clinics) {
  const samePersonIds = new Set(
    people
      .filter(q => q.name.trim().toLowerCase() === nameKey)
      .map(q => q.id)
  );

  const results = [];
  for (const c of getBoardClinics(clinics)) {
    if (c.day !== day || !c.open) continue;
    const isObs = c.location?.toLowerCase() === 'obs';
    // Use getRenderedSlotEntries so inactive FD slots (e.g. plain frontDesk on Dr. R Mon/Fri)
    // are never scanned — stale assignments in hidden slots must be invisible to eligibility checks.
    for (const [slotType, slotVal] of getRenderedSlotEntries(c)) {
      const pid = getSlotPersonId(slotVal);
      if (pid && samePersonIds.has(pid)) {
        results.push({ clinicId: c.id, slotType, clinic: c, personId: pid, isObs });
      }
    }
  }
  return results;
}

/**
 * Role buffer defaults — THE single source of truth for time-range buffers.
 * Given a clinic's base start/end times and a provider name (for OBS),
 * returns the default { start, end } range a person in that role occupies.
 *
 * Used by BOTH:
 *   • slotEffectiveRange()  (UI conflict detection, hours display)
 *   • solver.js effectiveRange()  (generation conflict detection, hours scoring)
 *
 * Buffers:
 *   scribe / closing          : [start,      end + 75]
 *   opener                    : [start − 15, end + 60]
 *   openingFrontDesk          : [start − 30, 3:30 PM ]  (no post buffer)
 *   closingFrontDesk          : [10:30 AM,   end + 90]
 *   frontDesk                 : [start − 30, end + 90]  (both buffers)
 *   OBS Dr. R                 : [start − 60, end + 120]
 *   OBS Dr. A                 : [start − 60, end +  60]
 *   OBS other / blank         : [start,      end     ]  (zero — surfaces as warning)
 *   all other roles           : [start,      end     ]
 */
export function roleBufferRange(roleId, baseStart, baseEnd, providerName = '') {
  switch (roleId) {
    case 'scribe':
    case 'scribe2':          return { start: baseStart,               end: baseEnd + 75 };
    case 'closing':
    case 'closing2':         return { start: Math.max(540, baseStart), end: baseEnd + 75 };
    case 'opener':
    case 'opener2':          return { start: baseStart - 15,          end: baseEnd + 60 };
    case 'openingFrontDesk': return { start: baseStart - 30,          end: 930 };
    case 'closingFrontDesk': return { start: 630,                     end: baseEnd + 90 };
    case 'frontDesk':        return { start: baseStart - 30,          end: baseEnd + 90 };
    case 'preop': case 'preop2': case 'sterile': case 'circulator': case 'scrub': {
      const p = providerName ?? '';
      if (p.includes('Dr. R')) return { start: baseStart - 60, end: baseEnd + 120 };
      if (p.includes('Dr. A')) return { start: baseStart - 60, end: baseEnd +  60 };
      return { start: baseStart, end: baseEnd };
    }
    default: return { start: baseStart, end: baseEnd };
  }
}

/**
 * Effective time range for a slot at a clinic.
 * Applies per-slot custom start/end overrides first; falls back to roleBufferRange defaults.
 * 'close' string end = clinic end + 1h (same buffer as opener default).
 * opener null end = 'close' semantic (migration compat for pre-'close'-string saves).
 */
export function slotEffectiveRange(slot, clinic) {
  const sv          = clinic.slots?.[slot];
  const cs          = (sv && typeof sv === 'object') ? (sv.start ?? null) : null;
  const ce          = (sv && typeof sv === 'object') ? (sv.end   ?? null) : null;
  const clinicStart = clinic.startTime ?? 0;
  const clinicEnd   = clinic.endTime   ?? 0;
  const defaults    = roleBufferRange(slot, clinicStart, clinicEnd, clinic.provider ?? '');

  const start = cs ?? defaults.start;

  // End: per-slot override with 'close' semantic, then role default.
  let end;
  if (slot === 'opener' || slot === 'opener2') {
    // null end = 'close' semantic for opener (old saves stored null; new saves store 'close')
    end = (ce == null || ce === 'close') ? defaults.end : ce;
  } else if (ce === 'close') {
    // 'close' on middle/training/frontDesk = clinic end + 1h
    end = clinicEnd + 60;
  } else {
    end = ce ?? defaults.end;
  }

  return { start, end };
}

/**
 * True if two time ranges overlap (strict — touching boundaries do NOT overlap).
 * Intentional: allows split-day clinics where AM end === PM start.
 */
export function rangesOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}

export function calcPersonWeeklyHours(personId, clinics, additionalTasks) {
  let total = 0;
  for (const clinic of clinics) {
    if (!clinic.open) continue;
    // getRenderedSlotEntries filters out inactive FD slots and non-OBS keys on OBS clinics,
    // so stale assignments in hidden slots never inflate the hours ring.
    for (const [slotType, slotVal] of getRenderedSlotEntries(clinic)) {
      if (getSlotPersonId(slotVal) === personId) {
        const h = calcSlotHours(clinic, slotType);
        if (isFinite(h)) total += h;
      }
    }
  }
  for (const task of (additionalTasks ?? [])) {
    if (task.assignedPersonId !== personId) continue;
    if (task.start == null || task.end == null) continue;
    let endMin;
    if (task.end === 'close') {
      const dayClinics = clinics.filter(c => c.day === task.day && c.open);
      endMin = dayClinics.length > 0 ? Math.max(...dayClinics.map(c => c.endTime)) : null;
      if (endMin == null) continue;
    } else {
      endMin = task.end;
    }
    total += (endMin - task.start) / 60;
  }
  return Math.round(total * 100) / 100;
}

/** Migrate old Person shape to new shape */
export function migratePerson(p) {
  // Migrate lockedTo: string|null → array; array entries may be strings or {provider,slot} objects
  let lockedTo = p.lockedTo ?? [];
  if (typeof lockedTo === 'string') lockedTo = lockedTo ? [lockedTo] : [];
  return {
    id: p.id,
    name: p.name,
    color: p.color,
    employmentType: p.employmentType ?? 'Full-time',
    grade: p.grade ?? null,
    staffType: p.staffType ?? null,
    roles: p.roles ?? [],
    skills: p.skills ?? [],
    clearedLocations: p.clearedLocations ?? p.locations ?? [],
    preferredLocations: p.preferredLocations ?? p.preferences?.preferredLocations ?? [],
    lockedTo,
    daysOff: p.daysOff ?? p.preferences?.daysOff ?? [],
    availabilityWindows: p.availabilityWindows ?? {},
    accommodations: p.accommodations ?? [],
    targetHours: p.targetHours ?? 40,
    ...(p.shiftStart != null ? { shiftStart: p.shiftStart } : {}),
    ...(p.shiftEnd   != null ? { shiftEnd:   p.shiftEnd   } : {}),
    ...(p.linkedPersonId != null ? { linkedPersonId: p.linkedPersonId } : {}),
  };
}

export function getSeedData() {
  const people = [
    {
      id: 'john', name: 'John', color: '#2563eb', employmentType: 'Full-time',
      grade: null, roles: ['Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: ['Dr. R'], daysOff: ['Tue', 'Wed'],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'jc', name: 'JC', color: '#16a34a', employmentType: 'Full-time',
      grade: null, roles: ['Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: ['Dr. A'], daysOff: ['Mon', 'Wed'],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'nikole', name: 'Nikole', color: '#0891b2', employmentType: 'Full-time',
      grade: null, roles: ['Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'yadi', name: 'Yadi', color: '#db2777', employmentType: 'Full-time',
      // roles: ['Opener'] only — Scribe removed so she can't be picked up as free-candidacy scribe
      // at other clinics. MUST_PAIR with slot:'scribe' places her at Dr. B regardless of roles array.
      grade: null, roles: ['Opener'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [{ provider: 'Dr. B', slot: 'scribe' }], daysOff: [],
      availabilityWindows: {
        Mon: { startNotBefore: null, endNoLater: 990 },
        Wed: { startNotBefore: null, endNoLater: 990 },
        Thu: { startNotBefore: null, endNoLater: 870 },
        Fri: { startNotBefore: null, endNoLater: 990 },
      },
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'martha', name: 'Martha', color: '#9333ea', employmentType: 'Part-time',
      grade: null, roles: ['Opener'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [
        { type: 'early_leave', day: '*', endTime: 930, reason: 'personal' },
      ],
      targetHours: 24,
    },
    {
      id: 'alondra', name: 'Alondra', color: '#ea580c', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing', 'Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'jaron', name: 'Jaron', color: '#65a30d', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'jocelyn', name: 'Jocelyn', color: '#0d9488', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'itzel', name: 'Itzel', color: '#c026d3', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'katina', name: 'Katina', color: '#0284c7', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing', 'Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
    {
      id: 'lizbeth', name: 'Lizbeth', color: '#7c3aed', employmentType: 'Full-time',
      grade: null, roles: ['Opener', 'Middle', 'Closing', 'Scribe'], skills: [], clearedLocations: [], preferredLocations: [],
      lockedTo: [], daysOff: [],
      availabilityWindows: {},
      accommodations: [],
      targetHours: 40,
    },
  ];

  const locations = ['Phoenix', 'Chandler', 'Estrella', 'Scottsdale', 'OBS'];
  const providers = [
    { name: 'Dr. R', requiredSlots: ['scribe', 'opener', 'closing'], conditionalSlots: [{ slot: 'middle', if: 'patientCount > 70' }] },
    { name: 'Dr. A', requiredSlots: ['scribe', 'opener', 'closing'], conditionalSlots: [{ slot: 'middle', if: 'patientCount > 70' }] },
    { name: 'Dr. S', requiredSlots: ['scribe', 'opener', 'closing'], conditionalSlots: [{ slot: 'middle', if: 'patientCount > 70' }] },
    { name: 'Dr. B', requiredSlots: ['scribe', 'opener'],            conditionalSlots: [{ slot: 'closing', if: 'patientCount > 17' }] },
  ];

  // Note: JC daysOff Mon,Wed and John daysOff Tue,Wed — seed reflects this
  // Yadi is locked to Dr. B (Skibell) as Scribe on all Dr. B Estrella clinics
  const clinics = [
    // Monday — JC off Mon, John assigned; Yadi scribes Dr. B @ Estrella
    { id: 'mon-phoenix-drr',    day: 'Mon', week: 'A', location: 'Phoenix',    provider: 'Dr. R', open: true, startTime: 480, endTime: 1020, patientCount: 45, slots: { scribe: 'john',   opener: null,      closing: 'jocelyn', middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'mon-chandler-dra',   day: 'Mon', week: 'A', location: 'Chandler',   provider: 'Dr. A', open: true, startTime: 480, endTime: 1020, patientCount: 30, slots: { scribe: null,     opener: 'martha',  closing: 'jaron',   middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'mon-estrella-drb',   day: 'Mon', week: 'A', location: 'Estrella',   provider: 'Dr. B', open: true, startTime: 480, endTime:  990, patientCount: 18, slots: { scribe: 'yadi',   opener: null,      closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    // Tuesday — John off Tue; Yadi scribes Dr. B @ Estrella
    { id: 'tue-scottsdale-drr', day: 'Tue', week: 'A', location: 'Scottsdale', provider: 'Dr. R', open: true, startTime: 480, endTime: 1020, patientCount: 55, slots: { scribe: null,     opener: 'alondra', closing: 'itzel',   middle: { personId: 'katina', start: null, end: null }, training: { personId: null, start: null, end: null } } },
    { id: 'tue-estrella-drs',   day: 'Tue', week: 'A', location: 'Estrella',   provider: 'Dr. S', open: true, startTime: 540, endTime: 1080, patientCount: 20, slots: { scribe: 'nikole', opener: 'lizbeth', closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'tue-estrella-drb',   day: 'Tue', week: 'A', location: 'Estrella',   provider: 'Dr. B', open: true, startTime: 480, endTime: 1020, patientCount: 22, slots: { scribe: 'yadi',   opener: null,      closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    // Wednesday — JC off Wed, John off Wed; Yadi scribes Dr. B @ Estrella
    { id: 'wed-phoenix-dra',    day: 'Wed', week: 'A', location: 'Phoenix',    provider: 'Dr. A', open: true, startTime: 480, endTime: 1020, patientCount: 35, slots: { scribe: null,     opener: 'jocelyn', closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'wed-estrella-drb',   day: 'Wed', week: 'A', location: 'Estrella',   provider: 'Dr. B', open: true, startTime: 480, endTime:  990, patientCount: 16, slots: { scribe: 'yadi',   opener: null,      closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    // Thursday
    { id: 'thu-scottsdale-drr', day: 'Thu', week: 'A', location: 'Scottsdale', provider: 'Dr. R', open: true, startTime: 480, endTime: 1020, patientCount: 52, slots: { scribe: 'john',   opener: 'katina',  closing: 'itzel',   middle: { personId: 'alondra', start: null, end: null }, training: { personId: null, start: null, end: null } } },
    { id: 'thu-phoenix-dra',    day: 'Thu', week: 'A', location: 'Phoenix',    provider: 'Dr. A', open: true, startTime: 480, endTime: 1020, patientCount: 42, slots: { scribe: 'jc',     opener: 'lizbeth', closing: 'jocelyn', middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    // Friday — Yadi scribes Dr. B @ Estrella
    { id: 'fri-estrella-drs',   day: 'Fri', week: 'A', location: 'Estrella',   provider: 'Dr. S', open: true, startTime: 540, endTime: 1080, patientCount: 15, slots: { scribe: 'nikole', opener: null,      closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'fri-estrella-drb',   day: 'Fri', week: 'A', location: 'Estrella',   provider: 'Dr. B', open: true, startTime: 480, endTime:  990, patientCount: 20, slots: { scribe: 'yadi',   opener: null,      closing: null,      middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    { id: 'fri-phoenix-drr',    day: 'Fri', week: 'A', location: 'Phoenix',    provider: 'Dr. R', open: true, startTime: 480, endTime: 1020, patientCount: 38, slots: { scribe: 'john',   opener: 'martha',  closing: 'jaron',   middle: { personId: null, start: null, end: null },     training: { personId: null, start: null, end: null } } },
    // OBS (Surgery Center)
    { id: 'thu-obs', day: 'Thu', week: 'A', location: 'OBS', provider: '', open: true, startTime: 480, endTime: 1020, patientCount: null, slots: { preop: { personId: null }, preop2: { personId: null }, sterile: { personId: null }, circulator: { personId: null }, scrub: { personId: null } } },
    { id: 'fri-obs', day: 'Fri', week: 'A', location: 'OBS', provider: '', open: true, startTime: 480, endTime: 1020, patientCount: null, slots: { preop: { personId: null }, preop2: { personId: null }, sterile: { personId: null }, circulator: { personId: null }, scrub: { personId: null } } },
  ];

  const additionalTasks = [];

  const taskTypes = ['Triage', 'See Matt/Jo', 'Imaging Upload', 'Research', 'Training'];

  return { people, clinics, locations, providers, additionalTasks, taskTypes };
}
