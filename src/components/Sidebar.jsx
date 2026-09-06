import { useState, useRef, useEffect, useCallback } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { useApp, mondayOfWeek } from '../context/AppContext.jsx';
import {
  calcPersonWeeklyHours, getBoardClinics, DAYS,
  getAssignmentsForPerson, getSlotLabel, OBS_SLOT_TYPES,
  formatVariableSlotTime, formatOpenerTimeDisplay, formatOpeningFDTimeDisplay,
  formatClosingOverlayDisplay, formatClosingFDOverlayDisplay, formatScribeTimeDisplay,
  slotEffectiveRange, minutesToTime,
} from '../data/seed.js';
import { TRIAGE_ROLES, TRIAGE_DAY_MAP, calcTriageWeeklyHours, calcAdminWeeklyHours } from './PersonOverlay.jsx';

// ─── Staff Hover Card ─────────────────────────────────────────────────────────

function StaffHoverCard({ person, hours, clinics, people, monday, style, onMouseEnter, onMouseLeave }) {
  const daysOff = person.daysOff ?? [];
  const nameKey = person.name.trim().toLowerCase();

  const employLabel = person.employmentType === 'Full-time' ? 'FT'
    : person.employmentType === 'Part-time' ? 'PT'
    : (person.employmentType ?? '');

  // Week-at-a-glance: one line per day with times matching the personal overlay
  const weekRows = DAYS.map((day, idx) => {
    const d = monday ? new Date(monday) : null;
    if (d) d.setUTCDate(monday.getUTCDate() + idx);
    const dateStr = d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : null;
    const assignments = getAssignmentsForPerson(nameKey, day, people, clinics);
    if (assignments.length === 0) return { day, dateStr, text: null };
    assignments.sort((a, b) => slotEffectiveRange(a.slotType, a.clinic).start - slotEffectiveRange(b.slotType, b.clinic).start);
    const text = assignments.map(a => {
      const slotVal = a.clinic.slots?.[a.slotType];
      let time;
      if (a.slotType === 'scribe') {
        time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
      } else if (a.slotType === 'opener') {
        time = formatOpenerTimeDisplay(a.clinic, slotVal);
      } else if (a.slotType === 'openingFrontDesk') {
        time = formatOpeningFDTimeDisplay(slotVal);
      } else if (a.slotType === 'closing') {
        time = formatClosingOverlayDisplay(slotVal, a.clinic);
      } else if (a.slotType === 'closingFrontDesk') {
        time = formatClosingFDOverlayDisplay(slotVal);
      } else if (a.slotType === 'frontDesk') {
        time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
      } else if (a.slotType === 'middle' || a.slotType === 'training' || a.slotType === 'training2') {
        time = formatVariableSlotTime(slotVal) ?? 'Time not set';
      } else if (OBS_SLOT_TYPES.includes(a.slotType)) {
        time = 'Open – Close';
      } else {
        time = '';
      }
      const label = getSlotLabel(a.slotType, a.clinic.location);
      return time ? `${label} · ${time}` : label;
    }).join(' + ');
    return { day, dateStr, text };
  });

  return (
    <div
      className="staff-hovercard"
      style={style}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Header */}
      <div className="staff-hovercard-header">
        <div className="dot" style={{ background: person.color, flexShrink: 0 }} />
        <span className="staff-hovercard-name">{person.name}</span>
        {person.grade && (
          <span className={`grade-badge ${person.grade}`} style={{ fontSize: 10 }}>{person.grade}</span>
        )}
        {employLabel && (
          <span className="employment-badge">{employLabel}</span>
        )}
      </div>

      {/* Week at a glance */}
      <div className="staff-hovercard-section">
        {weekRows.map(({ day, dateStr, text }) => (
          <div key={day} className="hovercard-week-row">
            <span className="hovercard-week-day">
              {day.toUpperCase()}{dateStr ? ` ${dateStr}` : ''}
            </span>
            {text
              ? <span className="hovercard-week-assignment">{text}</span>
              : <span className="hovercard-week-off">Off</span>
            }
          </div>
        ))}
      </div>

      {/* Days off */}
      {daysOff.length > 0 && (
        <div className="staff-hovercard-section">
          <div className="staff-hovercard-label">Days off</div>
          <div className="staff-hovercard-days">
            {daysOff.map(d => <span key={d} className="hovercard-day-pill">{d}</span>)}
          </div>
        </div>
      )}

      {/* Hours */}
      <div className="staff-hovercard-section staff-hovercard-hours-row">
        <div className="staff-hovercard-label">This week</div>
        <div className="staff-hovercard-value">{hours}h / {person.targetHours ?? 40}h target</div>
      </div>

    </div>
  );
}

