import { useState, useCallback, useMemo, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, AlertTriangle, Trash2 } from 'lucide-react';
import { useApp, isoWeek } from '../context/AppContext.jsx';
import { getConflictingRequests, getAbsencesOnDay, getRequestsOnDay, unavailableLabel } from '../utils/absenceUtils.js';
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
  { key: 'pointOfContact', label: 'Point of Contact',             multi: false },
  { key: 'scanning',       label: 'Scanning / Sorting / Records', multi: false },
  { key: 'npCalls',        label: 'NP Calls',                     multi: false },
  { key: 'phreesia',       label: 'Phreesia',                     multi: false },
  { key: 'triageOverflow', label: 'Triage & Overflow',            multi: true  },
  { key: 'npAttachments',  label: 'NP Attachments',               multi: false },
];

const LUNCH_ROWS = [
  { label: '(Lunch 12PM)', key: 'lunch12' },
  { label: '(Lunch 1PM)',  key: 'lunch1'  },
];

// ─── Surgery Scheduling roles ──────────────────
const SURGERY_ROLES = [
  { key: 'surgeryScheduling', label: 'Surgery Scheduling', multi: true },
];

// ─── Admin slot roles (6 individual slots) ─────
const ADMIN_SLOT_ROLES = [
  { key: 'admin1', label: 'Admin', multi: false },
  { key: 'admin2', label: 'Admin', multi: false },
  { key: 'admin3', label: 'Admin', multi: false },
  { key: 'admin4', label: 'Admin', multi: false },
  { key: 'admin5', label: 'Admin', multi: false },
  { key: 'admin6', label: 'Admin', multi: false },
];

const EMPTY_DAY = () => ({
  pointOfContact: [],
  scanning: [], npCalls: [], phreesia: [], triageOverflow: [], npAttachments: [],
  lunch12: [], lunch1: [],
});

