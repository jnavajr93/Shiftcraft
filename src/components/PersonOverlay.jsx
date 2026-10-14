import { useEffect, useState } from 'react';
import { X, AlertTriangle, PhoneCall } from 'lucide-react';
import { minutesToTime } from '../data/seed.js';
import { useApp, mondayOfWeek } from '../context/AppContext.jsx';
import { DAYS, calcPersonWeeklyHours, getBoardClinics, getSlotLabel, getSlotPersonId, getRenderedSlotEntries, formatVariableSlotTime, formatOpenerTimeDisplay, formatOpeningFDTimeDisplay, formatClosingOverlayDisplay, formatClosingFDOverlayDisplay, formatScribeTimeDisplay, formatTaskTime, OBS_SLOT_TYPES, slotEffectiveRange, lunchDeduct } from '../data/seed.js';
import ArcChart from './ArcChart.jsx';
import { getPersonNextBlock, formatBlockRange } from '../utils/oncall.js';

const ONCALL_COLOR = '#f59e0b';

function useIsMobile() {
  return window.matchMedia('(max-width: 640px)').matches;
}

// ── Triage role display labels (mirrors TriageBoard) ──────────────────────────
export const TRIAGE_ROLES = [
  { key: 'scanning',       label: 'Scanning / Sorting / Records' },
  { key: 'npCalls',        label: 'NP Calls' },
  { key: 'phreesia',       label: 'Phreesia' },
  { key: 'triageOverflow', label: 'Triage & Overflow' },
  { key: 'npAttachments',  label: 'NP Attachments' },
  // Lunch — new multi-person keys (no coverage)
  { key: 'lunch12',        label: '(Lunch 12PM)' },
  { key: 'lunch1',         label: '(Lunch 1PM)' },
  // Legacy keys — kept so old saved data still renders correctly
  { key: 'lunch12Lunch',   label: '(Lunch 12PM)' },
  { key: 'lunch1Lunch',    label: '(Lunch 1PM)' },
];

// Maps TriageBoard day keys ("Monday") to DAYS short form ("Mon")
export const TRIAGE_DAY_MAP = {
  Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri',
};

// Lunch role keys stay as individual lines; all others with the same shift time get merged.
const LUNCH_KEYS = new Set(['lunch12', 'lunch1', 'lunch12Lunch', 'lunch1Lunch']);

/**
 * Given an array of { key, label } triage assignments and a shared shiftLabel string,
 * returns display-ready { label, time } objects where non-lunch roles sharing the same
 * time are joined into one line ("NP Calls, Triage & Overflow · 8 AM – 5 PM").
 */
function groupTriageAssignments(assignments, shiftLabel) {
  const lunch    = assignments.filter(a => LUNCH_KEYS.has(a.key));
  const nonLunch = assignments.filter(a => !LUNCH_KEYS.has(a.key));

  const result = [];
  if (nonLunch.length > 0) {
    const labels = nonLunch.map(a => a.label);
    const combined = labels.length === 1
      ? labels[0]
      : labels.slice(0, -1).join(', ') + ' & ' + labels[labels.length - 1];
    result.push({ label: combined, time: shiftLabel });
  }
  lunch.forEach(a => result.push({ label: a.label, time: null }));
  return result;
}

/** Hours triage person works this week: days assigned × shift length. */
export function calcTriageWeeklyHours(person, triageData) {
  const personName = person.name;
  const shiftOverrides = triageData?._shifts?.[personName] ?? {};
  let totalMinutes = 0;
  for (const longDay of Object.keys(TRIAGE_DAY_MAP)) {
    const dayData = triageData?.[longDay] ?? {};
    const hasAssignment = TRIAGE_ROLES.some(r =>
      (dayData[r.key] ?? []).some(n => n.toLowerCase() === personName.toLowerCase())
    );
    if (!hasAssignment) continue;
    const override = shiftOverrides[longDay];
    const shiftStart = override?.start ?? person.shiftStart ?? null;
    const shiftEnd   = override?.end   ?? person.shiftEnd   ?? null;
    if (shiftStart != null && shiftEnd != null) {
      totalMinutes += (shiftEnd - shiftStart) - 60; // deduct 1h lunch
    }
  }
  return totalMinutes / 60;
}

// Includes legacy 'admin' key (old flat-array format) plus current admin1..admin6 slots.
// normalizeAdminDay() migrates 'admin'→admin1..4 for display, but raw DB rows may still
// use the old key — so we check both here.
const ADMIN_ALL_KEYS = ['surgeryScheduling', 'admin', 'admin1', 'admin2', 'admin3', 'admin4', 'admin5', 'admin6'];