// ─── Person Card ──────────────────────────────────────────────────────────────

function PersonCard({ person, onPersonClick, clinics, monday }) {
  const { data, isAdmin, effectiveAdditionalTasks, triageData } = useApp();
  const nameKey = person.name.trim().toLowerCase();
  // Sum hours across ALL clinic records sharing this name (handles split-record people
  // like Giselle C who has a triage record + a separate FD/clinic record).
  // Skip triage/administrative records — their IDs don't appear in clinic slots.
  const hasNonClinicalRecord = data.people.some(q =>
    q.name.trim().toLowerCase() === nameKey &&
    (q.staffType === 'triage' || q.staffType === 'administrative')
  );
  const clinicHours = data.people
    .filter(q => q.name.trim().toLowerCase() === nameKey
      && q.staffType !== 'triage' && q.staffType !== 'administrative')
    .reduce((sum, q) => sum + calcPersonWeeklyHours(q.id, clinics, effectiveAdditionalTasks), 0);
  const hours = Math.round((clinicHours + (hasNonClinicalRecord ? 0 : calcAdminWeeklyHours(person, triageData))) * 100) / 100;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: person.id });

  const [cardPos, setCardPos] = useState(null);
  const rowRef = useRef(null);
  const showTimer = useRef(null);
  const hideTimer = useRef(null);

  useEffect(() => () => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
  }, []);

  // Merge dnd-kit ref with our position ref
  const setRef = useCallback((el) => {
    rowRef.current = el;
    setNodeRef(el);
  }, [setNodeRef]);

  const openCard = useCallback(() => {
    clearTimeout(hideTimer.current);
    clearTimeout(showTimer.current);
    showTimer.current = setTimeout(() => {
      const rect = rowRef.current?.getBoundingClientRect();
      if (!rect) return;
      const approxCardH = 420; // taller now that times are included
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - approxCardH - 16));
      setCardPos({ top, left: rect.right + 8 });
    }, 400);
  }, []);

  const closeCard = useCallback(() => {
    clearTimeout(showTimer.current);
    hideTimer.current = setTimeout(() => setCardPos(null), 120);
  }, []);

  const cancelClose = useCallback(() => {
    clearTimeout(hideTimer.current);
  }, []);

  return (
    <>
      <div
        ref={setRef}
        {...listeners}
        {...attributes}
        className={`sidebar-staff-row${isDragging ? ' dragging' : ''}`}
        style={{ touchAction: 'none' }}
        onMouseEnter={isAdmin ? openCard : undefined}
        onMouseLeave={isAdmin ? closeCard : undefined}
      >
        <div className="sidebar-name">
          <div className="dot" style={{ background: person.color }} />
          <span onClick={(e) => { e.stopPropagation(); onPersonClick(person.id); }}>
            {person.name}
          </span>
        </div>
        <div className="sidebar-employment">
          {person.employmentType && (
            <span className="employment-badge">
              {person.employmentType === 'Full-time' ? 'FT' : person.employmentType === 'Part-time' ? 'PT' : person.employmentType}
            </span>
          )}
        </div>
        <div className="sidebar-grade">
          {person.grade
            ? <span className={`grade-badge ${person.grade}`}>{person.grade}</span>
            : <span className="sidebar-grade-empty">—</span>
          }
        </div>
        <span className="sidebar-hours">{hours}h</span>
      </div>

      {isAdmin && cardPos && (
        <StaffHoverCard
          person={person}
          hours={hours}
          clinics={clinics}
          people={data.people}
          monday={monday}
          style={{ top: cardPos.top, left: cardPos.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={closeCard}
        />
      )}
    </>
  );
}

// ─── Triage Hover Card ────────────────────────────────────────────────────────

function TriageHoverCard({ person, hours, triageData, monday, style, onMouseEnter, onMouseLeave }) {
  const employLabel = person.employmentType === 'Full-time' ? 'FT'
    : person.employmentType === 'Part-time' ? 'PT'
    : (person.employmentType ?? '');
  const personName = person.name;
  const shiftOverrides = triageData?._shifts?.[personName] ?? {};

  const weekRows = Object.entries(TRIAGE_DAY_MAP).map(([longDay, shortDay], idx) => {
    const d = monday ? new Date(monday) : null;
    if (d) d.setUTCDate(monday.getUTCDate() + idx);
    const dateStr = d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : null;
    const dayData = triageData?.[longDay] ?? {};
    const rawAssignments = TRIAGE_ROLES
      .filter(r => (dayData[r.key] ?? []).some(n => n.toLowerCase() === personName.toLowerCase()))
      .map(r => r.label);
    const override = shiftOverrides[longDay];
    const shiftStart = override?.start ?? person.shiftStart ?? null;
    const shiftEnd   = override?.end   ?? person.shiftEnd   ?? null;
    const shiftLabel = shiftStart != null && shiftEnd != null
      ? `${minutesToTime(shiftStart)} – ${minutesToTime(shiftEnd)}`
      : null;
    const text = rawAssignments.length > 0
      ? (shiftLabel ? `${rawAssignments.join(', ')} · ${shiftLabel}` : rawAssignments.join(', '))
      : null;
    return { day: shortDay, dateStr, text };
  });

  return (
    <div
      className="staff-hovercard"
      style={style}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Header */}
      <div className="staff-hovercard-header">
        <div className="dot" style={{ background: person.color, flexShrink: 0 }} />
        <span className="staff-hovercard-name">{person.name}</span>
        {person.grade && (
          <span className={`grade-badge ${person.grade}`} style={{ fontSize: 10 }}>{person.grade}</span>
        )}
        {employLabel && (
          <span className="employment-badge">{employLabel}</span>
        )}
      </div>

      {/* Week at a glance */}
      <div className="staff-hovercard-section">
        {weekRows.map(({ day, dateStr, text }) => (
          <div key={day} className="hovercard-week-row">
            <span className="hovercard-week-day">
              {day.toUpperCase()}{dateStr ? ` ${dateStr}` : ''}
            </span>
            {text
              ? <span className="hovercard-week-assignment">{text}</span>
              : <span className="hovercard-week-off">Off</span>
            }
          </div>
        ))}
      </div>

      {/* Hours */}
      <div className="staff-hovercard-section staff-hovercard-hours-row">
        <div className="staff-hovercard-label">This week</div>
        <div className="staff-hovercard-value">{hours}h / {person.targetHours ?? 40}h target</div>
      </div>
    </div>
  );
}