const EMPTY_ADMIN_DAY = () => ({
  surgeryScheduling: [],
  admin1: [], admin2: [], admin3: [], admin4: [], admin5: [], admin6: [],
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
  const out = { ...EMPTY_ADMIN_DAY(), ...dayData };
  // Migrate old flat 'admin' array → admin1..4 individual slots
  if (Array.isArray(dayData.admin) && dayData.admin.length > 0) {
    const old = dayData.admin;
    if (!out.admin1?.length && old[0]) out.admin1 = [old[0]];
    if (!out.admin2?.length && old[1]) out.admin2 = [old[1]];
    if (!out.admin3?.length && old[2]) out.admin3 = [old[2]];
    if (!out.admin4?.length && old[3]) out.admin4 = [old[3]];
  }
  return out;
}

// ─── Portal picker hook — same pattern as SlotPopover ──
function usePortalPicker(triggerRef, onClose) {
  const contentRef = useRef(null);
  const [style, setStyle] = useState({ position: 'fixed', top: -9999, left: -9999, visibility: 'hidden', zIndex: 1000 });

  useLayoutEffect(() => {
    const trigger = triggerRef?.current;
    const content = contentRef.current;
    if (!trigger || !content) return;
    const tr = trigger.getBoundingClientRect();
    const pr = content.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const GAP = 4, EDGE = 8;
    const spaceBelow = vh - tr.bottom - GAP;
    const top = pr.height <= spaceBelow ? tr.bottom + GAP : Math.max(EDGE, tr.top - GAP - pr.height);
    const left = Math.min(Math.max(EDGE, tr.left), vw - pr.width - EDGE);
    setStyle({ position: 'fixed', top: Math.round(top), left: Math.round(left), visibility: 'visible', zIndex: 1000 });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const closeOnExternalScroll = (e) => {
      if (contentRef.current?.contains(e.target)) return;
      onClose();
    };
    window.addEventListener('scroll', closeOnExternalScroll, { capture: true, passive: true });
    window.addEventListener('resize', onClose, { passive: true });
    return () => {
      window.removeEventListener('scroll', closeOnExternalScroll, { capture: true });
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  useEffect(() => {
    const handler = (e) => { if (contentRef.current?.contains(e.target)) return; onClose(); };
    const keyHandler = (e) => { if (e.key === 'Escape') onClose(); };
    const t = setTimeout(() => {
      document.addEventListener('mousedown', handler);
      document.addEventListener('touchstart', handler, { passive: true });
      document.addEventListener('keydown', keyHandler);
    }, 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('touchstart', handler);
      document.removeEventListener('keydown', keyHandler);
    };
  }, [onClose]);

  return { style, contentRef };
}

// ─── Cell picker portal — matches SlotPopover UX ──
function CellPickerPortal({ triggerRef, people, current, onSelect, onRemove, onClose, day, assignedElsewhere }) {
  const { absences, weekMonday } = useApp();
  const { style, contentRef } = usePortalPicker(triggerRef, onClose);

  const assigned    = people.filter(p => current.includes(p.name));
  const notAssigned = people.filter(p => !current.includes(p.name));

  const available   = [];
  const unavailable = [];
  for (const p of notAssigned) {
    // Already assigned to another slot today — show as unavailable
    if (assignedElsewhere?.has(p.name)) {
      unavailable.push({ person: p, reason: 'Already assigned today', isRequest: false });
      continue;
    }
    const pKey = p.name.trim().toLowerCase();
    const dayAbsences = getAbsencesOnDay(pKey, day, weekMonday, absences ?? []);
    if (dayAbsences.length > 0) {
      unavailable.push({ person: p, reason: unavailableLabel(dayAbsences[0]), isRequest: false });
      continue;
    }
    const dayRequests = getRequestsOnDay(pKey, day, weekMonday, absences ?? []);
    if (dayRequests.length > 0) {
      unavailable.push({ person: p, reason: unavailableLabel(dayRequests[0]), isRequest: true });
      continue;
    }
    available.push(p);
  }

  return createPortal(
    <div ref={contentRef} className="popover" style={style} onClick={e => e.stopPropagation()}>
      {assigned.length > 0 && (
        <>
          <div className="popover-section-label">Assigned</div>
          {assigned.map(p => (
            <div key={p.id} className="popover-item current-person">
              <div className="dot" style={{ background: p.color ?? 'var(--text-muted)' }} />
              <span style={{ flex: 1 }}>{p.name}</span>
              {onRemove && (
                <button
                  className="btn btn-icon popover-remove"
                  style={{ minHeight: 'unset', padding: '2px 4px', gap: 0 }}
                  onClick={(e) => { e.stopPropagation(); onRemove(p.name); }}
                  title="Remove"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
          {(available.length > 0 || unavailable.length > 0) && <div className="popover-divider" />}
        </>
      )}
      {available.length > 0 && (
        <>
          <div className="popover-section-label">Staff</div>
          {available.map(p => (
            <div
              key={p.id}
              className="popover-item"
              style={{ cursor: 'pointer' }}
              onClick={() => onSelect(p.name)}
            >
              <div className="dot" style={{ background: p.color ?? 'var(--text-muted)' }} />
              <span style={{ flex: 1 }}>{p.name}</span>
            </div>
          ))}
        </>
      )}
      {unavailable.length > 0 && (
        <>
          <div className="popover-divider" />
          <div className="popover-section-label">Unavailable</div>
          {unavailable.map(({ person: p, reason, isRequest }) => (
            <div key={p.id} className="popover-item" style={{ opacity: isRequest ? 0.6 : 0.4, cursor: 'default' }}>
              <div className="dot" style={{ background: isRequest ? '#d97706' : (p.color ?? 'var(--text-muted)') }} />
              <span style={{ flex: 1 }}>{p.name}</span>
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{reason}</span>
            </div>
          ))}
        </>
      )}
      {assigned.length === 0 && available.length === 0 && unavailable.length === 0 && (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '8px', textAlign: 'center', fontStyle: 'italic' }}>
          No staff available
        </div>
      )}
    </div>,
    document.body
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
        {onRemove && (
          <button
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 0 0 2px', display: 'flex', alignItems: 'center', flexShrink: 0 }}
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            title="Remove"
          >×</button>
        )}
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

// ─── Generic multi/single person role row ───────
function RoleRow({ role, names, day, people, isAdmin, myName, searchQuery, onUpdate, onPersonClick, shiftOverrides, onSaveShift, allPeople, clinics, firstRoleForPerson, showShift = true, assignedElsewhere }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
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
    <div className="slot-block">
      <div
        ref={triggerRef}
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
        <CellPickerPortal
          triggerRef={triggerRef}
          people={people}
          current={names}
          onSelect={handleSelect}
          onRemove={handleRemove}
          onClose={() => setOpen(false)}
          day={day}
          assignedElsewhere={assignedElsewhere}
        />
      )}
    </div>
  );
}

// ─── Lunch multi-person row ────────────────────
function LunchMultiRow({ label, names, day, triagePeople, isAdmin, onUpdate, onPersonClick, allPeople, clinics }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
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
    <div className="slot-block">
      <div
        ref={triggerRef}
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
                {isAdmin && (
                  <button
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 14, lineHeight: 1, padding: '0 0 0 2px', display: 'flex', alignItems: 'center', flexShrink: 0 }}
                    onClick={(e) => { e.stopPropagation(); handleRemove(name); }}
                    title="Remove"
                  >×</button>
                )}
              </div>
            );
          })}
          {names.length === 0 && isAdmin && <div className="slot-empty">{label}</div>}
        </div>
      </div>
      {open && isAdmin && (
        <CellPickerPortal
          triggerRef={triggerRef}
          people={triagePeople}
          current={names}
          onSelect={handleAdd}
          onRemove={handleRemove}
          onClose={() => setOpen(false)}
          day={day}
        />
      )}
    </div>
  );
}

