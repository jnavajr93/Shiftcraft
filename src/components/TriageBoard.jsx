import { useState, useCallback, useMemo } from 'react';
import { Pencil, AlertTriangle } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { getConflictingRequests } from '../utils/absenceUtils.js';
import { minutesToTime, getRenderedSlotEntries, getBoardClinics, getSlotPersonId } from '../data/seed.js';
import { TimeRangePicker } from './TimeRangePicker.jsx';

const LONG_TO_SHORT_DAY = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri' };

function hasClinicAssignment(personName, longDay, allPeople, clinics) {
  const shortDay = LONG_TO_SHORT_DAY[longDay];
  if (!shortDay) return false;
  const counterparts = allPeople.filter(p =>
    p.staffType !== 'triage' &&
    p.name.trim().toLowerCase() === personName.trim().toLowerCase()
  );
  if (counterparts.length === 0) return false;
  const cpIds = new Set(counterparts.map(p => p.id));
  const boardClinics = getBoardClinics(clinics ?? []);
  return boardClinics.some(c => {
    if (c.day !== shortDay || !c.open) return false;
    return getRenderedSlotEntries(c).some(([, slotVal]) => cpIds.has(getSlotPersonId(slotVal)));
  });
}

const fmtShift = (start, end) => {
  if (start == null && end == null) return '—';
  const s = start != null ? minutesToTime(start) : '?';
  const e = end != null ? minutesToTime(end) : '?';
  return `${s} – ${e}`;
};

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const DAY_LABELS = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri' };

// ─── Triage roles ──────────────────────────────
const ROLES = [
  { key: 'scanning',       label: 'Scanning / Sorting / Records', multi: false },
  { key: 'npCalls',        label: 'NP Calls',                     multi: false },
  { key: 'phreesia',       label: 'Phreesia',                     multi: false },
  { key: 'triageOverflow', label: 'Triage & Overflow',            multi: true  },
  { key: 'npAttachments',  label: 'NP Attachments',               multi: false },
];

// Lunch: multi-person, no coverage concept
const LUNCH_ROWS = [
  { label: '12 PM', key: 'lunch12' },
  { label: '1 PM',  key: 'lunch1'  },
];

// ─── Admin (Non-Clinical) roles ────────────────
const ADMIN_ROLES = [
  { key: 'surgeryScheduling', label: 'Surgery Scheduling', multi: true },
  { key: 'admin',             label: 'Admin',              multi: true },
];

const EMPTY_DAY = () => ({
  scanning: [], npCalls: [], phreesia: [], triageOverflow: [], npAttachments: [],
  lunch12: [], lunch1: [],
});

const EMPTY_ADMIN_DAY = () => ({
  surgeryScheduling: [],
  admin: [],
});

function buildEmpty() {
  const out = {};
  for (const d of DAYS) out[d] = EMPTY_DAY();
  return out;
}

function buildEmptyAdminSchedule() {
  const out = {};
  for (const d of DAYS) out[d] = EMPTY_ADMIN_DAY();
  return out;
}

function normalizeDay(dayData) {
  if (!dayData) return EMPTY_DAY();
  const out = { ...EMPTY_DAY(), ...dayData };
  if (!out.lunch12?.length && dayData.lunch12Lunch?.length) out.lunch12 = dayData.lunch12Lunch;
  if (!out.lunch1?.length  && dayData.lunch1Lunch?.length)  out.lunch1  = dayData.lunch1Lunch;
  return out;
}

function normalizeAdminDay(dayData) {
  if (!dayData) return EMPTY_ADMIN_DAY();
  return { ...EMPTY_ADMIN_DAY(), ...dayData };
}

// ─── Shared: person chip remove button ─────────
const removeBtn = (onRemove) => (
  <button
    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 0 0 2px', display: 'flex', alignItems: 'center', flexShrink: 0 }}
    onClick={(e) => { e.stopPropagation(); onRemove(); }}
    title="Remove"
  >×</button>
);

// ─── Cell picker ───────────────────────────────
function CellPicker({ people, current, onSelect, onClose }) {
  const remaining = people.filter(p => !current.includes(p.name));
  return (
    <div className="triage-picker">
      {remaining.map(p => (
        <button key={p.id} className="triage-picker-item" onClick={() => onSelect(p.name)}>
          <div className="triage-chip-dot" style={{ background: p.color ?? 'var(--text-muted)', flexShrink: 0 }} />
          {p.name}
        </button>
      ))}
      {remaining.length === 0 && <div className="triage-picker-empty">All assigned</div>}
    </div>
  );
}

