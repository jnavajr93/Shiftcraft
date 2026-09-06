import { useState } from 'react';
import { ChevronDown, ChevronUp, AlertTriangle } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { calcPersonWeeklyHours, getBoardClinics } from '../data/seed.js';
import { TRIAGE_ROLES, TRIAGE_DAY_MAP, calcTriageWeeklyHours, calcAdminWeeklyHours } from './PersonOverlay.jsx';

// Unit test — runs once at module load
function runHoursTest() {
  const mockClinic = {
    id: 'test', day: 'Mon', week: 'A', location: 'Test', provider: 'Dr. X',
    open: true, startTime: 480, endTime: 1020, patientCount: null,
    slots: { scribe: 'test-person', opener: null, closing: null, middle: null, training: null },
  };
  const result = calcPersonWeeklyHours('test-person', [mockClinic]);
  // 10.25h raw (480→1095 with 75min buffer) − 1h lunch deduct (>9h shift) = 9.25h
  if (result === 9.25) {
    console.log('Hours calc: PASS');
  } else {
    console.error(`Hours calc: FAIL [got ${result}]`);
  }
}
runHoursTest();

function PersonHoursRow({ person, hours }) {
  const target = person.targetHours ?? 40;
  const pct = target > 0 ? Math.min(hours / target, 1) : 0;
  const isOver = hours > target;
  return (
    <div key={person.id} className="hours-person">
      <div className="dot" style={{ background: person.color }} />
      <span className="hours-person-name">{person.name}</span>
      <div className="progress-track">
        <div
          className="progress-fill"
          style={{
            width: `${pct * 100}%`,
            background: isOver ? 'var(--amber)' : 'var(--accent)',
          }}
        />
      </div>
      <span className="hours-amount" style={{ color: isOver ? 'var(--amber)' : hours === 0 ? 'var(--text-muted)' : undefined }}>
        {`${hours}h`}
        {isOver && <AlertTriangle size={11} style={{ marginLeft: 3, verticalAlign: 'middle' }} />}
      </span>
    </div>
  );
}

