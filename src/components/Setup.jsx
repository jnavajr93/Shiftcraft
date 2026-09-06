import { useState, useCallback, useEffect, useRef } from 'react';
import { Trash2, Plus, Pencil, GripVertical, X, Upload, ArrowLeft, PhoneCall, AlertTriangle, CheckCircle, Search, ArrowUpDown } from 'lucide-react';
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import {
  SortableContext, verticalListSortingStrategy, useSortable, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useApp } from '../context/AppContext.jsx';
import { TimeRangePicker } from './TimeRangePicker.jsx';
import {
  generateId, DAYS, minutesToTime, ROLES, EMPLOYMENT_TYPES, SKILLS, ADMIN_SKILLS,
  ACCOMMODATION_TYPES, EARLY_LEAVE_REASONS, accommodationLabel,
} from '../data/seed.js';
import { checkExactDuplicate, findNearMatches, rosterHealthCheck } from '../utils/rosterValidation.js';
import ClinicConfig from './ClinicConfig.jsx';

const EXPORT_VERSION = 'shiftcraft-v1';

const GRADE_OPTIONS = ['A', 'B', 'C', 'T'];
const TRIAGE_SKILLS = ['Scanning/Sorting/Records', 'NP Calls', 'Phressia', 'Triage & Overflow', 'NP Attachments'];

const toTimeInput = (min) => {
  if (min == null) return '';
  const h = String(Math.floor(min / 60)).padStart(2, '0');
  const m = String(min % 60).padStart(2, '0');
  return `${h}:${m}`;
};
const fromTimeInput = (str) => {
  if (!str) return null;
  const [h, m] = str.split(':').map(Number);
  return h * 60 + (m || 0);
};
const PRESET_COLORS = [
  // Blues
  '#2563eb','#1d4ed8','#1e40af','#3b82f6','#60a5fa','#0284c7','#0369a1','#075985',
  // Teals / Cyans
  '#0891b2','#0e7490','#155e75','#0d9488','#0f766e','#134e4a','#06b6d4','#22d3ee',
  // Greens
  '#16a34a','#15803d','#166534','#65a30d','#4d7c0f','#3f6212','#22c55e','#86efac',
  // Purples / Violets
  '#9333ea','#7c3aed','#6d28d9','#7e22ce','#5b21b6','#4c1d95','#a855f7','#c084fc',
  // Pinks / Roses
  '#db2777','#be185d','#9d174d','#c026d3','#a21caf','#86198f','#ec4899','#f472b6',
  // Reds / Oranges
  '#dc2626','#b91c1c','#991b1b','#ea580c','#c2410c','#9a3412','#f97316','#fb923c',
  // Ambers / Browns
  '#b45309','#92400e','#78350f','#d97706','#f59e0b','#fbbf24',
  // Slates / Indigos
  '#4338ca','#3730a3','#312e81','#6366f1','#818cf8','#475569','#334155',
];

const DEFAULT_HOURS = { 'Full-time': 38, 'Part-time': 32, 'PRN': 0 };

function toggleArr(arr, item) {
  return arr.includes(item) ? arr.filter(x => x !== item) : [...arr, item];
}

// lockedTo entries can be plain strings ("Dr. B") or objects ({ provider, slot }).
// These helpers unify the two formats for pill display and toggle.
function lockedToHasProvider(lockedTo, providerName) {
  return (lockedTo ?? []).some(e => (typeof e === 'string' ? e : e.provider) === providerName);
}
function lockedToToggleProvider(lockedTo, providerName) {
  const arr = lockedTo ?? [];
  const has = lockedToHasProvider(arr, providerName);
  if (has) return arr.filter(e => (typeof e === 'string' ? e : e.provider) !== providerName);
  return [...arr, providerName]; // UI always adds plain strings; objects come from seed/migration
}