// ─── Role chip — chip + optional shift time row ─
function RoleChip({ name, color, highlight, onRemove, onPersonClick, person, day, shiftOverrides, isAdmin, onSaveShift, suppressShift }) {
  const { absences, weekMonday } = useApp();
  const dayOverride   = shiftOverrides?.[name]?.[day];
  const resolvedStart = dayOverride?.start ?? person?.shiftStart ?? null;
  const resolvedEnd   = dayOverride?.end   ?? person?.shiftEnd   ?? null;
  const hasOverride   = dayOverride != null;

  const hasAccommodationConflict = (() => {
    if (!person || !absences?.length || !weekMonday) return false;
    return getConflictingRequests(
      (person.name ?? '').trim().toLowerCase(),
      day, weekMonday, absences, resolvedStart, resolvedEnd,
    ).length > 0;
  })();

  const [editingShift, setEditingShift] = useState(false);
  const openShiftEdit = (e) => { e.stopPropagation(); setEditingShift(true); };
  const clearShift = (e) => { e.stopPropagation(); onSaveShift(name, day, null, null); setEditingShift(false); };

  return (
    <>
      <div
        className={['person-chip', highlight ? 'highlighted' : ''].filter(Boolean).join(' ')}
        onClick={onPersonClick ? (e) => { e.stopPropagation(); onPersonClick(); } : undefined}
        style={{ cursor: onPersonClick ? 'pointer' : 'default' }}
      >
        <div className="dot" style={{ background: color ?? 'var(--text-muted)' }} />
        {name}
        {hasAccommodationConflict && <AlertTriangle size={10} style={{ color: 'var(--amber)', flexShrink: 0, marginLeft: 2 }} />}
        {onRemove && removeBtn(onRemove)}
      </div>

      {!suppressShift && (
        !editingShift ? (
          <div
            className={`variable-time-row${isAdmin ? ' editable' : ''}`}
            onClick={isAdmin ? openShiftEdit : undefined}
            style={{ paddingLeft: 12, color: hasOverride ? 'var(--accent)' : undefined }}
          >
            <span className="slot-time-label">
              {(resolvedStart != null || resolvedEnd != null) ? fmtShift(resolvedStart, resolvedEnd) : (isAdmin ? 'Set shift…' : '—')}
            </span>
            {isAdmin && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        ) : (
          <div className="variable-time-editor" style={{ paddingLeft: 4 }} onClick={e => e.stopPropagation()}>
            <TimeRangePicker
              defaultStart={resolvedStart}
              defaultEnd={resolvedEnd}
              defaultEndIsClose={false}
              onSave={(s, e) => { onSaveShift(name, day, s ?? null, typeof e === 'number' ? e : null); setEditingShift(false); }}
              onCancel={(ev) => { ev?.stopPropagation?.(); setEditingShift(false); }}
            />
            {hasOverride && (
              <button onClick={clearShift} style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, border: '0.5px solid var(--border)', background: 'none', color: 'var(--text-muted)', cursor: 'pointer', marginTop: 2 }}>
                Reset to default
              </button>
            )}
          </div>
        )
      )}
    </>
  );
}

// ─── Generic multi-person role row ─────────────
function RoleRow({ role, names, day, people, isAdmin, myName, searchQuery, onUpdate, onPersonClick, shiftOverrides, onSaveShift, allPeople, clinics, firstRoleForPerson, showShift = true }) {
  const [open, setOpen] = useState(false);
  const peopleMap = new Map(people.map(p => [p.name, p]));

  const handleSelect = (name) => {
    if (hasClinicAssignment(name, day, allPeople ?? [], clinics ?? [])) {
      alert(`${name} is already scheduled on the Clinic Floor on ${LONG_TO_SHORT_DAY[day] ?? day} — remove that assignment first.`);
      return;
    }
    const next = role.multi ? [...names, name] : [name];
    onUpdate(next);
    if (!role.multi) setOpen(false);
  };

  const handleRemove = (name) => onUpdate(names.filter(n => n !== name));

  return (
    <div className="slot-block" style={{ position: 'relative' }}>
      <div
        className="slot-row"
        onClick={isAdmin ? () => setOpen(o => !o) : undefined}
        style={{ cursor: isAdmin ? 'pointer' : 'default', alignItems: 'flex-start', paddingTop: 9 }}
      >
        <div className="slot-label-col" style={{ width: 78, minWidth: 78, whiteSpace: 'normal', lineHeight: 1.25 }}>
          <div className="slot-label">{role.label}</div>
        </div>
        <div className="slot-content" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2, minWidth: 0 }}>
          {names.map(name => {
            const person = peopleMap.get(name);
            const highlight = (myName && name.toLowerCase() === myName.toLowerCase())
                           || (searchQuery && name.toLowerCase().includes(searchQuery.toLowerCase()));
            return (
              <RoleChip
                key={name}
                name={name}
                color={person?.color}
                highlight={highlight}
                onRemove={isAdmin ? () => handleRemove(name) : null}
                onPersonClick={onPersonClick && person ? () => onPersonClick(person.id) : null}
                person={person}
                day={day}
                shiftOverrides={shiftOverrides}
                isAdmin={isAdmin}
                onSaveShift={onSaveShift}
                suppressShift={!showShift || (firstRoleForPerson ? firstRoleForPerson.get(name) !== role.key : false)}
              />
            );
          })}
          {names.length === 0 && isAdmin && <div className="slot-empty">{role.label}</div>}
        </div>
      </div>
      {open && isAdmin && (
        <div className="triage-picker-wrapper" onClick={e => e.stopPropagation()}>
          <CellPicker people={people} current={names} onSelect={handleSelect} onClose={() => setOpen(false)} />
          <button className="triage-picker-close" onClick={() => setOpen(false)}>Done</button>
        </div>
      )}
    </div>
  );
}