export default function HoursBar({ boardTab }) {
  const { data, doctorOffClinicIds, effectiveAdditionalTasks, triageData } = useApp();
  const [collapsed, setCollapsed] = useState(false);

  const boardClinics = getBoardClinics(data.clinics)
    .filter(c => !doctorOffClinicIds?.has(c.id));

  let allEntries = [];

  if (boardTab === 'triage') {
    // Show ALL non-clinical staff (triage + administrative) deduplicated by name.
    // For each unique name, combine triage hours + admin hours so a person who
    // works both roles (common) appears once with correct total.
    const namesSeen = new Set();
    const displayed = new Set();

    // First pass: build a map of nameKey → { triageRecord, adminRecord }
    const nameMap = new Map();
    for (const p of data.people) {
      if (p.staffType !== 'triage' && p.staffType !== 'administrative') continue;
      const nameKey = p.name.trim().toLowerCase();
      if (!nameMap.has(nameKey)) nameMap.set(nameKey, { triage: null, admin: null });
      const entry = nameMap.get(nameKey);
      if (p.staffType === 'triage' && !entry.triage) entry.triage = p;
      if (p.staffType === 'administrative' && !entry.admin) entry.admin = p;
    }

    for (const [nameKey, { triage, admin }] of nameMap) {
      const primary = triage ?? admin;
      const triageHours = triage ? calcTriageWeeklyHours(triage, triageData) : 0;
      const adminHours  = admin  ? calcAdminWeeklyHours(admin, triageData)   : 0;
      // Also pick up clinic-slot hours for same-named 'admin' (FD) records (e.g. Jay)
      const clinicAdminIds = data.people
        .filter(q => q.staffType === 'admin' && q.name.trim().toLowerCase() === nameKey)
        .map(q => q.id);
      const clinicSlotHours = clinicAdminIds.reduce(
        (sum, id) => sum + calcPersonWeeklyHours(id, boardClinics, effectiveAdditionalTasks), 0
      );
      allEntries.push({ person: primary, hours: Math.round((triageHours + adminHours + clinicSlotHours) * 100) / 100 });
    }
  } else {
    // Clinics tab: show all clinic-floor staff (tech + FD/admin + administrative).
    // Triage staff are excluded here — they have no clinic slot assignments and their
    // hours are tracked correctly on the triage tab.
    const displayed = new Set();
    const namesSeen = new Set();
    for (const p of data.people) {
      if (p.staffType === 'triage') continue;         // triage tab handles these
      if (p.staffType === 'administrative') continue; // triage tab handles these
      if (displayed.has(p.id)) continue;
      const nameKey = p.name.trim().toLowerCase();
      if (namesSeen.has(nameKey)) { displayed.add(p.id); continue; }
      namesSeen.add(nameKey);

      // Only add admin hours if this person has NO triage/administrative record —
      // those records own admin hours on the non-clinical tab. Adding them here too
      // would double-count admin hours for cross-board people (e.g. Giselle C).
      const hasNonClinicalRecord = data.people.some(q =>
        q.name.trim().toLowerCase() === nameKey &&
        (q.staffType === 'triage' || q.staffType === 'administrative')
      );
      let hours = calcPersonWeeklyHours(p.id, boardClinics, effectiveAdditionalTasks)
        + (hasNonClinicalRecord ? 0 : calcAdminWeeklyHours(p, triageData));
      for (const q of data.people) {
        // Skip triage/administrative — those are handled on the triage tab.
        if (q.staffType === 'triage' || q.staffType === 'administrative') continue;
        if (q.id !== p.id && !displayed.has(q.id) && q.name.trim().toLowerCase() === nameKey) {
          hours += calcPersonWeeklyHours(q.id, boardClinics, effectiveAdditionalTasks)
            + (hasNonClinicalRecord ? 0 : calcAdminWeeklyHours(q, triageData));
          displayed.add(q.id);
        }
      }
      if (p.linkedPersonId) {
        const linked = data.people.find(q => q.id === p.linkedPersonId);
        if (linked && !displayed.has(linked.id)
            && linked.staffType !== 'triage' && linked.staffType !== 'administrative') {
          hours += calcPersonWeeklyHours(linked.id, boardClinics, effectiveAdditionalTasks)
            + (hasNonClinicalRecord ? 0 : calcAdminWeeklyHours(linked, triageData));
          displayed.add(linked.id);
        }
      }
      // For cross-board staff (e.g. Giselle C, Brianna) also add their triage/admin board hours
      // so the clinic tab total matches what the non-clinical tab shows.
      if (hasNonClinicalRecord) {
        const triageRecord = data.people.find(q =>
          q.staffType === 'triage' && q.name.trim().toLowerCase() === nameKey
        );
        const adminRecord = data.people.find(q =>
          q.staffType === 'administrative' && q.name.trim().toLowerCase() === nameKey
        );
        hours += triageRecord ? calcTriageWeeklyHours(triageRecord, triageData) : 0;
        hours += adminRecord  ? calcAdminWeeklyHours(adminRecord, triageData)   : 0;
      }
      displayed.add(p.id);
      allEntries.push({ person: p, hours });
    }
  }

  const totalHours = allEntries.reduce((sum, { hours }) => sum + (isNaN(hours) ? 0 : hours), 0);

  return (
    <div data-tour="hours-bar" className="hours-bar">
      <div className="hours-bar-header" onClick={() => setCollapsed(c => !c)}>
        <span className="hours-bar-title">Hours This Week</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {collapsed && (
            <span className="hours-bar-collapsed-info">{Math.round(totalHours * 10) / 10}h scheduled</span>
          )}
          {collapsed
            ? <ChevronUp size={16} color="var(--text-muted)" />
            : <ChevronDown size={16} color="var(--text-muted)" />}
        </div>
      </div>
      {!collapsed && (
        <div className="hours-bar-body">
          {allEntries.length === 0 && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>No Staff Yet</span>
          )}
          {allEntries.map(({ person, hours }) => (
            <PersonHoursRow key={person.id} person={person} hours={hours} />
          ))}
          {allEntries.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 4, fontSize: 11, color: 'var(--text-muted)', textAlign: 'right', paddingRight: 2 }}>
              Total: <strong style={{ color: 'var(--text)' }}>{Math.round(totalHours * 10) / 10}h</strong>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