// ─── Section header ─────────────────────────────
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

// ─── Surgery Scheduling day card ───────────────
function SurgeryCard({ day, dayBoard, adminPeople, isAdmin, onPersonClick, myName, searchQuery, allPeople, clinics, onUpdate, adminShiftOverrides, onSaveAdminShift }) {
  const firstRoleForPerson = useMemo(() => {
    const map = new Map();
    for (const role of SURGERY_ROLES) {
      for (const name of (dayBoard[role.key] ?? [])) {
        if (!map.has(name)) map.set(name, role.key);
      }
    }
    return map;
  }, [dayBoard]);

  const allAssignedToday = useMemo(() => new Set([
    ...(dayBoard.surgeryScheduling ?? []),
    ...ADMIN_SLOT_ROLES.flatMap(r => dayBoard[r.key] ?? []),
  ]), [dayBoard]);

  return (
    <div className="clinic-card">
      {SURGERY_ROLES.map(role => {
        const thisSlotNames = new Set(dayBoard[role.key] ?? []);
        const assignedElsewhere = new Set([...allAssignedToday].filter(n => !thisSlotNames.has(n)));
        return (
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
            assignedElsewhere={assignedElsewhere}
          />
        );
      })}
    </div>
  );
}

// ─── Admin slots day card (4 individual slots) ──
function AdminSlotsCard({ day, dayBoard, adminPeople, isAdmin, onPersonClick, myName, searchQuery, allPeople, clinics, onUpdate, adminShiftOverrides, onSaveAdminShift }) {
  const firstRoleForPerson = useMemo(() => {
    const map = new Map();
    for (const role of ADMIN_SLOT_ROLES) {
      const names = dayBoard[role.key] ?? [];
      for (const name of names) {
        if (!map.has(name)) map.set(name, role.key);
      }
    }
    return map;
  }, [dayBoard]);

  // All names assigned anywhere in this day's admin section (surgery + all admin slots)
  const allAssignedToday = useMemo(() => new Set([
    ...(dayBoard.surgeryScheduling ?? []),
    ...ADMIN_SLOT_ROLES.flatMap(r => dayBoard[r.key] ?? []),
  ]), [dayBoard]);

  return (
    <div className="clinic-card">
      {ADMIN_SLOT_ROLES.map(role => {
        // Exclude names already in THIS slot — they show in "Assigned" section
        const thisSlotNames = new Set(dayBoard[role.key] ?? []);
        const assignedElsewhere = new Set([...allAssignedToday].filter(n => !thisSlotNames.has(n)));
        return (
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
            assignedElsewhere={assignedElsewhere}
          />
        );
      })}
    </div>
  );
}