// ─── Lunch multi-person row ────────────────────
function LunchMultiRow({ label, names, day, triagePeople, isAdmin, onUpdate, onPersonClick, allPeople, clinics }) {
  const [open, setOpen] = useState(false);
  const peopleMap = new Map(triagePeople.map(p => [p.name, p]));

  const handleAdd = (name) => {
    if (names.includes(name)) return;
    if (hasClinicAssignment(name, day, allPeople ?? [], clinics ?? [])) {
      alert(`${name} is already scheduled on the Clinic Floor on ${LONG_TO_SHORT_DAY[day] ?? day} — remove that assignment first.`);
      return;
    }
    onUpdate([...names, name]);
  };

  const handleRemove = (name) => onUpdate(names.filter(n => n !== name));

  return (
    <div className="slot-block" style={{ position: 'relative' }}>
      <div
        className="slot-row"
        onClick={isAdmin ? () => setOpen(o => !o) : undefined}
        style={{ cursor: isAdmin ? 'pointer' : 'default', flexWrap: 'wrap', gap: '4px 8px' }}
      >
        <div className="slot-label-col" style={{ width: 78, minWidth: 78 }}>
          <div className="slot-label">{label}</div>
        </div>
        <div className="slot-content" style={{ flexWrap: 'wrap', gap: 4 }}>
          {names.map(name => {
            const p = peopleMap.get(name);
            return (
              <div
                key={name}
                className="person-chip"
                onClick={onPersonClick && p ? (e) => { e.stopPropagation(); onPersonClick(p.id); } : undefined}
                style={{ cursor: onPersonClick && p ? 'pointer' : 'default' }}
              >
                <div className="dot" style={{ background: p?.color ?? 'var(--text-muted)' }} />
                {name}
                {isAdmin && removeBtn(() => handleRemove(name))}
              </div>
            );
          })}
          {names.length === 0 && isAdmin && <div className="slot-empty">{label}</div>}
        </div>
      </div>
      {open && isAdmin && (
        <div className="triage-picker-wrapper" onClick={e => e.stopPropagation()}>
          <CellPicker people={triagePeople} current={names} onSelect={handleAdd} onClose={() => setOpen(false)} />
          <button className="triage-picker-close" onClick={() => setOpen(false)}>Done</button>
        </div>
      )}
    </div>
  );
}

// ─── Section header shared style ───────────────
function SectionHeader({ children }) {
  return (
    <div style={{
      fontSize: 11, fontWeight: 700, letterSpacing: '0.09em',
      textTransform: 'uppercase', color: 'var(--text-secondary)',
      padding: '12px 16px 6px',
    }}>
      {children}
    </div>
  );
}