/** Hours administrative (non-triage) person works this week from the Non-Clinical board.
 *  NOTE: TriageBoard stores _adminSchedule and _adminShifts with LONG day keys
 *  ('Monday', 'Tuesday', …) so we iterate TRIAGE_DAY_MAP keys here.
 *  All name comparisons use .trim().toLowerCase() to guard against whitespace mismatches. */
export function calcAdminWeeklyHours(person, triageData) {
  const personNameKey = person.name.trim().toLowerCase();
  const adminSchedule = triageData?._adminSchedule ?? {};
  // Find the matching shift-overrides key using trimmed case-insensitive compare
  // (guards against trailing-space mismatches between stored name and person.name)
  const adminShiftsAll = triageData?._adminShifts ?? {};
  const shiftKey = Object.keys(adminShiftsAll).find(k => k.trim().toLowerCase() === personNameKey);
  const adminShiftOverrides = shiftKey ? adminShiftsAll[shiftKey] : {};
  let totalMinutes = 0;
  for (const longDay of Object.keys(TRIAGE_DAY_MAP)) {
    const dayData = adminSchedule[longDay] ?? {};
    const hasAssignment = ADMIN_ALL_KEYS.some(key =>
      (dayData[key] ?? []).some(n => n.trim().toLowerCase() === personNameKey)
    );
    if (!hasAssignment) continue;
    const override = adminShiftOverrides[longDay];
    const shiftStart = override?.start ?? person.shiftStart ?? null;
    const shiftEnd   = override?.end   ?? person.shiftEnd   ?? null;
    if (shiftStart != null && shiftEnd != null) {
      totalMinutes += (shiftEnd - shiftStart) - 60; // deduct 1h lunch
    }
  }
  return totalMinutes / 60;
}