// ─── TriageBoard ───────────────────────────────
export default function TriageBoard({ myName, searchQuery, onPersonClick, mobileDayIdx }) {
  const { data, isAdmin, triageData, saveTriageWeek, addLog, managerInitials, weekMonday, currentWeek } = useApp();

  const triagePeople    = (data?.people ?? []).filter(p => p.staffType === 'triage');
  const adminPeople     = (data?.people ?? []).filter(p => p.staffType === 'administrative');
  // Surgery Scheduling card shows staff with that role; Admin slots shows all admin staff
  const surgeryPeople   = adminPeople.filter(p => (p.roles ?? []).includes('Surgery Scheduling'));
  const adminSlotPeople = adminPeople;

  const rawBoard = triageData ?? buildEmpty();
  const board = useMemo(() => {
    const out = { ...rawBoard };
    for (const d of DAYS) out[d] = normalizeDay(rawBoard[d]);
    return out;
  }, [rawBoard]);
  const shiftOverrides = rawBoard._shifts ?? {};

  const rawAdminSchedule = rawBoard._adminSchedule ?? buildEmptyAdminSchedule();
  const adminSchedule = useMemo(() => {
    const out = {};
    for (const d of DAYS) out[d] = normalizeAdminDay(rawAdminSchedule[d]);
    return out;
  }, [rawAdminSchedule]);
  const adminShiftOverrides = rawBoard._adminShifts ?? {};

  // Today's column — same logic as Board.jsx
  const todayDay = (() => {
    const now = new Date();
    if (currentWeek !== isoWeek(now)) return null;
    const dow = now.getDay();
    return (dow >= 1 && dow <= 5) ? DAYS[dow - 1] : null;
  })();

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

  const showAdminSections = isAdmin || adminPeople.length > 0;

  // ── Day header strip (matches clinic board) ──
  const DayHeaderStrip = () => (
    <div className="board-day-headers" style={{ flexShrink: 0 }}>
      <div className="board-day-headers-inner">
        {DAYS.map((day, idx) => {
          const d = new Date(weekMonday);
          d.setUTCDate(weekMonday.getUTCDate() + idx);
          const dateLabel = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
          const isToday = day === todayDay;
          return (
            <div key={day} className={`col-header${isToday ? ' col-header--today' : ''}`}>
              <div className="col-header-day">{DAY_LABELS[day]}</div>
              <div className="col-header-date">{dateLabel}</div>
            </div>
          );
        })}
      </div>
    </div>
  );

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
        {showAdminSections && (
          <>
            <SectionHeader>Surgery Scheduling</SectionHeader>
            <SurgeryCard
              day={day}
              dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
              adminPeople={surgeryPeople}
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
            <SectionHeader>Admin</SectionHeader>
            <AdminSlotsCard
              day={day}
              dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
              adminPeople={adminSlotPeople}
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
    <>
      <DayHeaderStrip />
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

        {showAdminSections && (
          <>
            <SectionHeader>Surgery Scheduling</SectionHeader>
            <div className="triage-card-grid">
              {DAYS.map(day => (
                <SurgeryCard
                  key={day}
                  day={day}
                  dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
                  adminPeople={surgeryPeople}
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
              ))}
            </div>

            <SectionHeader>Admin</SectionHeader>
            <div className="triage-card-grid">
              {DAYS.map(day => (
                <AdminSlotsCard
                  key={day}
                  day={day}
                  dayBoard={adminSchedule[day] ?? EMPTY_ADMIN_DAY()}
                  adminPeople={adminSlotPeople}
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
    </>
  );
}