// ─── Triage day card ───────────────────────────
function TriageCard({ day, dayBoard, triagePeople, isAdmin, shiftOverrides, onSaveShift, onPersonClick, myName, searchQuery, allPeople, clinics, onUpdate }) {
  const firstRoleForPerson = useMemo(() => {
    const map = new Map();
    for (const role of ROLES) {
      for (const name of (dayBoard[role.key] ?? [])) {
        if (!map.has(name)) map.set(name, role.key);
      }
    }
    return map;
  }, [dayBoard]);

  return (
    <div className="clinic-card">
      {/* Header: just the day — section header above the grid says "Triage" */}
      <div className="clinic-card-header">
        <div className="clinic-card-header-row">
          <div className="clinic-card-title">{DAY_LABELS[day]}</div>
        </div>
      </div>

      {ROLES.map(role => (
        <RoleRow
          key={role.key}
          role={role}
          names={dayBoard[role.key] ?? []}
          day={day}
          people={triagePeople}
          isAdmin={isAdmin}
          myName={myName}
          searchQuery={searchQuery}
          onUpdate={(names) => onUpdate(day, role.key, names)}
          onPersonClick={onPersonClick}
          shiftOverrides={shiftOverrides}
          onSaveShift={onSaveShift}
          allPeople={allPeople}
          clinics={clinics}
          firstRoleForPerson={firstRoleForPerson}
        />
      ))}

      <div style={{ padding: '5px 12px 3px', fontSize: 10, fontWeight: 700, letterSpacing: '0.07em', color: 'var(--text-muted)', textTransform: 'uppercase', borderTop: '0.5px solid var(--border)' }}>
        Lunch
      </div>
      {LUNCH_ROWS.map(({ label, key }) => (
        <LunchMultiRow
          key={key}
          label={label}
          names={dayBoard[key] ?? []}
          day={day}
          triagePeople={triagePeople}
          isAdmin={isAdmin}
          onUpdate={(names) => onUpdate(day, key, names)}
          onPersonClick={onPersonClick}
          allPeople={allPeople}
          clinics={clinics}
        />
      ))}
    </div>
  );
}

// ─── Admin day card ────────────────────────────
function AdminCard({ day, dayBoard, adminPeople, isAdmin, onPersonClick, myName, searchQuery, allPeople, clinics, onUpdate, adminShiftOverrides, onSaveAdminShift }) {
  // First role each person appears in → show shift time only once per person
  const firstRoleForPerson = useMemo(() => {
    const map = new Map();
    for (const role of ADMIN_ROLES) {
      for (const name of (dayBoard[role.key] ?? [])) {
        if (!map.has(name)) map.set(name, role.key);
      }
    }
    return map;
  }, [dayBoard]);

  return (
    <div className="clinic-card">
      <div className="clinic-card-header">
        <div className="clinic-card-header-row">
          <div className="clinic-card-title">{DAY_LABELS[day]}</div>
        </div>
      </div>

      {ADMIN_ROLES.map(role => (
        <RoleRow
          key={role.key}
          role={role}
          names={dayBoard[role.key] ?? []}
          day={day}
          people={adminPeople}
          isAdmin={isAdmin}
          myName={myName}
          searchQuery={searchQuery}
          onUpdate={(names) => onUpdate(day, role.key, names)}
          onPersonClick={onPersonClick}
          shiftOverrides={adminShiftOverrides}
          onSaveShift={onSaveAdminShift}
          allPeople={allPeople}
          clinics={clinics}
          firstRoleForPerson={firstRoleForPerson}
          showShift={true}
        />
      ))}
    </div>
  );
}