// ─── Availability Constraints ─────────────────
function AvailabilityConstraints({ windows, daysOff, onChange }) {
  const constrainedDays = Object.keys(windows).filter(
    d => windows[d] && (windows[d].startNotBefore != null || windows[d].endNoLater != null)
  );

  const parseTime = (str) => {
    if (!str) return null;
    const [h, m] = str.split(':').map(Number);
    return h * 60 + (m || 0);
  };

  const toInputVal = (min) => {
    if (min == null) return '';
    const h = String(Math.floor(min / 60)).padStart(2, '0');
    const m = String(min % 60).padStart(2, '0');
    return `${h}:${m}`;
  };

  const addConstraint = () => {
    const available = DAYS.filter(d => !daysOff.includes(d) && !constrainedDays.includes(d));
    if (available.length === 0) return;
    const day = available[0];
    onChange({ ...windows, [day]: { startNotBefore: null, endNoLater: null } });
  };

  const removeConstraint = (day) => {
    const next = { ...windows };
    delete next[day];
    onChange(next);
  };

  const setField = (day, field, val) => {
    onChange({ ...windows, [day]: { ...(windows[day] ?? {}), [field]: val } });
  };

  const changeDay = (oldDay, newDay) => {
    const next = { ...windows };
    next[newDay] = next[oldDay];
    delete next[oldDay];
    onChange(next);
  };

  const availableDaysForRow = (currentDay) =>
    DAYS.filter(d => !daysOff.includes(d) && (d === currentDay || !constrainedDays.includes(d)));

  return (
    <div className="avail-constraints">
      {constrainedDays.map(day => (
        <div key={day} className="avail-constraint-row">
          <select
            className="form-input avail-day-select"
            value={day}
            onChange={e => changeDay(day, e.target.value)}
          >
            {availableDaysForRow(day).map(d => <option key={d}>{d}</option>)}
          </select>
          <input
            type="time"
            className="form-input avail-time-input"
            value={toInputVal(windows[day]?.startNotBefore)}
            onChange={e => setField(day, 'startNotBefore', parseTime(e.target.value) || null)}
            title="Start not before"
          />
          <span className="avail-sep">–</span>
          <input
            type="time"
            className="form-input avail-time-input"
            value={toInputVal(windows[day]?.endNoLater)}
            onChange={e => setField(day, 'endNoLater', parseTime(e.target.value) || null)}
            title="End no later"
          />
          <button
            className="btn btn-icon"
            style={{ minHeight: 32, padding: 4 }}
            onClick={() => removeConstraint(day)}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      {DAYS.filter(d => !daysOff.includes(d) && !constrainedDays.includes(d)).length > 0 && (
        <button
          className="btn"
          style={{ minHeight: 30, fontSize: 12, marginTop: constrainedDays.length > 0 ? 4 : 0 }}
          onClick={addConstraint}
        >
          <Plus size={12} /> Add Availability Constraint
        </button>
      )}
    </div>
  );
}

// ─── Add Accommodation Form ───────────────────
function AddAccommodationForm({ locations, providers, onAdd, onCancel }) {
  const [type, setType] = useState('');
  const [day, setDay] = useState('Mon');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('personal');
  const [locationId, setLocationId] = useState(locations[0] ?? '');

  const parseTime = (str) => {
    if (!str) return null;
    const [h, m] = str.split(':').map(Number);
    return h * 60 + (m || 0);
  };

  const handleAdd = () => {
    if (!type) return;
    let acc;
    if (type === 'extended_lunch')
      acc = { type, day, start: parseTime(start), end: parseTime(end) };
    else if (type === 'early_leave')
      acc = { type, day, endTime: parseTime(end), reason };
    else if (type === 'no_half_days')
      acc = { type, locationId };
    else if (type === 'no_back_to_back_locations')
      acc = { type };
    else if (type === 'late_start')
      acc = { type, day, startTime: parseTime(start), reason };
    if (acc) onAdd(acc);
  };

  const typeLabels = {
    extended_lunch: 'Extended lunch',
    early_leave: 'Leave early',
    no_half_days: 'No half days at location',
    no_back_to_back_locations: 'No back-to-back locations',
    late_start: 'Late start',
  };

  const needsDay = ['extended_lunch', 'early_leave', 'late_start'].includes(type);
  const needsStart = ['extended_lunch', 'late_start'].includes(type);
  const needsEnd = ['extended_lunch', 'early_leave'].includes(type);
  const needsReason = ['early_leave', 'late_start'].includes(type);
  const needsLocation = type === 'no_half_days';

  return (
    <div className="accommodation-form">
      <div className="form-group">
        <label className="form-label">Type</label>
        <select className="form-input" value={type} onChange={e => setType(e.target.value)}>
          <option value="">Select Type…</option>
          {ACCOMMODATION_TYPES.map(t => (
            <option key={t} value={t}>{typeLabels[t]}</option>
          ))}
        </select>
      </div>
      {needsDay && (
        <div className="form-group">
          <label className="form-label">Day</label>
          <select className="form-input" value={day} onChange={e => setDay(e.target.value)}>
            <option value="*">All Days</option>
            {DAYS.map(d => <option key={d}>{d}</option>)}
          </select>
        </div>
      )}
      {needsStart && (
        <div className="form-group">
          <label className="form-label">{type === 'late_start' ? 'Start Time' : 'Lunch Start'}</label>
          <input type="time" className="form-input" value={start} onChange={e => setStart(e.target.value)} />
        </div>
      )}
      {needsEnd && (
        <div className="form-group">
          <label className="form-label">{type === 'early_leave' ? 'Leave By' : 'Lunch End'}</label>
          <input type="time" className="form-input" value={end} onChange={e => setEnd(e.target.value)} />
        </div>
      )}
      {needsReason && (
        <div className="form-group">
          <label className="form-label">Reason</label>
          <select className="form-input" value={reason} onChange={e => setReason(e.target.value)}>
            {EARLY_LEAVE_REASONS.map(r => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </div>
      )}
      {needsLocation && (
        <div className="form-group">
          <label className="form-label">Location</label>
          <select className="form-input" value={locationId} onChange={e => setLocationId(e.target.value)}>
            {locations.map(l => <option key={l}>{l}</option>)}
          </select>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        <button className="btn btn-primary" style={{ minHeight: 36, fontSize: 13 }} onClick={handleAdd} disabled={!type}>
          Add
        </button>
        <button className="btn" style={{ minHeight: 36, fontSize: 13 }} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Person Card (sortable) ───────────────────
function PersonCard({ person, providers, locations }) {
  const { updatePerson, deletePerson, data } = useApp();
  const [showAccForm, setShowAccForm] = useState(false);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const savedTimerRef = useRef(null);
  const colorPickerRef = useRef(null);
  useEffect(() => {
    if (!showColorPicker) return;
    function onDown(e) {
      if (colorPickerRef.current && !colorPickerRef.current.contains(e.target)) {
        setShowColorPicker(false);
      }
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showColorPicker]);
  const triggerSaved = () => {
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setSavedFlash(true);
    savedTimerRef.current = setTimeout(() => setSavedFlash(false), 2000);
  };
  const up = (field, value) => { updatePerson(person.id, { [field]: value }); triggerSaved(); };

  // ── Name edit state ──
  const [editName, setEditName] = useState(person.name);
  const [nameError, setNameError] = useState('');
  const [nearMatchWarning, setNearMatchWarning] = useState(null); // { matches, pendingName } | null

  // Sync if an external realtime update changes the person's name while not focused
  useEffect(() => { setEditName(person.name); }, [person.name]);

  const commitName = (value, skipNearMatch = false) => {
    const trimmed = value.trim();
    if (!trimmed) {
      setEditName(person.name);
      setNameError('');
      setNearMatchWarning(null);
      return;
    }
    if (trimmed === person.name) {
      setNameError('');
      setNearMatchWarning(null);
      return;
    }
    const dup = checkExactDuplicate(trimmed, person.staffType, data.people, person.id);
    if (dup === 'same-role') {
      const role = person.staffType === 'admin' ? 'Front Desk' : person.staffType === 'triage' ? 'Triage' : person.staffType === 'administrative' ? 'Admin' : 'Tech';
      setNameError(`A ${role} staff member named "${trimmed}" already exists`);
      setEditName(person.name);
      setNearMatchWarning(null);
      return;
    }
    if (!skipNearMatch) {
      const near = findNearMatches(trimmed, data.people, person.id);
      if (near.length > 0) {
        setNearMatchWarning({ matches: near, pendingName: trimmed });
        return;
      }
    }
    up('name', trimmed);
    setNameError('');
    setNearMatchWarning(null);
  };

  const {
    attributes, listeners, setNodeRef, transform, transition, isDragging,
  } = useSortable({ id: person.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  const confirmDelete = () => {
    if (confirm(`Remove ${person.name} from all schedules?`)) deletePerson(person.id);
  };

  const addAccommodation = (acc) => {
    up('accommodations', [...(person.accommodations ?? []), acc]);
    setShowAccForm(false);
  };

  const removeAccommodation = (i) => {
    up('accommodations', person.accommodations.filter((_, idx) => idx !== i));
  };

  const togglePrefLocation = (loc) => {
    const cur = person.preferredLocations ?? [];
    if (cur.includes(loc)) {
      up('preferredLocations', cur.filter(l => l !== loc));
    } else {
      up('preferredLocations', [...cur, loc]);
    }
  };

  return (
    <div ref={setNodeRef} style={style} className="person-setup-card">
      {/* Header: drag handle + color + name + delete */}
      <div className="person-setup-header">
        <button
          className="drag-handle"
          {...listeners}
          {...attributes}
          tabIndex={-1}
          title="Drag to reorder"
        >
          <GripVertical size={16} />
        </button>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <div
            className="color-swatch"
            style={{ background: person.color, cursor: 'pointer' }}
            onClick={() => setShowColorPicker(s => !s)}
            title="Change color"
          />
          {showColorPicker && (() => {
            const takenColors = new Set(data.people.filter(p => p.id !== person.id).map(p => p.color));
            return (
              <div
                ref={colorPickerRef}
                style={{
                  position: 'absolute', top: '100%', left: 0, zIndex: 300, marginTop: 4,
                  background: 'var(--bg-elevated)', border: '0.5px solid var(--border-strong)',
                  borderRadius: 8, padding: 8, display: 'flex', flexWrap: 'wrap', gap: 6, width: 164,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.22)',
                }}
                onClick={e => e.stopPropagation()}
              >
                {PRESET_COLORS.filter(c => !takenColors.has(c) || c === person.color).map(c => (
                  <button
                    key={c}
                    onClick={() => { up('color', c); setShowColorPicker(false); }}
                    title={c}
                    style={{
                      width: 24, height: 24, borderRadius: '50%', background: c,
                      border: person.color === c ? '2.5px solid var(--text-primary)' : '2px solid transparent',
                      outline: person.color === c ? '2px solid var(--bg-elevated)' : 'none',
                      outlineOffset: -4, cursor: 'pointer', flexShrink: 0,
                      boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)',
                    }}
                  />
                ))}
              </div>
            );
          })()}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <input
            className={`form-input${nameError ? ' input-error' : ''}`}
            style={{ fontWeight: 500, width: '100%' }}
            value={editName}
            onChange={e => { setEditName(e.target.value); setNameError(''); setNearMatchWarning(null); }}
            onBlur={e => commitName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.target.blur(); }
              if (e.key === 'Escape') { setEditName(person.name); setNameError(''); setNearMatchWarning(null); e.target.blur(); }
            }}
            placeholder="Name"
          />
          {nameError && (
            <div style={{ fontSize: 11, color: 'var(--red)', marginTop: 3 }}>{nameError}</div>
          )}
          {nearMatchWarning && (
            <div style={{ fontSize: 11, color: 'var(--amber, #b45309)', marginTop: 3, lineHeight: 1.4 }}>
              A staff member named &quot;{nearMatchWarning.matches[0].person.name}&quot; already exists — is this a different person?{' '}
              <button
                className="btn"
                style={{ fontSize: 11, padding: '1px 6px', minHeight: 'unset', marginLeft: 4 }}
                onClick={() => commitName(nearMatchWarning.pendingName, true)}
              >
                Keep Name
              </button>
              <button
                className="btn"
                style={{ fontSize: 11, padding: '1px 6px', minHeight: 'unset', marginLeft: 4 }}
                onClick={() => { setEditName(person.name); setNearMatchWarning(null); }}
              >
                Revert
              </button>
            </div>
          )}
        </div>
        <button className="btn btn-icon btn-danger" onClick={confirmDelete} style={{ minHeight: 36 }}>
          <Trash2 size={15} />
        </button>
      </div>

      {/* Employment type + On Call eligibility (tech only) on same row */}
      <div className="form-group">
        <label className="form-label">Employment</label>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {EMPLOYMENT_TYPES.map(et => (
            <button
              key={et}
              className={`pill small${person.employmentType === et ? ' active' : ''}`}
              onClick={() => updatePerson(person.id, { employmentType: et, targetHours: DEFAULT_HOURS[et] ?? 0 })}
            >
              {et}
            </button>
          ))}
          {person.staffType !== 'admin' && person.staffType !== 'administrative' && (
            <button
              className={`pill small${person.roles.includes('On Call') ? ' pill-oncall-active' : ''}`}
              style={{ display: 'flex', alignItems: 'center', gap: 4 }}
              onClick={() => up('roles', toggleArr(person.roles, 'On Call'))}
            >
              <PhoneCall size={10} />
              On Call
            </button>
          )}
        </div>
      </div>

      {/* Grade */}
      <div className="form-group">
        <label className="form-label">Grade</label>
        <div className="grade-picker">
          {GRADE_OPTIONS.map(g => (
            <button
              key={g}
              className={`grade-pill ${g}${person.grade === g ? ' active' : ''}`}
              onClick={() => up('grade', person.grade === g ? null : g)}
            >{g}</button>
          ))}
          <button
            className="grade-pill"
            onClick={() => up('grade', null)}
          >—</button>
        </div>
      </div>

      {/* Default shift hours — hidden for triage (and all other types) */}
      {false && person.staffType === 'triage' && (
        <div className="form-group">
          <label className="form-label">Default Shift Hours</label>
          <TimeRangePicker
            defaultStart={person.shiftStart ?? null}
            defaultEnd={person.shiftEnd ?? null}
            defaultEndIsClose={false}
            onSave={(s, e) => {
              up('shiftStart', s ?? null);
              up('shiftEnd', typeof e === 'number' ? e : null);
            }}
          />
        </div>
      )}

      {/* Roles — tech only */}
      {(person.staffType ?? 'tech') === 'tech' && (
        <div className="form-group">
          <label className="form-label">Roles <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(first = primary)</span></label>
          <div className="pill-group">
            {ROLES.map(r => {
              const idx = person.roles.indexOf(r);
              const isActive = idx !== -1;
              return (
                <button
                  key={r}
                  className={`pill${isActive ? ' active' : ''}`}
                  onClick={() => up('roles', toggleArr(person.roles, r))}
                >
                  {isActive ? `${idx + 1}. ` : ''}{r}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Roles — administrative only (Surgery Scheduling flag) */}
      {person.staffType === 'administrative' && (
        <div className="form-group">
          <label className="form-label">Roles</label>
          <div className="pill-group">
            {['Surgery Scheduling'].map(r => {
              const isActive = (person.roles ?? []).includes(r);
              return (
                <button
                  key={r}
                  className={`pill${isActive ? ' active' : ''}`}
                  onClick={() => up('roles', isActive ? (person.roles ?? []).filter(x => x !== r) : [...(person.roles ?? []), r])}
                >
                  {r}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Skills — tech (general) or triage (specific); hidden for admin/administrative */}
      {person.staffType !== 'admin' && person.staffType !== 'administrative' && (
        <div className="form-group">
          <label className="form-label">Skills</label>
          <div className="pill-group">
            {(person.staffType === 'triage' ? TRIAGE_SKILLS : SKILLS).map(s => (
              <button
                key={s}
                className={`pill small${(person.skills ?? []).includes(s) ? ' active' : ''}`}
                onClick={() => up('skills', toggleArr(person.skills ?? [], s))}
              >{s}</button>
            ))}
          </div>
        </div>
      )}

      {/* Preferred locations — tech only (not FD/admin, triage, or administrative) */}
      {(person.staffType ?? 'tech') === 'tech' && (
        <div className="form-group">
          <label className="form-label">Preferred Locations <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(first = top)</span></label>
          <div className="pill-group">
            {locations.map(l => {
              const idx = (person.preferredLocations ?? []).indexOf(l);
              const isActive = idx !== -1;
              return (
                <button
                  key={l}
                  className={`pill small${isActive ? ' active' : ''}`}
                  onClick={() => togglePrefLocation(l)}
                >
                  {isActive ? `${idx + 1}. ` : ''}{l}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Locked to — tech only (not FD/admin, triage, or administrative) */}
      {(person.staffType ?? 'tech') === 'tech' && (
        <div className="form-group">
          <label className="form-label">Locked to Provider <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(none = flexible)</span></label>
          <div className="pill-group">
            {providers.map(p => (
              <button
                key={p.name}
                className={`pill small${lockedToHasProvider(person.lockedTo, p.name) ? ' active' : ''}`}
                onClick={() => up('lockedTo', lockedToToggleProvider(person.lockedTo, p.name))}
              >{p.name}</button>
            ))}
          </div>
        </div>
      )}

      {/* Days off */}
      <div className="form-group">
        <label className="form-label">Days Off</label>
        <div className="pill-group">
          {DAYS.map(d => (
            <button
              key={d}
              className={`pill small daysoff${(person.daysOff ?? []).includes(d) ? ' active' : ''}`}
              onClick={() => up('daysOff', toggleArr(person.daysOff ?? [], d))}
            >{d}</button>
          ))}
        </div>
      </div>

      {/* Availability windows — not shown for administrative, triage, admin (front desk), or tech */}
      {false && person.staffType !== 'administrative' && (
        <div className="form-group">
          <label className="form-label">Availability Windows</label>
          <AvailabilityConstraints
            windows={person.availabilityWindows ?? {}}
            daysOff={person.daysOff ?? []}
            onChange={(w) => up('availabilityWindows', w)}
          />
        </div>
      )}

      {/* Accommodations — not shown for any staff type */}
      {false && person.staffType !== 'administrative' && (
        <div className="form-group">
          <label className="form-label">Accommodations</label>
          {(person.accommodations ?? []).length > 0 && (
            <div className="accommodation-list">
              {person.accommodations.map((acc, i) => (
                <div key={i} className="accommodation-item">
                  <span style={{ fontSize: 12, flex: 1 }}>{accommodationLabel(acc)}</span>
                  <button
                    className="btn btn-icon"
                    style={{ minHeight: 24, padding: 3 }}
                    onClick={() => removeAccommodation(i)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {showAccForm ? (
            <AddAccommodationForm
              locations={locations}
              providers={providers}
              onAdd={addAccommodation}
              onCancel={() => setShowAccForm(false)}
            />
          ) : (
            <button
              className="btn"
              style={{ minHeight: 32, fontSize: 12, marginTop: 4 }}
              onClick={() => setShowAccForm(true)}
            >
              <Plus size={13} /> Add Accommodation
            </button>
          )}
        </div>
      )}

      {/* Target hours */}
      <div className="form-group">
        <label className="form-label">Target Hours / Week</label>
        <input
          className="form-input"
          type="number" min="0" max="80"
          value={person.targetHours ?? 40}
          onChange={e => up('targetHours', Number(e.target.value))}
          style={{ width: 100 }}
        />
      </div>

      {/* Save confirmation */}
      <button
        className="btn btn-pill"
        style={{
          width: '100%', minHeight: 32, fontSize: 12, marginTop: 4,
          background: savedFlash ? '#22c55e' : undefined,
          color: savedFlash ? '#fff' : undefined,
          borderColor: savedFlash ? '#22c55e' : undefined,
          transition: 'background 0.25s, color 0.25s, border-color 0.25s',
        }}
        onClick={triggerSaved}
      >
        {savedFlash ? <><CheckCircle size={12} /> Saved</> : 'Save'}
      </button>
    </div>
  );
}

// ─── Add Person Modal ────────────────────────
function AddPersonModal({ onClose, existingPeople, providers, locations, defaultStaffType = 'tech' }) {
  const { addPerson, updatePerson, addLog, managerInitials } = useApp();

  const takenColorsAdd = new Set(existingPeople.map(p => p.color));
  const defaultColor = PRESET_COLORS.find(c => !takenColorsAdd.has(c)) ?? PRESET_COLORS[0];

  const [form, setForm] = useState({
    name: '',
    color: defaultColor,
    employmentType: 'Full-time',
    grade: null,
    staffType: defaultStaffType,
    roles: [],
    skills: [],
    clearedLocations: [],
    preferredLocations: [],
    lockedTo: [],
    daysOff: [],
    targetHours: 38,
    shiftStart: null,
    shiftEnd: null,
  });
  const [nameError, setNameError] = useState('');
  const [shake, setShake] = useState(false);
  const [linkPerson, setLinkPerson] = useState(false);
  const [nearMatchWarning, setNearMatchWarning] = useState([]); // non-blocking near-match warning

  // Detect same-name persons in OTHER staff types (enables the link checkbox)
  const trimmedNameLower = form.name.trim().toLowerCase();
  const matchingOtherTypes = trimmedNameLower
    ? existingPeople.filter(p =>
        p.name.trim().toLowerCase() === trimmedNameLower &&
        (p.staffType ?? 'tech') !== (form.staffType ?? 'tech')
      )
    : [];
  // Primary match for linking (first found); linking is 1-to-1 per pair
  const matchingOtherType = matchingOtherTypes[0] ?? null;

  const set = (field, val) => setForm(f => ({ ...f, [field]: val }));
  const setEmploymentType = (et) => setForm(f => ({ ...f, employmentType: et, targetHours: DEFAULT_HOURS[et] ?? 0 }));

  const togglePrefLocation = (loc) => {
    const cur = form.preferredLocations;
    set('preferredLocations', cur.includes(loc) ? cur.filter(l => l !== loc) : [...cur, loc]);
  };

  const validate = () => {
    const trimmed = form.name.trim();
    if (!trimmed) {
      setNameError('Name is required');
      triggerShake();
      return false;
    }
    const dup = checkExactDuplicate(trimmed, form.staffType, existingPeople);
    if (dup === 'same-role') {
      const role = form.staffType === 'admin' ? 'Front Desk' : form.staffType === 'triage' ? 'Triage' : form.staffType === 'administrative' ? 'Admin' : 'Tech';
      setNameError(`A ${role} staff member with this name already exists`);
      triggerShake();
      return false;
    }
    return true;
  };

  const triggerShake = () => {
    setShake(true);
    setTimeout(() => setShake(false), 400);
  };

  const handleSave = (skipNearMatch = false) => {
    if (!validate()) return;
    if (!skipNearMatch) {
      const near = findNearMatches(form.name.trim(), existingPeople);
      if (near.length > 0) {
        setNearMatchWarning(near);
        return;
      }
    }
    setNearMatchWarning([]);
    const shouldLink = linkPerson && !!matchingOtherType;
    const newId = generateId();
    const person = {
      id: newId,
      name: form.name.trim(),
      color: form.color,
      employmentType: form.employmentType,
      grade: form.grade,
      staffType: form.staffType,
      roles: form.roles,
      skills: form.skills,
      clearedLocations: form.clearedLocations,
      preferredLocations: form.preferredLocations,
      lockedTo: form.lockedTo,
      daysOff: form.daysOff,
      availabilityWindows: {},
      accommodations: [],
      targetHours: form.targetHours,
      shiftStart: form.shiftStart,
      shiftEnd: form.shiftEnd,
      linkedPersonId: shouldLink ? matchingOtherType.id : null,
    };
    addPerson(person);
    if (shouldLink) {
      updatePerson(matchingOtherType.id, { linkedPersonId: newId });
    }
    addLog({ action: `${person.name} added to roster (${form.staffType})`, personName: person.name, day: '', detail: '', initials: managerInitials ?? undefined });
    onClose();
  };

  const handleBackdrop = (e) => { if (e.target === e.currentTarget) onClose(); };

  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  return (
    <div className="overlay-backdrop" onClick={handleBackdrop} style={{ zIndex: 250, alignItems: 'flex-start', paddingTop: 40 }}>
      <div className="overlay-modal" style={{ maxWidth: 520, maxHeight: 'calc(100vh - 80px)', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '0.5px solid var(--border)', flexShrink: 0 }}>
          <div style={{ fontWeight: 500, fontSize: 16 }}>Add New Staff Member</div>
          <button className="overlay-close" style={{ position: 'static' }} onClick={onClose}><X size={16} /></button>
        </div>

        {/* Body */}
        <div style={{ overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* Name */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Name <span style={{ color: 'var(--red)' }}>*</span></label>
            <input
              className={`form-input${shake ? ' shake' : ''}`}
              style={{ fontWeight: 500 }}
              autoFocus
              placeholder="Full Name"
              value={form.name}
              onChange={e => { set('name', e.target.value); setNameError(''); setNearMatchWarning([]); }}
            />
            {nameError && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{nameError}</div>}
            {nearMatchWarning.length > 0 && (
              <div style={{ fontSize: 12, color: 'var(--amber, #b45309)', marginTop: 4, padding: '6px 8px', background: 'var(--amber-bg, #fef3c7)', borderRadius: 6, lineHeight: 1.5 }}>
                <strong>Possible duplicate:</strong> A staff member named &ldquo;{nearMatchWarning[0].person.name}&rdquo; already exists — is this a different person?
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button className="btn btn-primary" style={{ fontSize: 11, padding: '2px 10px', minHeight: 'unset' }} onClick={() => handleSave(true)}>
                    This Is a Different Person — Add Anyway
                  </button>
                  <button className="btn" style={{ fontSize: 11, padding: '2px 10px', minHeight: 'unset' }} onClick={() => setNearMatchWarning([])}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {matchingOtherTypes.length > 0 && (
              <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--amber-bg, rgba(245,158,11,0.08))', borderRadius: 6, border: '0.5px solid rgba(245,158,11,0.3)' }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                  A staff card with this name already exists:
                </div>
                {matchingOtherTypes.map(p => {
                  const typeLabel = p.staffType === 'admin' ? 'Front Desk' : p.staffType === 'triage' ? 'Triage' : p.staffType === 'administrative' ? 'Admin' : 'Tech';
                  return (
                    <div key={p.id} style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>
                      <span className="dot" style={{ background: p.color, display: 'inline-block', width: 8, height: 8, borderRadius: '50%', marginRight: 6 }} />
                      <strong style={{ color: 'var(--text-primary)' }}>{p.name}</strong> · {typeLabel}
                    </div>
                  );
                })}
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, cursor: 'pointer', fontSize: 13, color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={linkPerson}
                    onChange={e => setLinkPerson(e.target.checked)}
                    style={{ width: 15, height: 15, cursor: 'pointer', flexShrink: 0 }}
                  />
                  Same individual — link hours &amp; schedule together
                </label>
              </div>
            )}
          </div>

          {/* Color */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Color</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {PRESET_COLORS.filter(c => !takenColorsAdd.has(c) || c === form.color).map(c => (
                <button
                  key={c}
                  onClick={() => set('color', c)}
                  title={c}
                  style={{
                    width: 26, height: 26, borderRadius: '50%', background: c,
                    border: form.color === c ? '2.5px solid var(--text-primary)' : '2px solid transparent',
                    outline: form.color === c ? '2px solid var(--bg-elevated)' : 'none',
                    outlineOffset: -4, cursor: 'pointer', flexShrink: 0,
                    boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.12)',
                  }}
                />
              ))}
            </div>
          </div>

          {/* Employment */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Employment</label>
            <div style={{ display: 'flex', gap: 4 }}>
              {EMPLOYMENT_TYPES.map(et => (
                <button key={et} className={`pill small${form.employmentType === et ? ' active' : ''}`} onClick={() => setEmploymentType(et)}>{et}</button>
              ))}
            </div>
          </div>

          {/* Grade */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Grade</label>
            <div className="grade-picker">
              {GRADE_OPTIONS.map(g => (
                <button key={g} className={`grade-pill ${g}${form.grade === g ? ' active' : ''}`} onClick={() => set('grade', form.grade === g ? null : g)}>{g}</button>
              ))}
              <button className="grade-pill" onClick={() => set('grade', null)}>—</button>
            </div>
          </div>

          {/* Default shift hours — triage only */}
          {form.staffType === 'triage' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Default Shift Hours</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="time" className="form-input" style={{ width: 120 }}
                  value={toTimeInput(form.shiftStart ?? null)}
                  onChange={e => set('shiftStart', fromTimeInput(e.target.value))}
                />
                <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>–</span>
                <input type="time" className="form-input" style={{ width: 120 }}
                  value={toTimeInput(form.shiftEnd ?? null)}
                  onChange={e => set('shiftEnd', fromTimeInput(e.target.value))}
                />
              </div>
            </div>
          )}

          {/* Roles — tech only */}
          {(form.staffType ?? 'tech') === 'tech' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Roles <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(first = primary)</span></label>
              <div className="pill-group">
                {ROLES.map(r => {
                  const idx = form.roles.indexOf(r);
                  const isActive = idx !== -1;
                  return (
                    <button key={r} className={`pill${isActive ? ' active' : ''}`} onClick={() => set('roles', toggleArr(form.roles, r))}>
                      {isActive ? `${idx + 1}. ` : ''}{r}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Skills — tech (general) or triage (specific); hidden for admin/administrative */}
          {form.staffType !== 'admin' && form.staffType !== 'administrative' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Skills</label>
              <div className="pill-group">
                {(form.staffType === 'triage' ? TRIAGE_SKILLS : SKILLS).map(s => (
                  <button key={s} className={`pill small${form.skills.includes(s) ? ' active' : ''}`} onClick={() => set('skills', toggleArr(form.skills, s))}>{s}</button>
                ))}
              </div>
            </div>
          )}

          {/* Preferred locations — not shown for triage or administrative */}
          {form.staffType !== 'triage' && form.staffType !== 'administrative' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Preferred Locations <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(first = top)</span></label>
              <div className="pill-group">
                {locations.map(l => {
                  const idx = form.preferredLocations.indexOf(l);
                  const isActive = idx !== -1;
                  return (
                    <button key={l} className={`pill small${isActive ? ' active' : ''}`} onClick={() => togglePrefLocation(l)}>
                      {isActive ? `${idx + 1}. ` : ''}{l}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Locked to provider — not shown for triage or administrative */}
          {form.staffType !== 'triage' && form.staffType !== 'administrative' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Locked to Provider <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'none', fontWeight: 400 }}>(none = flexible)</span></label>
              <div className="pill-group">
                {providers.map(p => (
                  <button key={p.name} className={`pill small${lockedToHasProvider(form.lockedTo, p.name) ? ' active' : ''}`} onClick={() => set('lockedTo', lockedToToggleProvider(form.lockedTo, p.name))}>{p.name}</button>
                ))}
              </div>
            </div>
          )}

          {/* Days off */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Days Off</label>
            <div className="pill-group">
              {DAYS.map(d => (
                <button key={d} className={`pill small daysoff${form.daysOff.includes(d) ? ' active' : ''}`} onClick={() => set('daysOff', toggleArr(form.daysOff, d))}>{d}</button>
              ))}
            </div>
          </div>

          {/* Target hours */}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">Target Hours / Week</label>
            <input
              className="form-input"
              type="number" min="0" max="80"
              value={form.targetHours}
              onChange={e => set('targetHours', Number(e.target.value))}
              style={{ width: 100 }}
            />
          </div>
        </div>

        {/* Footer */}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 20px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <button className="btn" style={{ minHeight: 40 }} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" style={{ minHeight: 40, gap: 6 }} onClick={handleSave}>
            <CheckCircle size={14} /> Save Staff Member
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Roster Health Modal ──────────────────────
function RosterHealthModal({ people, onClose }) {
  const issues = rosterHealthCheck(people);

  return (
    <div className="overlay-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }} style={{ zIndex: 250, alignItems: 'flex-start', paddingTop: 40 }}>
      <div className="overlay-modal" style={{ maxWidth: 560, maxHeight: 'calc(100vh - 80px)', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '0.5px solid var(--border)', flexShrink: 0 }}>
          <div style={{ fontWeight: 500, fontSize: 16 }}>Roster Health Check</div>
          <button className="overlay-close" style={{ position: 'static' }} onClick={onClose}><X size={16} /></button>
        </div>
        <div style={{ overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {issues.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 0' }}>
              <CheckCircle size={20} style={{ color: 'var(--green, #16a34a)', flexShrink: 0 }} />
              <span style={{ fontSize: 14, color: 'var(--text-primary)' }}>No identity issues found — roster looks healthy.</span>
            </div>
          ) : (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {issues.length} potential {issues.length === 1 ? 'issue' : 'issues'} found. This is diagnostic only — no changes are made automatically.
              </div>
              {issues.map((issue, i) => (
                <div key={i} style={{ display: 'flex', gap: 10, padding: '8px 10px', background: issue.type === 'excess-cards' ? 'var(--red-bg, #fef2f2)' : 'var(--amber-bg, #fef3c7)', borderRadius: 6, borderLeft: `3px solid ${issue.type === 'excess-cards' ? 'var(--red, #dc2626)' : 'var(--amber, #b45309)'}` }}>
                  <AlertTriangle size={15} style={{ color: issue.type === 'excess-cards' ? 'var(--red, #dc2626)' : 'var(--amber, #b45309)', flexShrink: 0, marginTop: 1 }} />
                  <div style={{ fontSize: 13, lineHeight: 1.5 }}>
                    <div style={{ fontWeight: 500 }}>
                      {issue.type === 'excess-cards' ? 'Duplicate card' : 'Near-duplicate names'}
                    </div>
                    <div style={{ color: 'var(--text-secondary)' }}>{issue.message}</div>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 20px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <button className="btn btn-primary" style={{ minHeight: 36 }} onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

// ─── Staff Tab ────────────────────────────────
const GRADE_ORDER = { A: 0, B: 1, C: 2, T: 3 };

function sortPeople(people, sortBy) {
  const arr = [...people];
  if (sortBy === 'alpha') {
    arr.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
  } else if (sortBy === 'grade') {
    arr.sort((a, b) => {
      const ga = a.grade != null ? (GRADE_ORDER[a.grade] ?? 99) : 99;
      const gb = b.grade != null ? (GRADE_ORDER[b.grade] ?? 99) : 99;
      return ga !== gb ? ga - gb : (a.name ?? '').localeCompare(b.name ?? '');
    });
  }
  // 'entry' = keep original insertion order (no sort)
  return arr;
}

function StaffTab() {
  const { data, reorderPeople } = useApp();
  const [showModal, setShowModal] = useState(false);
  const [staffSubTab, setStaffSubTab] = useState('tech');
  const [staffSearch, setStaffSearch] = useState('');
  const [sortBy, setSortBy] = useState('alpha');
  const [showSortMenu, setShowSortMenu] = useState(false);
  const sortMenuRef = useRef(null);

  useEffect(() => {
    if (!showSortMenu) return;
    const handler = (e) => { if (sortMenuRef.current && !sortMenuRef.current.contains(e.target)) setShowSortMenu(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSortMenu]);

  const sensors = useSensors(useSensor(PointerSensor, {
    activationConstraint: { distance: 5 },
  }));

  const handleDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id) return;
    const oldIndex = data.people.findIndex(p => p.id === active.id);
    const newIndex = data.people.findIndex(p => p.id === over.id);
    reorderPeople(arrayMove(data.people, oldIndex, newIndex));
  };

  const techPeople           = data.people.filter(p => (p.staffType ?? 'tech') !== 'admin' && p.staffType !== 'triage' && p.staffType !== 'administrative');
  const adminPeople          = data.people.filter(p => p.staffType === 'admin');
  const triagePeople         = data.people.filter(p => p.staffType === 'triage');
  const administrativePeople = data.people.filter(p => p.staffType === 'administrative');

  const searchQuery = staffSearch.trim().toLowerCase();
  const isSearching = searchQuery.length > 0;
  const rawPeople = isSearching
    ? data.people.filter(p => p.name.toLowerCase().includes(searchQuery))
    : staffSubTab === 'tech'           ? techPeople
    : staffSubTab === 'admin'          ? adminPeople
    : staffSubTab === 'triage'         ? triagePeople
    : administrativePeople;
  const visiblePeople = sortPeople(rawPeople, sortBy);

  const SORT_LABELS = { alpha: 'Alphabetical', entry: 'Entry Date', grade: 'Staff Grade' };

  return (
    <div className="setup-content">
      {/* Search bar — same style as the board Search Staff bar */}
      <div className="search-wrap" style={{ marginBottom: 12 }}>
        <span className="search-icon"><Search size={14} /></span>
        <input
          className="search-input"
          type="search"
          placeholder="Search staff by name…"
          value={staffSearch}
          onChange={e => setStaffSearch(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, gap: 8 }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
          {[
            { id: 'tech',           label: 'Tech',       count: techPeople.length },
            { id: 'admin',          label: 'Front Desk', count: adminPeople.length },
            { id: 'triage',         label: 'Triage',     count: triagePeople.length },
            { id: 'administrative', label: 'Admin',      count: administrativePeople.length },
          ].map(({ id, label, count }) => (
            <button
              key={id}
              className={`setup-subtab${!isSearching && staffSubTab === id ? ' active' : ''}`}
              style={{ fontSize: 12, padding: '4px 12px', opacity: isSearching ? 0.4 : 1 }}
              onClick={() => { setStaffSubTab(id); setStaffSearch(''); }}
            >
              {label}
              <span style={{ marginLeft: 5, opacity: 0.6, fontWeight: 400 }}>({count})</span>
            </button>
          ))}
          {isSearching && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)', alignSelf: 'center', marginLeft: 6 }}>
              {visiblePeople.length} result{visiblePeople.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Sort button */}
          <div style={{ position: 'relative' }} ref={sortMenuRef}>
            <button
              className="btn btn-icon"
              style={{ minHeight: 28, width: 28, padding: 0, opacity: 0.5, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              onClick={() => setShowSortMenu(s => !s)}
              title={`Sort: ${SORT_LABELS[sortBy]}`}
            >
              <ArrowUpDown size={13} />
            </button>
            {showSortMenu && (
              <div style={{
                position: 'absolute', top: '100%', right: 0, marginTop: 4,
                background: 'var(--bg-elevated)', border: '0.5px solid var(--border-strong)',
                borderRadius: 8, boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
                zIndex: 50, minWidth: 150, padding: 4,
              }}>
                {[
                  { key: 'alpha', label: 'Alphabetical' },
                  { key: 'entry', label: 'Entry Date' },
                  { key: 'grade', label: 'Staff Grade' },
                ].map(opt => (
                  <button
                    key={opt.key}
                    onClick={() => { setSortBy(opt.key); setShowSortMenu(false); }}
                    style={{
                      display: 'block', width: '100%', textAlign: 'left',
                      padding: '7px 12px', fontSize: 12, borderRadius: 5,
                      background: sortBy === opt.key ? 'var(--bg-base)' : 'transparent',
                      color: sortBy === opt.key ? 'var(--text-primary)' : 'var(--text-secondary)',
                      fontWeight: sortBy === opt.key ? 600 : 400,
                      border: 'none', cursor: 'pointer',
                    }}
                  >
                    {sortBy === opt.key && <span style={{ marginRight: 6 }}>✓</span>}{opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className="btn btn-primary" onClick={() => setShowModal(true)}>
            <Plus size={15} /> Add Person
          </button>
        </div>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={visiblePeople.map(p => p.id)} strategy={verticalListSortingStrategy}>
          <div className="people-grid">
            {visiblePeople.map(p => (
              <PersonCard
                key={p.id}
                person={p}
                providers={data.providers}
                locations={data.locations}
              />
            ))}
            {isSearching && visiblePeople.length === 0 && (
              <div style={{ color: 'var(--text-muted)', fontSize: 13, padding: '24px 0' }}>
                No staff found matching "{staffSearch}"
              </div>
            )}
          </div>
        </SortableContext>
      </DndContext>
      {showModal && (
        <AddPersonModal
          onClose={() => setShowModal(false)}
          existingPeople={data.people}
          providers={data.providers}
          locations={data.locations}
          defaultStaffType={staffSubTab}
        />
      )}
    </div>
  );
}

// ─── Clinic Row (with inline delete confirm) ──
function ClinicRow({ c, onEdit, onDeleted }) {
  const { removeClinic, addLog, managerInitials } = useApp();
  const [confirming, setConfirming] = useState(false);

  const handleDelete = () => {
    addLog({ action: `${c.provider} · ${c.location} on ${c.day} removed`, personName: '', day: c.day, detail: '', initials: managerInitials ?? undefined });
    removeClinic(c.id);
    onDeleted?.();
  };

  if (confirming) {
    return (
      <div className="clinic-setup-row" style={{ background: 'var(--red-bg)', borderRadius: 'var(--radius)', padding: '8px 12px', gap: 8 }}>
        <div style={{ flex: 1, fontSize: 13, color: 'var(--text-primary)' }}>
          Delete <strong>{c.provider} · {c.location}</strong>?
        </div>
        <button
          className="btn btn-danger"
          style={{ minHeight: 32, fontSize: 12, padding: '4px 10px' }}
          onClick={handleDelete}
        >
          Yes, Delete
        </button>
        <button
          className="btn"
          style={{ minHeight: 32, fontSize: 12, padding: '4px 10px' }}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className="clinic-setup-row">
      <div className="clinic-setup-info">
        <div className="clinic-setup-primary">{c.provider} · {c.location}</div>
        <div className="clinic-setup-secondary">
          {minutesToTime(c.startTime)} – {minutesToTime(c.endTime)}
          {c.patientCount != null ? ` · ${c.patientCount} pts` : ''}
          {!c.open ? ' · Closed' : ''}
        </div>
      </div>
      <button
        className="btn btn-icon"
        style={{ minHeight: 36 }}
        onClick={() => onEdit(c.id)}
        title="Edit clinic"
      >
        <Pencil size={14} />
      </button>
      <button
        className="btn btn-icon clinic-delete-btn"
        style={{ minHeight: 36 }}
        onClick={() => setConfirming(true)}
        title="Delete clinic"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

// ─── Clinics Tab ──────────────────────────────
function ClinicsTab() {
  const { data, addClinic } = useApp();
  const [editId, setEditId] = useState(null);

  const handleAdd = (day) => {
    const id = generateId();
    addClinic({
      id, day, week: 'A',
      location: data.locations[0] ?? 'Phoenix',
      provider: data.providers[0]?.name ?? 'Dr. R',
      open: true, startTime: 480, endTime: 1020, patientCount: null,
      slots: { openingFrontDesk: null, closingFrontDesk: null, frontDesk: null, scribe: null, opener: null, closing: null, middle: null, training: null },
    });
    setEditId(id);
  };

  return (
    <div style={{ display: 'flex', flex: 1, overflow: 'hidden', height: '100%' }}>
      <div className="setup-content" style={{ flex: 1 }}>
        {DAYS.map(day => {
          const dayClinics = data.clinics.filter(c => c.day === day);
          return (
            <div key={day} className="day-group">
              <div className="day-group-header">{day}</div>
              {dayClinics.map(c => (
                <ClinicRow
                  key={c.id}
                  c={c}
                  onEdit={setEditId}
                  onDeleted={() => { if (editId === c.id) setEditId(null); }}
                />
              ))}
              <div className="section-add">
                <button className="btn" style={{ minHeight: 36, fontSize: 13 }} onClick={() => handleAdd(day)}>
                  <Plus size={14} /> Add Clinic
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {editId && <ClinicConfig clinicId={editId} onClose={() => setEditId(null)} isSetup={true} />}
    </div>
  );
}

// ─── Locations Tab ────────────────────────────
function LocationsTab() {
  const { data, addLocation, removeLocation } = useApp();
  const [newLoc, setNewLoc] = useState('');

  const handleAdd = () => {
    const val = newLoc.trim();
    if (val && !data.locations.includes(val)) {
      addLocation(val);
      setNewLoc('');
    }
  };

  return (
    <div className="setup-content">
      {data.locations.map(loc => (
        <div key={loc} className="location-row">
          <span className="location-name">{loc}</span>
          <button
            className="btn btn-icon btn-danger"
            style={{ minHeight: 32 }}
            onClick={() => { if (confirm(`Remove "${loc}"?`)) removeLocation(loc); }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 12, maxWidth: 360 }}>
        <input
          className="form-input"
          placeholder="New Location…"
          value={newLoc}
          onChange={e => setNewLoc(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleAdd(); }}
        />
        <button className="btn btn-primary" onClick={handleAdd} style={{ minHeight: 40, flexShrink: 0 }}>
          <Plus size={15} /> Add
        </button>
      </div>
    </div>
  );
}

// ─── Import panel (in Data subtab) ───────────
function ImportModal({ importWeekLabel, exportedAt, onConfirm, onCancel }) {
  return (
    <div className="overlay-backdrop" style={{ zIndex: 250 }} onClick={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="overlay-modal" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <div style={{ fontWeight: 500, fontSize: 16 }}>Import This Week?</div>
          <button className="overlay-close" onClick={onCancel}><X size={16} /></button>
        </div>
        <div className="overlay-body">
          <p style={{ fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
            This will replace all assignments for <strong>Week of {importWeekLabel}</strong> with
            the backup from <strong>{exportedAt}</strong>. Current assignments for that week will be overwritten.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 24px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" style={{ minHeight: 40 }} onClick={onConfirm}>
            <Upload size={14} /> Import
          </button>
        </div>
      </div>
    </div>
  );
}

function DataTab() {
  const { importWeekData, addLog } = useApp();
  const fileInputRef = useRef(null);
  const [pendingImport, setPendingImport] = useState(null);
  const [toast, setToast] = useState('');

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(''), 4000); };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (
          !parsed ||
          parsed.version !== EXPORT_VERSION ||
          typeof parsed.weekStr !== 'string' ||
          !parsed.weekStr.match(/^\d{4}-W\d{2}$/) ||
          !parsed.slotMap ||
          typeof parsed.slotMap !== 'object'
        ) {
          showToast('Not a valid Shiftcraft week export file');
          return;
        }
        setPendingImport(parsed);
      } catch {
        showToast('Not a valid Shiftcraft week export file');
      }
    };
    reader.readAsText(file);
  };

  const handleImportConfirm = async () => {
    if (!pendingImport) return;
    const { weekStr, slotMap, weekMonday, exportedAt } = pendingImport;
    setPendingImport(null);
    const ok = await importWeekData(weekStr, slotMap);
    if (!ok) { showToast('Import failed — check connection'); return; }
    const importedLabel = new Date(weekMonday).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    addLog({
      action: `Week of ${importedLabel} restored from backup (exported ${new Date(exportedAt).toLocaleString()})`,
      personName: 'Manager', day: '', detail: '',
    });
    showToast('Week restored from backup');
  };

  return (
    <div style={{ padding: '24px 0', maxWidth: 480 }}>
      <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Import week from backup</div>
      <p style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6, marginBottom: 16 }}>
        Restore a previously exported week file (.json). This overwrites all assignments for that week.
      </p>
      <button
        className="btn btn-pill"
        style={{ fontSize: 13, minHeight: 36, gap: 6 }}
        onClick={() => fileInputRef.current?.click()}
      >
        <Upload size={14} /> Choose Backup File…
      </button>
      <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleFileChange} />
      {toast && (
        <div style={{ marginTop: 12, fontSize: 12, color: 'var(--text-muted)' }}>{toast}</div>
      )}
      {pendingImport && (
        <ImportModal
          importWeekLabel={new Date(pendingImport.weekMonday).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}
          exportedAt={new Date(pendingImport.exportedAt).toLocaleString()}
          onConfirm={handleImportConfirm}
          onCancel={() => setPendingImport(null)}
        />
      )}
    </div>
  );
}

const SETUP_TABS = [
  { id: 'staff',     label: 'Staff' },
  { id: 'clinics',   label: 'Clinics' },
  { id: 'locations', label: 'Locations' },
  { id: 'data',      label: 'Data' },
];

// ─── Main Setup ───────────────────────────────
export default function Setup({ initialSection, onBack }) {
  const [subTab, setSubTab] = useState(initialSection || 'staff');

  // Sync when parent navigates to a specific section (gear submenu deep-link)
  useEffect(() => {
    if (initialSection) setSubTab(initialSection);
  }, [initialSection]);

  // Escape → back to board (when no modal is on top — modals handle their own Escape)
  useEffect(() => {
    if (!onBack) return;
    const handler = (e) => { if (e.key === 'Escape') onBack(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onBack]);

  return (
    <div className="setup-page">
      <div className="setup-subtabs">
        {/* Back to board — far left, before tabs */}
        <button
          className="setup-back-btn"
          onClick={onBack}
          title="Back to schedule board"
        >
          <ArrowLeft size={13} />
          Back to Board
        </button>
        <div className="setup-subtabs-divider" />
        {SETUP_TABS.map(({ id, label }) => (
          <button
            key={id}
            className={`setup-subtab${subTab === id ? ' active' : ''}`}
            onClick={() => setSubTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {subTab === 'staff'     && <StaffTab />}
      {subTab === 'clinics'   && <ClinicsTab />}
      {subTab === 'locations' && <LocationsTab />}
      {subTab === 'data'      && <DataTab />}
    </div>
  );
}
