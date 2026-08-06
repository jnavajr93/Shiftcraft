import { useEffect, useState } from 'react';
import { X, AlertTriangle, PhoneCall } from 'lucide-react';
import { minutesToTime } from '../data/seed.js';
import { useApp, mondayOfWeek } from '../context/AppContext.jsx';
import { DAYS, calcPersonWeeklyHours, getBoardClinics, getSlotLabel, getSlotPersonId, getRenderedSlotEntries, formatVariableSlotTime, formatOpenerTimeDisplay, formatOpeningFDTimeDisplay, formatClosingOverlayDisplay, formatClosingFDOverlayDisplay, formatScribeTimeDisplay, formatTaskTime, OBS_SLOT_TYPES, slotEffectiveRange } from '../data/seed.js';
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
  { key: 'lunch12',        label: 'Lunch (12 PM)' },
  { key: 'lunch1',         label: 'Lunch (1 PM)' },
  // Legacy keys — kept so old saved data still renders correctly
  { key: 'lunch12Lunch',   label: 'Lunch (12 PM)' },
  { key: 'lunch1Lunch',    label: 'Lunch (1 PM)' },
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
              if (slotType === 'scribe') {
                time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
              } else if (slotType === 'opener') {
                time = formatOpenerTimeDisplay(c, slotVal);
              } else if (slotType === 'openingFrontDesk') {
                time = formatOpeningFDTimeDisplay(slotVal, c);
              } else if (slotType === 'closing') {
                time = formatClosingOverlayDisplay(slotVal, c);
              } else if (slotType === 'closingFrontDesk') {
                time = formatClosingFDOverlayDisplay(slotVal);
              } else if (slotType === 'frontDesk') {
                time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
              } else if (slotType === 'middle' || slotType === 'training') {
                time = formatVariableSlotTime(slotVal) ?? 'Time not set';
              } else if (OBS_SLOT_TYPES.includes(slotType)) {
                time = 'Open – Close';
              } else {
                time = '';
              }
              assignments.push({
                label: getSlotLabel(slotType, c.location),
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
                } else if (slotType === 'opener') {
                  time = formatOpenerTimeDisplay(c, slotVal);
                } else if (slotType === 'openingFrontDesk') {
                  time = formatOpeningFDTimeDisplay(slotVal, c);
                } else if (slotType === 'closing') {
                  time = formatClosingOverlayDisplay(slotVal, c);
                } else if (slotType === 'closingFrontDesk') {
                  time = formatClosingFDOverlayDisplay(slotVal);
                } else if (slotType === 'frontDesk') {
                  time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
                } else if (slotType === 'middle' || slotType === 'training') {
                  time = formatVariableSlotTime(slotVal) ?? 'Time not set';
                } else if (OBS_SLOT_TYPES.includes(slotType)) {
                  time = 'Open – Close';
                } else {
                  time = '';
                }
                const sortKey = slotEffectiveRange(slotType, c).start;
                assignments.push({
                  label: getSlotLabel(slotType, c.location),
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

function OverlayInner({ person, onClose, onOpenOnCallRotation }) {
  const { data, isAdmin, managerInitials, deletePerson, addLog, currentWeek, effectiveAdditionalTasks, oncall, oncallOverrides, triageData } = useApp();
  const [confirming, setConfirming] = useState(false);
  const boardClinics = getBoardClinics(data.clinics);

  // Collect ALL records for this person by name match (covers tech + admin + triage).
  const nameKey = person.name.trim().toLowerCase();
  const allRecords = data.people.filter(p => p.name.trim().toLowerCase() === nameKey);

  const triageRecord   = allRecords.find(p => p.staffType === 'triage') ?? null;
  const clinicRecords  = allRecords.filter(p => p.staffType !== 'triage');
  const clinicPersonIds = clinicRecords.map(p => p.id);

  const isTriage   = person.staffType === 'triage';
  const isCombined = triageRecord != null && clinicPersonIds.length > 0;

  // Grade: prefer the non-triage record's grade (the "primary" employment record)
  const displayGrade = clinicRecords.find(p => p.grade)?.grade ?? person.grade;

  const hours = isCombined
    ? calcTriageWeeklyHours(triageRecord, triageData)
      + clinicPersonIds.reduce((sum, id) => sum + calcPersonWeeklyHours(id, boardClinics, effectiveAdditionalTasks), 0)
    : isTriage
      ? calcTriageWeeklyHours(person, triageData)
      : clinicPersonIds.reduce((sum, id) => sum + calcPersonWeeklyHours(id, boardClinics, effectiveAdditionalTasks), 0);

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
        {isCombined ? (
          <CombinedWeekRows
            triagePerson={triageRecord}
            clinicPersonIds={clinicPersonIds}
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