// ─── Triage Person Card ───────────────────────────────────────────────────────

function TriagePersonCard({ person, onPersonClick, monday, hoursOverride }) {
  const { isAdmin, triageData } = useApp();
  const hours = hoursOverride ?? calcTriageWeeklyHours(person, triageData);

  const [cardPos, setCardPos] = useState(null);
  const rowRef = useRef(null);
  const showTimer = useRef(null);
  const hideTimer = useRef(null);

  useEffect(() => () => {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
  }, []);

  const openCard = useCallback(() => {
    clearTimeout(hideTimer.current);
    clearTimeout(showTimer.current);
    showTimer.current = setTimeout(() => {
      const rect = rowRef.current?.getBoundingClientRect();
      if (!rect) return;
      const approxCardH = 420;
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - approxCardH - 16));
      setCardPos({ top, left: rect.right + 8 });
    }, 400);
  }, []);

  const closeCard = useCallback(() => {
    clearTimeout(showTimer.current);
    hideTimer.current = setTimeout(() => setCardPos(null), 120);
  }, []);

  const cancelClose = useCallback(() => {
    clearTimeout(hideTimer.current);
  }, []);

  return (
    <>
      <div
        ref={rowRef}
        className="sidebar-staff-row"
        onMouseEnter={isAdmin ? openCard : undefined}
        onMouseLeave={isAdmin ? closeCard : undefined}
      >
        <div className="sidebar-name">
          <div className="dot" style={{ background: person.color }} />
          <span onClick={(e) => { e.stopPropagation(); onPersonClick(person.id); }}>
            {person.name}
          </span>
        </div>
        <div className="sidebar-employment">
          {person.employmentType && (
            <span className="employment-badge">
              {person.employmentType === 'Full-time' ? 'FT' : person.employmentType === 'Part-time' ? 'PT' : person.employmentType}
            </span>
          )}
        </div>
        <div className="sidebar-grade">
          {person.grade
            ? <span className={`grade-badge ${person.grade}`}>{person.grade}</span>
            : <span className="sidebar-grade-empty">—</span>
          }
        </div>
        <span className="sidebar-hours">{hours}h</span>
      </div>

      {isAdmin && cardPos && (
        <TriageHoverCard
          person={person}
          hours={hours}
          triageData={triageData}
          monday={monday}
          style={{ top: cardPos.top, left: cardPos.left }}
          onMouseEnter={cancelClose}
          onMouseLeave={closeCard}
        />
      )}
    </>
  );
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────