// ─── TriageBoard ───────────────────────────────
export default function TriageBoard({ myName, searchQuery, onPersonClick, mobileDayIdx }) {
  const { data, isAdmin, triageData, saveTriageWeek, addLog, managerInitials } = useApp();

  const triagePeople = (data?.people ?? []).filter(p => p.staffType === 'triage');
  const adminPeople  = (data?.people ?? []).filter(p => p.staffType === 'administrative');

  const rawBoard = triageData ?? buildEmpty();
  const board = useMemo(() => {
    const out = { ...rawBoard };
    for (const d of DAYS) out[d] = normalizeDay(rawBoard[d]);
    return out;
  }, [rawBoard]);
  const shiftOverrides = rawBoard._shifts ?? {};

  // Admin schedule stored under _adminSchedule key inside triageData
  const rawAdminSchedule = rawBoard._adminSchedule ?? buildEmptyAdminSchedule();
  const adminSchedule = useMemo(() => {
    const out = {};
    for (const d of DAYS) out[d] = normalizeAdminDay(rawAdminSchedule[d]);
    return out;
  }, [rawAdminSchedule]);
  const adminShiftOverrides = rawBoard._adminShifts ?? {};

  const handleUpdate = useCallback(async (day, roleKey, names) => {
    await saveTriageWeek({
      ...rawBoard,
      [day]: { ...normalizeDay(rawBoard[day]), [roleKey]: names },
    });
  }, [rawBoard, saveTriageWeek]);

  const handleAdminUpdate = useCallback(async (day, roleKey, names) => {
    await saveTriageWeek({
      ...rawBoard,
      _adminSchedule: {
        ...rawAdminSchedule,
        [day]: { ...normalizeAdminDay(rawAdminSchedule[day]), [roleKey]: names },
      },
    });
  }, [rawBoard, rawAdminSchedule, saveTriageWeek]);

  const handleSaveAdminShift = useCallback(async (personName, day, start, end) => {
    const clearing = start == null && end == null;
    const next = {
      ...rawBoard,
      _adminShifts: {
        ...adminShiftOverrides,
        [personName]: {
          ...(adminShiftOverrides[personName] ?? {}),
          [day]: clearing ? undefined : { start, end },
        },
      },
    };
    if (clearing) delete next._adminShifts[personName][day];
    await saveTriageWeek(next);
  }, [rawBoard, adminShiftOverrides, saveTriageWeek]);

  const handleSaveShift = useCallback(async (personName, day, start, end) => {
    const clearing = start == null && end == null;
    const next = {
      ...rawBoard,
      _shifts: {
        ...shiftOverrides,
        [personName]: { ...(shiftOverrides[personName] ?? {}), [day]: clearing ? undefined : { start, end } },
      },
    };
    if (clearing) delete next._shifts[personName][day];
    await saveTriageWeek(next);
    const person = triagePeople.find(p => p.name === personName);
    const detail = clearing ? `Reset to default (${fmtShift(person?.shiftStart ?? null, person?.shiftEnd ?? null)})` : fmtShift(start, end);
    addLog({ action: `${personName} shift on ${day} set: ${detail}`, personName, day, detail, initials: managerInitials ?? undefined });
  }, [rawBoard, shiftOverrides, saveTriageWeek, addLog, managerInitials, triagePeople]);

  // ── Mobile ──────────────────────────────────
  if (mobileDayIdx != null) {
    const day = DAYS[mobileDayIdx];
    return (
      <div style={{ padding: '12px 12px 80px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        <SectionHeader>Triage</SectionHeader>
        <TriageCard
          day={day}
          dayBoard={board[day] ?? EMPTY_DAY()}
          triagePeople={triagePeople}
          isAdmin={isAdmin}
          shiftOverrides={shiftOverrides}
          onSaveShift={handleSaveShift}
          onPersonClick={onPersonClick}
          myName={myName}
          searchQuery={searchQuery}
          allPeople={data?.people ?? []}
          clinics={data?.clinics ?? []}
          onUpdate={handleUpdate}
        />
        {(isAdmin || adminPeople.length > 0) && (
          <>
            <SectionHeader>Admin</SectionHeader>
            <AdminCard
              day={day}
              dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
              adminPeople={adminPeople}
              isAdmin={isAdmin}
              onPersonClick={onPersonClick}
              myName={myName}
              searchQuery={searchQuery}
              allPeople={data?.people ?? []}
              clinics={data?.clinics ?? []}
              onUpdate={handleAdminUpdate}
              adminShiftOverrides={adminShiftOverrides}
              onSaveAdminShift={handleSaveAdminShift}
            />
          </>
        )}
      </div>
    );
  }

  // ── Desktop ──────────────────────────────────
  return (
    <div className="board-scroll">
      <SectionHeader>Triage</SectionHeader>
      <div className="triage-card-grid">
        {DAYS.map(day => (
          <TriageCard
            key={day}
            day={day}
            dayBoard={board[day] ?? EMPTY_DAY()}
            triagePeople={triagePeople}
            isAdmin={isAdmin}
            shiftOverrides={shiftOverrides}
            onSaveShift={handleSaveShift}
            onPersonClick={onPersonClick}
            myName={myName}
            searchQuery={searchQuery}
            allPeople={data?.people ?? []}
            clinics={data?.clinics ?? []}
            onUpdate={handleUpdate}
          />
        ))}
      </div>

      {(isAdmin || adminPeople.length > 0) && (
        <>
          <SectionHeader>Admin</SectionHeader>
          <div className="triage-card-grid">
            {DAYS.map(day => (
              <AdminCard
                key={day}
                day={day}
                dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
                adminPeople={adminPeople}
                isAdmin={isAdmin}
                onPersonClick={onPersonClick}
                myName={myName}
                searchQuery={searchQuery}
                allPeople={data?.people ?? []}
                clinics={data?.clinics ?? []}
                onUpdate={handleAdminUpdate}
              />
            ))}
          </div>
        </>
      )}

      {triagePeople.length === 0 && isAdmin && (
        <div className="triage-empty-state" style={{ padding: '0 16px' }}>
          No triage staff configured — add staff with Triage type in Setup
        </div>
      )}
    </div>
  );
}