function TriageWeekRows({ person, triageData, monday }) {
  const personName = person.name;
  const shiftOverrides = triageData?._shifts?.[personName] ?? {};

  return (
    <div>
      {Object.entries(TRIAGE_DAY_MAP).map(([longDay, shortDay], dayIdx) => {
        let dateLabel = '';
        if (monday) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + dayIdx);
          dateLabel = ` ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        }
        const dayData = triageData?.[longDay] ?? {};
        const rawAssignments = TRIAGE_ROLES
          .filter(r => (dayData[r.key] ?? []).some(n => n.toLowerCase() === personName.toLowerCase()))
          .map(r => ({ key: r.key, label: r.label }));

        // Resolve shift: day override → person default → nothing
        const override = shiftOverrides[longDay];
        const shiftStart = override?.start ?? person.shiftStart ?? null;
        const shiftEnd   = override?.end   ?? person.shiftEnd   ?? null;
        const shiftLabel = shiftStart != null || shiftEnd != null
          ? `${shiftStart != null ? minutesToTime(shiftStart) : '?'} – ${shiftEnd != null ? minutesToTime(shiftEnd) : '?'}`
          : null;

        const assignments = groupTriageAssignments(rawAssignments, shiftLabel);

        return (
          <div key={longDay} className="day-schedule-row">
            <div className="day-schedule-label">{shortDay}{dateLabel}</div>
            {assignments.length > 0 ? (
              <div className="day-schedule-detail">
                {assignments.map((a, i) => (
                  <div key={i}>{a.label}{a.time ? ` · ${a.time}` : ''}</div>
                ))}
              </div>
            ) : (
              <div className="day-schedule-off">Off</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const LONG_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

/**
 * Combined week view for a person who appears in both triage and clinic roles.
 * Merges triage assignments + clinic assignments per day into one schedule.
 */
function CombinedWeekRows({ triagePerson, clinicPersonIds, triageData, clinics, additionalTasks, monday }) {
  const pidSet = new Set(clinicPersonIds);
  const personName = triagePerson.name;
  const shiftOverrides = triageData?._shifts?.[personName] ?? {};

  return (
    <div>
      {DAYS.map((shortDay, dayIdx) => {
        const longDay = LONG_DAYS[dayIdx];
        let dateLabel = '';
        if (monday) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + dayIdx);
          dateLabel = ` ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        }

        const assignments = [];

        // ── Triage assignments for this day ──
        const override = shiftOverrides[longDay];
        const shiftStart = override?.start ?? triagePerson.shiftStart ?? null;
        const shiftEnd   = override?.end   ?? triagePerson.shiftEnd   ?? null;
        const shiftLabel = shiftStart != null || shiftEnd != null
          ? `${shiftStart != null ? minutesToTime(shiftStart) : '?'} – ${shiftEnd != null ? minutesToTime(shiftEnd) : '?'}`
          : null;
        const dayData = triageData?.[longDay] ?? {};
        const rawTriage = TRIAGE_ROLES
          .filter(r => (dayData[r.key] ?? []).some(n => n.toLowerCase() === personName.toLowerCase()))
          .map(r => ({ key: r.key, label: r.label }));
        groupTriageAssignments(rawTriage, shiftLabel)
          .forEach(a => assignments.push({ label: a.label, time: a.time, sortKey: shiftStart ?? -Infinity }));

        // ── Clinic assignments for this day ──
        clinics
          .filter(c => c.day === shortDay && c.open)
          .forEach(c => {
            getRenderedSlotEntries(c).forEach(([slotType, slotVal]) => {
              const pid = getSlotPersonId(slotVal);
              if (!pidSet.has(pid)) return;
              let time;
              if (slotType === 'scribe' || slotType === 'scribe2') {
                time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
              } else if (slotType === 'opener' || slotType === 'opener2') {
                time = formatOpenerTimeDisplay(c, slotVal);
              } else if (slotType === 'openingFrontDesk') {
                time = formatOpeningFDTimeDisplay(slotVal, c);
              } else if (slotType === 'closing' || slotType === 'closing2') {
                time = formatClosingOverlayDisplay(slotVal, c);
              } else if (slotType === 'closingFrontDesk') {
                time = formatClosingFDOverlayDisplay(slotVal);
              } else if (slotType === 'frontDesk') {
                time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
              } else if (slotType === 'middle' || slotType === 'training' || slotType === 'training2') {
                time = formatVariableSlotTime(slotVal) ?? 'Time not set';
              } else if (OBS_SLOT_TYPES.includes(slotType)) {
                time = 'Open – Close';
              } else {
                time = '';
              }
              assignments.push({
                label: getSlotLabel(slotType === 'opener2' ? 'opener' : slotType === 'closing2' ? 'closing' : slotType === 'scribe2' ? 'scribe' : slotType === 'training2' ? 'training' : slotType, c.location) + (c.provider ? ` · ${c.provider}` : ''),
                time,
                sortKey: slotEffectiveRange(slotType, c).start,
              });
            });
          });

        // ── Additional tasks for this day ──
        (additionalTasks ?? [])
          .filter(t => t.day === shortDay && pidSet.has(t.assignedPersonId))
          .forEach(t => {
            const label = t.label === 'Med Transport'
              ? `Med Transport${t.locationTag ? ' → ' + t.locationTag : ''}`
              : `${t.label}${t.locationTag ? ' @ ' + t.locationTag : ''}`;
            assignments.push({ label, time: formatTaskTime(t) ?? null, sortKey: t.start ?? Infinity });
          });

        assignments.sort((a, b) => a.sortKey - b.sortKey);

        return (
          <div key={shortDay} className="day-schedule-row">
            <div className="day-schedule-label">{shortDay}{dateLabel}</div>
            {assignments.length > 0 ? (
              <div className="day-schedule-detail">
                {assignments.map((a, i) => (
                  <div key={i}>{a.label}{a.time ? ` · ${a.time}` : ''}</div>
                ))}
              </div>
            ) : (
              <div className="day-schedule-off">Off</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Fully unified week view for people who work across both the clinical AND non-clinical
 * boards (e.g. a tech who also covers triage or admin slots).
 * Merges clinic slot assignments + triage role assignments + admin schedule assignments
 * into a single per-day list — identical regardless of which tab opened the overlay.
 */
function FullWeekRows({ clinicPersonIds, triageRecord, adminRecord, triageData, clinics, additionalTasks, monday }) {
  const pidSet = new Set(clinicPersonIds);
  const triageName  = triageRecord?.name  ?? null;
  const adminNameKey = adminRecord?.name.trim().toLowerCase() ?? null;

  const trageShiftOverrides  = triageName  ? (triageData?._shifts?.[triageName] ?? {}) : {};
  const adminShiftsAll       = triageData?._adminShifts ?? {};
  const adminShiftKey        = adminNameKey
    ? Object.keys(adminShiftsAll).find(k => k.trim().toLowerCase() === adminNameKey)
    : null;
  const adminShiftOverrides  = adminShiftKey ? adminShiftsAll[adminShiftKey] : {};
  const adminSchedule        = triageData?._adminSchedule ?? {};

  return (
    <div>
      {DAYS.map((shortDay, dayIdx) => {
        const longDay = LONG_DAYS[dayIdx];
        let dateLabel = '';
        if (monday) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + dayIdx);
          dateLabel = ` ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        }

        const assignments = [];

        // ── Triage role assignments for this day ──
        if (triageName) {
          const override   = trageShiftOverrides[longDay];
          const shiftStart = override?.start ?? triageRecord.shiftStart ?? null;
          const shiftEnd   = override?.end   ?? triageRecord.shiftEnd   ?? null;
          const shiftLabel = shiftStart != null || shiftEnd != null
            ? `${shiftStart != null ? minutesToTime(shiftStart) : '?'} – ${shiftEnd != null ? minutesToTime(shiftEnd) : '?'}`
            : null;
          const dayData  = triageData?.[longDay] ?? {};
          const rawTriage = TRIAGE_ROLES
            .filter(r => (dayData[r.key] ?? []).some(n => n.toLowerCase() === triageName.toLowerCase()))
            .map(r => ({ key: r.key, label: r.label }));
          groupTriageAssignments(rawTriage, shiftLabel)
            .forEach(a => assignments.push({ label: a.label, time: a.time, sortKey: shiftStart ?? -Infinity }));
        }

        // ── Admin schedule assignments for this day ──
        if (adminNameKey) {
          const dayData = adminSchedule[longDay] ?? {};
          const matchedLabels = [...new Set(
            Object.entries(ADMIN_ROLE_LABELS)
              .filter(([key]) => (dayData[key] ?? []).some(n => n.trim().toLowerCase() === adminNameKey))
              .map(([, label]) => label)
          )];
          if (matchedLabels.length > 0) {
            const override   = adminShiftOverrides[longDay];
            const shiftStart = override?.start ?? adminRecord.shiftStart ?? null;
            const shiftEnd   = override?.end   ?? adminRecord.shiftEnd   ?? null;
            const shiftLabel = shiftStart != null && shiftEnd != null
              ? `${minutesToTime(shiftStart)} – ${minutesToTime(shiftEnd)}`
              : null;
            assignments.push({
              label: matchedLabels.join(', '),
              time: shiftLabel,
              sortKey: shiftStart ?? -Infinity,
            });
          }
        }

        // ── Clinic slot assignments for this day ──
        clinics
          .filter(c => c.day === shortDay && c.open)
          .forEach(c => {
            getRenderedSlotEntries(c).forEach(([slotType, slotVal]) => {
              const pid = getSlotPersonId(slotVal);
              if (!pidSet.has(pid)) return;
              let time;
              if (slotType === 'scribe' || slotType === 'scribe2') {
                time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
              } else if (slotType === 'opener' || slotType === 'opener2') {
                time = formatOpenerTimeDisplay(c, slotVal);
              } else if (slotType === 'openingFrontDesk') {
                time = formatOpeningFDTimeDisplay(slotVal, c);
              } else if (slotType === 'closing' || slotType === 'closing2') {
                time = formatClosingOverlayDisplay(slotVal, c);
              } else if (slotType === 'closingFrontDesk') {
                time = formatClosingFDOverlayDisplay(slotVal);
              } else if (slotType === 'frontDesk') {
                time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
              } else if (slotType === 'middle' || slotType === 'training' || slotType === 'training2') {
                time = formatVariableSlotTime(slotVal) ?? 'Time not set';
              } else if (OBS_SLOT_TYPES.includes(slotType)) {
                time = 'Open – Close';
              } else {
                time = '';
              }
              assignments.push({
                label: getSlotLabel(slotType === 'opener2' ? 'opener' : slotType === 'closing2' ? 'closing' : slotType === 'scribe2' ? 'scribe' : slotType === 'training2' ? 'training' : slotType, c.location) + (c.provider ? ` · ${c.provider}` : ''),
                time,
                sortKey: slotEffectiveRange(slotType, c).start,
              });
            });
          });

        // ── Additional tasks for this day ──
        (additionalTasks ?? [])
          .filter(t => t.day === shortDay && pidSet.has(t.assignedPersonId))
          .forEach(t => {
            const label = t.label === 'Med Transport'
              ? `Med Transport${t.locationTag ? ' → ' + t.locationTag : ''}`
              : `${t.label}${t.locationTag ? ' @ ' + t.locationTag : ''}`;
            assignments.push({ label, time: formatTaskTime(t) ?? null, sortKey: t.start ?? Infinity });
          });

        assignments.sort((a, b) => a.sortKey - b.sortKey);

        return (
          <div key={shortDay} className="day-schedule-row">
            <div className="day-schedule-label">{shortDay}{dateLabel}</div>
            {assignments.length > 0 ? (
              <div className="day-schedule-detail">
                {assignments.map((a, i) => (
                  <div key={i}>{a.label}{a.time ? ` · ${a.time}` : ''}</div>
                ))}
              </div>
            ) : (
              <div className="day-schedule-off">Off</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const ADMIN_ROLE_LABELS = {
  surgeryScheduling: 'Surgery Scheduling',
  admin: 'Admin',
  admin1: 'Admin', admin2: 'Admin', admin3: 'Admin',
  admin4: 'Admin', admin5: 'Admin', admin6: 'Admin',
};

/** Schedule rows for administrative (surgery scheduling / admin slot) people.
 *  _adminSchedule and _adminShifts use LONG day keys ('Monday', 'Tuesday', …).
 *  All name comparisons use .trim().toLowerCase() to guard against whitespace mismatches. */
function AdminWeekRows({ person, triageData, monday }) {
  const personNameKey = person.name.trim().toLowerCase();
  const adminSchedule = triageData?._adminSchedule ?? {};
  const adminShiftsAll = triageData?._adminShifts ?? {};
  const shiftKey = Object.keys(adminShiftsAll).find(k => k.trim().toLowerCase() === personNameKey);
  const adminShiftOverrides = shiftKey ? adminShiftsAll[shiftKey] : {};

  return (
    <div>
      {Object.entries(TRIAGE_DAY_MAP).map(([longDay, shortDay], dayIdx) => {
        let dateLabel = '';
        if (monday) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + dayIdx);
          dateLabel = ` ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        }
        const dayData = adminSchedule[longDay] ?? {};
        const matchedLabels = [...new Set(
          Object.entries(ADMIN_ROLE_LABELS)
            .filter(([key]) => (dayData[key] ?? []).some(n => n.trim().toLowerCase() === personNameKey))
            .map(([, label]) => label)
        )];

        const override = adminShiftOverrides[longDay];
        const shiftStart = override?.start ?? person.shiftStart ?? null;
        const shiftEnd   = override?.end   ?? person.shiftEnd   ?? null;
        const shiftLabel = shiftStart != null && shiftEnd != null
          ? `${minutesToTime(shiftStart)} – ${minutesToTime(shiftEnd)}`
          : shiftStart != null ? `From ${minutesToTime(shiftStart)}`
          : shiftEnd != null   ? `Until ${minutesToTime(shiftEnd)}`
          : null;

        return (
          <div key={longDay} className="day-schedule-row">
            <div className="day-schedule-label">{shortDay}{dateLabel}</div>
            {matchedLabels.length > 0 ? (
              <div className="day-schedule-detail">
                <div>{matchedLabels.join(', ')}{shiftLabel ? ` · ${shiftLabel}` : ''}</div>
              </div>
            ) : (
              <div className="day-schedule-off">Off</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function WeekRows({ personIds, clinics, additionalTasks, monday }) {
  const pidSet = new Set(personIds);
  return (
    <div>
      {DAYS.map((day, dayIdx) => {
        // Date for this day: Monday + dayIdx (safe across month boundaries)
        let dateLabel = '';
        if (monday) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + dayIdx);
          dateLabel = ` ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        }
        const assignments = [];
        clinics
          .filter(c => c.day === day && c.open)
          .forEach(c => {
            // getRenderedSlotEntries filters to board-visible slots only:
            // OBS clinics → 4 OBS types; regular → non-FD + active FD only.
            getRenderedSlotEntries(c).forEach(([slotType, slotVal]) => {
              const pid = getSlotPersonId(slotVal);
              if (pidSet.has(pid)) {
                let time;
                if (slotType === 'scribe') {
                  time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
                } else if (slotType === 'opener' || slotType === 'opener2') {
                  time = formatOpenerTimeDisplay(c, slotVal);
                } else if (slotType === 'openingFrontDesk') {
                  time = formatOpeningFDTimeDisplay(slotVal, c);
                } else if (slotType === 'closing' || slotType === 'closing2') {
                  time = formatClosingOverlayDisplay(slotVal, c);
                } else if (slotType === 'closingFrontDesk') {
                  time = formatClosingFDOverlayDisplay(slotVal);
                } else if (slotType === 'frontDesk') {
                  time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
                } else if (slotType === 'middle' || slotType === 'training' || slotType === 'training2') {
                  time = formatVariableSlotTime(slotVal) ?? 'Time not set';
                } else if (OBS_SLOT_TYPES.includes(slotType)) {
                  time = 'Open – Close';
                } else {
                  time = '';
                }
                const sortKey = slotEffectiveRange(slotType, c).start;
                assignments.push({
                  label: getSlotLabel(slotType === 'opener2' ? 'opener' : slotType === 'closing2' ? 'closing' : slotType === 'scribe2' ? 'scribe' : slotType === 'training2' ? 'training' : slotType, c.location) + (c.provider ? ` · ${c.provider}` : ''),
                  time,
                  sortKey,
                });
              }
            });
          });

        // Add task assignments for this day
        (additionalTasks ?? [])
          .filter(t => t.day === day && pidSet.has(t.assignedPersonId))
          .forEach(t => {
            // Med Transport uses arrow notation for the destination; other tasks use @ for location tags
            const label = t.label === 'Med Transport'
              ? `Med Transport${t.locationTag ? ' → ' + t.locationTag : ''}`
              : `${t.label}${t.locationTag ? ' @ ' + t.locationTag : ''}`;
            const time = formatTaskTime(t) ?? null;
            assignments.push({ label, time, sortKey: t.start ?? Infinity });
          });

        assignments.sort((a, b) => a.sortKey - b.sortKey);

        return (
          <div key={day} className="day-schedule-row">
            <div className="day-schedule-label">{day}{dateLabel}</div>
            {assignments.length > 0 ? (
              <div className="day-schedule-detail">
                {assignments.map((a, i) => (
                  <div key={i}>{a.label}{a.time ? ` · ${a.time}` : ''}</div>
                ))}
              </div>
            ) : (
              <div className="day-schedule-off">Off</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Cross-board hours: union of all time ranges per day across clinic + triage + admin sources.
 * Prevents double-counting when the same person covers overlapping shifts on different boards.
 */
function calcCrossBoardHours(clinicPersonIds, triageRecord, adminRecord, triageData, boardClinics, effectiveAdditionalTasks) {
  const pidSet = new Set(clinicPersonIds);
  const triageName   = triageRecord?.name ?? null;
  const adminNameKey = adminRecord?.name.trim().toLowerCase() ?? null;

  const triageShiftOverrides = triageName ? (triageData?._shifts?.[triageName] ?? {}) : {};
  const adminShiftsAll       = triageData?._adminShifts ?? {};
  const adminShiftKey        = adminNameKey
    ? Object.keys(adminShiftsAll).find(k => k.trim().toLowerCase() === adminNameKey)
    : null;
  const adminShiftOverrides  = adminShiftKey ? adminShiftsAll[adminShiftKey] : {};
  const adminSchedule        = triageData?._adminSchedule ?? {};

  let totalHours = 0;

  DAYS.forEach((shortDay, dayIdx) => {
    const longDay = LONG_DAYS[dayIdx];
    const ranges = [];

    // ── Triage ranges ──
    if (triageName) {
      const dayData = triageData?.[longDay] ?? {};
      const hasAssignment = TRIAGE_ROLES.some(r =>
        (dayData[r.key] ?? []).some(n => n.toLowerCase() === triageName.toLowerCase())
      );
      if (hasAssignment) {
        const override = triageShiftOverrides[longDay];
        const s = override?.start ?? triageRecord.shiftStart ?? null;
        const e = override?.end   ?? triageRecord.shiftEnd   ?? null;
        if (s != null && e != null && e > s) ranges.push({ start: s, end: e });
      }
    }

    // ── Admin ranges ──
    if (adminNameKey) {
      const dayData = adminSchedule[longDay] ?? {};
      const hasAssignment = ADMIN_ALL_KEYS.some(key =>
        (dayData[key] ?? []).some(n => n.trim().toLowerCase() === adminNameKey)
      );
      if (hasAssignment) {
        const override = adminShiftOverrides[longDay];
        const s = override?.start ?? adminRecord.shiftStart ?? null;
        const e = override?.end   ?? adminRecord.shiftEnd   ?? null;
        if (s != null && e != null && e > s) ranges.push({ start: s, end: e });
      }
    }

    // ── Clinic slot ranges ──
    boardClinics
      .filter(c => c.day === shortDay && c.open)
      .forEach(c => {
        getRenderedSlotEntries(c).forEach(([slotType, slotVal]) => {
          const pid = getSlotPersonId(slotVal);
          if (!pidSet.has(pid)) return;
          const { start, end } = slotEffectiveRange(slotType, c);
          if (start != null && end != null && end > start) {
            ranges.push({ start, end });
          }
        });
      });

    // ── Additional task ranges ──
    (effectiveAdditionalTasks ?? [])
      .filter(t => t.day === shortDay && pidSet.has(t.assignedPersonId))
      .forEach(t => {
        if (t.start != null && t.end != null && t.end !== 'close' && t.end > t.start) {
          ranges.push({ start: t.start, end: t.end });
        }
      });

    if (ranges.length === 0) return;

    // Union: sort by start, then merge overlapping/adjacent
    ranges.sort((a, b) => a.start - b.start);
    const merged = [{ ...ranges[0] }];
    for (let i = 1; i < ranges.length; i++) {
      const last = merged[merged.length - 1];
      if (ranges[i].start <= last.end) {
        last.end = Math.max(last.end, ranges[i].end);
      } else {
        merged.push({ ...ranges[i] });
      }
    }

    const dayMinutes = merged.reduce((sum, r) => sum + (r.end - r.start), 0);
    totalHours += lunchDeduct(dayMinutes / 60);
  });

  return Math.round(totalHours * 100) / 100;
}

function OverlayInner({ person, onClose, onOpenOnCallRotation }) {
  const { data, isAdmin, boardClinics: ctxBoardClinics, managerInitials, deletePerson, addLog, currentWeek, effectiveAdditionalTasks, oncall, oncallOverrides, triageData } = useApp();
  const [confirming, setConfirming] = useState(false);
  // Use the context's boardClinics uniformly — admins and staff are treated the same.
  // Context returns live data for admins (never null) and the posted snapshot (or null
  // if unposted) for staff, so the posted-state gate applies to everyone via one check.
  const boardClinics = ctxBoardClinics != null ? getBoardClinics(ctxBoardClinics) : null;
  const scheduleNotPosted = boardClinics === null;

  // Collect ALL records for this person by name match (covers tech + admin + triage).
  const nameKey = person.name.trim().toLowerCase();
  const allRecords = data.people.filter(p => p.name.trim().toLowerCase() === nameKey);

  const triageRecord   = allRecords.find(p => p.staffType === 'triage') ?? null;
  // Clinic records = non-triage AND non-administrative (actual clinic-floor staff only)
  const clinicRecords  = allRecords.filter(p => p.staffType !== 'triage' && p.staffType !== 'administrative');
  const clinicPersonIds = clinicRecords.map(p => p.id);
  // Admin record for this person (may differ from clicked person if they also have a triage record)
  const adminRecord = allRecords.find(p => p.staffType === 'administrative') ?? null;

  const isTriage   = person.staffType === 'triage';
  const hasClinic  = clinicPersonIds.length > 0;

  // Detect admin/surgery scheduling assignment by staffType or by scanning schedule data.
  const isAdministrative = person.staffType === 'administrative' || adminRecord != null || Object.keys(TRIAGE_DAY_MAP).some(longDay => {
    const dayData = triageData?._adminSchedule?.[longDay] ?? {};
    return ADMIN_ALL_KEYS.some(key =>
      (dayData[key] ?? []).some(n => n.trim().toLowerCase() === nameKey)
    );
  });

  // isCrossBoard: person has clinic slot assignments AND non-clinical assignments.
  // These people need a fully unified schedule view regardless of which tab opened the overlay.
  const isCrossBoard = hasClinic && (triageRecord != null || isAdministrative);
  // isCombined (legacy): clinic + triage only, no admin — kept for non-cross-board combined people
  const isCombined = !isCrossBoard && triageRecord != null && hasClinic;

  // Grade: prefer the clinic record's grade, then admin, then clicked person
  const displayGrade = clinicRecords.find(p => p.grade)?.grade ?? adminRecord?.grade ?? person.grade;

  // Admin record to use for hours/schedule — prefer explicit admin record, else fall back to clicked person if administrative
  const adminPersonForHours = adminRecord ?? (person.staffType === 'administrative' ? person : null);

  // Hours: cross-board people get per-day union of ranges to avoid double-counting overlapping shifts.
  // All other people sum their sources independently (no overlap possible).
  // boardClinics is null for unposted staff weeks — fall back to [] so hour functions don't crash
  // (hours only renders for admins, who always have non-null boardClinics).
  const effectiveBoardClinics = boardClinics ?? [];
  const hours = isCrossBoard
    ? calcCrossBoardHours(clinicPersonIds, triageRecord, adminPersonForHours, triageData, effectiveBoardClinics, effectiveAdditionalTasks)
    : Math.round((
        (triageRecord ? calcTriageWeeklyHours(triageRecord, triageData) : 0)
        + (adminPersonForHours ? calcAdminWeeklyHours(adminPersonForHours, triageData) : 0)
        + clinicPersonIds.reduce((sum, id) => sum + calcPersonWeeklyHours(id, effectiveBoardClinics, effectiveAdditionalTasks), 0)
      ) * 100) / 100;

  // On-call block — staff view only
  const nextBlock = (!isAdmin && oncall?.rotation?.length && oncall?.anchorWeek)
    ? getPersonNextBlock(person.name, oncall, currentWeek)
    : null;

  const handleRemove = () => {
    addLog({ action: `${person.name} removed from roster by admin`, personName: person.name, day: '', detail: '', initials: managerInitials ?? undefined });
    deletePerson(person.id);
    onClose();
  };

  return (
    <>
      <div className="overlay-header">
        <div className="dot-lg" style={{ background: person.color }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 20, fontWeight: 500 }}>
            {isAdmin ? person.name : `${person.name}'s Week`}
          </div>
          {isAdmin && displayGrade && (
            <span className={`grade-badge ${displayGrade}`} style={{ marginTop: 4, display: 'inline-block' }}>
              {displayGrade}
            </span>
          )}
        </div>
        <button className="overlay-close" onClick={onClose}><X size={16} /></button>
      </div>
      <div className="overlay-body">
        {nextBlock && (
          <button className="overlay-oncall-row" onClick={onOpenOnCallRotation}>
            <PhoneCall size={13} style={{ color: ONCALL_COLOR, flexShrink: 0 }} />
            <span className="overlay-oncall-row-label" style={{ color: ONCALL_COLOR }}>
              {nextBlock.isCurrent ? 'On Call Now:' : 'On Call:'}
            </span>
            <span className="overlay-oncall-row-range">
              {formatBlockRange(nextBlock.startWeek, nextBlock.endWeek)}
            </span>
          </button>
        )}
        {scheduleNotPosted ? (
          <div style={{
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            gap: 8, padding: '32px 16px', color: 'var(--text-muted)', fontSize: 14,
          }}>
            <span style={{ fontSize: 20, opacity: 0.4 }}>📋</span>
            <span>Schedule Not Yet Posted For This Week.</span>
          </div>
        ) : isCrossBoard ? (
          // Person works across BOTH boards — show a single unified view of all sources
          // (clinic slots + triage roles + admin schedule) merged by day. This is identical
          // regardless of which tab the overlay was opened from.
          <FullWeekRows
            clinicPersonIds={clinicPersonIds}
            triageRecord={triageRecord}
            adminRecord={adminPersonForHours}
            triageData={triageData}
            clinics={boardClinics}
            additionalTasks={effectiveAdditionalTasks}
            monday={currentWeek ? mondayOfWeek(currentWeek) : null}
          />
        ) : isTriage ? (
          <TriageWeekRows
            person={person}
            triageData={triageData}
            monday={currentWeek ? mondayOfWeek(currentWeek) : null}
          />
        ) : isAdministrative ? (
          <AdminWeekRows
            person={adminPersonForHours ?? person}
            triageData={triageData}
            monday={currentWeek ? mondayOfWeek(currentWeek) : null}
          />
        ) : isCombined ? (
          <CombinedWeekRows
            triagePerson={triageRecord}
            clinicPersonIds={clinicPersonIds}
            triageData={triageData}
            clinics={boardClinics}
            additionalTasks={effectiveAdditionalTasks}
            monday={currentWeek ? mondayOfWeek(currentWeek) : null}
          />
        ) : (
          <WeekRows personIds={clinicPersonIds} clinics={boardClinics} additionalTasks={effectiveAdditionalTasks} monday={currentWeek ? mondayOfWeek(currentWeek) : null} />
        )}
        {isAdmin && (
          <ArcChart
            hours={hours}
            target={person.targetHours ?? 40}
            color={person.color}
          />
        )}
      </div>
      {!isAdmin && (
        <div className="overlay-schedule-notice">
          <AlertTriangle size={12} />
          <span>The schedule is subject to change with short notice.<br />It is your responsibility to review your schedule daily.</span>
        </div>
      )}
      {isAdmin && (
        <div style={{ padding: '12px 24px 20px', borderTop: '0.5px solid var(--border)' }}>
          {confirming ? (
            <div style={{ background: 'var(--red-bg)', border: '0.5px solid var(--red)', borderRadius: 'var(--radius)', padding: '12px 14px' }}>
              <div style={{ fontSize: 13, color: 'var(--text-primary)', marginBottom: 10, lineHeight: 1.5 }}>
                Remove <strong>{person.name}</strong> From The Roster? This Will Unassign Them From All Current Shifts. This Cannot Be Undone.
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-danger" style={{ minHeight: 36, fontSize: 13 }} onClick={handleRemove}>
                  Yes, Remove
                </button>
                <button className="btn" style={{ minHeight: 36, fontSize: 13 }} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              className="btn btn-danger"
              style={{ minHeight: 36, fontSize: 13 }}
              onClick={() => setConfirming(true)}
            >
              Remove From Roster
            </button>
          )}
        </div>
      )}
    </>
  );
}

export default function PersonOverlay({ person, onClose, onOpenOnCallRotation }) {
  const isMobile = useIsMobile();

  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  if (isMobile) {
    return (
      <div className="bottom-sheet-wrapper">
        <div className="bottom-sheet-backdrop" onClick={onClose} />
        <div className="bottom-sheet">
          <div className="sheet-handle" />
          <OverlayInner person={person} onClose={onClose} onOpenOnCallRotation={onOpenOnCallRotation} />
        </div>
      </div>
    );
  }

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className="overlay-modal" onClick={e => e.stopPropagation()}>
        <OverlayInner person={person} onClose={onClose} onOpenOnCallRotation={onOpenOnCallRotation} />
      </div>
    </div>
  );
}