const GRADE_ORDER = { A: 0, B: 1, C: 2, T: 3 };

export default function Sidebar({ onPersonClick, boardTab }) {
  const { data, currentWeek, triageData } = useApp();
  const monday = mondayOfWeek(currentWeek);

  // Sort by grade A → B → C → T → ungraded; PRN always below all non-PRN.
  // Exclude triage AND administrative — those belong to the non-clinical tab.
  // Deduplicate by name so cross-board people (clinic + admin record) appear once.
  const seenNames = new Set();
  const sorted = [...data.people]
    .filter(p => {
      if (p.staffType === 'triage' || p.staffType === 'administrative') return false;
      const nk = p.name.trim().toLowerCase();
      if (seenNames.has(nk)) return false;
      seenNames.add(nk);
      return true;
    })
    .sort((a, b) => {
      const aPrn = a.employmentType === 'PRN' ? 10 : 0;
      const bPrn = b.employmentType === 'PRN' ? 10 : 0;
      return ((GRADE_ORDER[a.grade] ?? 3) + aPrn) - ((GRADE_ORDER[b.grade] ?? 3) + bPrn);
    });
  const boardClinics = getBoardClinics(data.clinics);

  const triagePeople = [...data.people].filter(p => p.staffType === 'triage');

  if (boardTab === 'triage') {
    // Build deduplicated list of all non-clinical staff (triage + administrative),
    // combining hours for people who have records in both.
    const nameMap = new Map();
    for (const p of data.people) {
      if (p.staffType !== 'triage' && p.staffType !== 'administrative') continue;
      const nameKey = p.name.trim().toLowerCase();
      if (!nameMap.has(nameKey)) nameMap.set(nameKey, { triage: null, admin: null });
      const entry = nameMap.get(nameKey);
      if (p.staffType === 'triage' && !entry.triage) entry.triage = p;
      if (p.staffType === 'administrative' && !entry.admin) entry.admin = p;
    }
    const nonClinicalEntries = [...nameMap.values()].map(({ triage, admin }) => ({
      person: triage ?? admin,
      triageRecord: triage,
      adminRecord: admin,
    }));

    return (
      <div data-tour="staff-sidebar" className="sidebar">
        <div className="sidebar-header">
          <span className="sidebar-title">Staff</span>
          <span className="count-badge">{nonClinicalEntries.length}</span>
        </div>
        <div className="sidebar-body">
          {nonClinicalEntries.map(({ person, triageRecord, adminRecord }) => {
            const triageHours = triageRecord ? calcTriageWeeklyHours(triageRecord, triageData) : 0;
            const adminHours  = adminRecord  ? calcAdminWeeklyHours(adminRecord, triageData)   : 0;
            const combined = Math.round((triageHours + adminHours) * 100) / 100;
            return (
              <TriagePersonCard
                key={person.id}
                person={person}
                onPersonClick={onPersonClick}
                monday={monday}
                hoursOverride={combined}
              />
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div data-tour="staff-sidebar" className="sidebar">
      <div className="sidebar-header">
        <span className="sidebar-title">Staff</span>
        <span className="count-badge">{data.people.filter(p => p.staffType !== 'triage').length}</span>
      </div>
      <div className="sidebar-body">
        {sorted.map(person => (
          <PersonCard
            key={person.id}
            person={person}
            onPersonClick={onPersonClick}
            clinics={boardClinics}
            monday={monday}
          />
        ))}
      </div>
    </div>
  );
}
