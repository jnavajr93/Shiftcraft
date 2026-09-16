import { useState, useEffect, useCallback, useRef, useMemo, useLayoutEffect } from 'react';
import { ChevronLeft, ChevronRight, X, Clock, Plus, Trash2, AlertCircle, History, Building2, PhoneCall, UserCheck, Users, ArrowUpRight, Eye, EyeOff, ClipboardList } from 'lucide-react';
import { useApp, mondayOfWeek, isoWeek } from '../context/AppContext.jsx';
import { minutesToTime, minutesToTimeInput, timeInputToMinutes } from '../data/seed.js';
import { getFederalHolidays } from '../utils/federalHolidays.js';
import { CLOSURE_LOCATIONS, buildClosureMap } from '../utils/holidayClosures.js';
import { getOnCallPerson, getOnCallForDate, getOnCallForWeek, getBlockPosition, addWeeks, formatBlockRange, dateStrToIsoWeek } from '../utils/oncall.js';
import OnCallManager from './OnCallManager.jsx';
import { TimeRangePicker, ACCOMMODATION_START_PRESETS, ACCOMMODATION_END_PRESETS } from './TimeRangePicker.jsx';
import ChangeLogDrawer from './ChangeLogDrawer.jsx';

// ─── Accommodation encoding (Request type) ────────────────────────────────────
// Stores start/end minutes in the note field as '__req__:START:END' so no DB
// schema change is needed. START and END are integer minutes, or empty string
// when not set. Examples: '__req__::780' = off at 1 PM; '__req__:600:' = late start 10 AM.

function encodeAccommodation(start, end) {
  if (start == null && end == null) return null;
  return `__req__:${start ?? ''}:${end ?? ''}`;
}

function decodeAccommodation(note) {
  if (!note?.startsWith('__req__:')) return null;
  const rest = note.slice(8); // after '__req__:'
  const colon = rest.indexOf(':');
  if (colon < 0) return null;
  const s = rest.slice(0, colon);
  const e = rest.slice(colon + 1);
  return {
    start: s ? parseInt(s, 10) : null,
    end:   e ? parseInt(e, 10) : null,
  };
}

export function formatAccommodationLabel(note) {
  const acc = decodeAccommodation(note);
  if (!acc) return null;
  if (acc.start != null && acc.end != null) return `${minutesToTime(acc.start)} – ${minutesToTime(acc.end)}`;
  if (acc.start != null) return `From ${minutesToTime(acc.start)}`;
  if (acc.end != null)   return `Off at ${minutesToTime(acc.end)}`;
  return null;
}

// ─── Category definitions ─────────────────────────────────────────────────────

export const ABSENCE_TYPES = [
  { key: 'Callout',      label: 'Last-Minute Callout', short: 'Callout',       color: '#ef4444' },
  { key: 'Tardy',        label: 'Tardy',               short: 'Tardy',         color: '#ef4444' },
  { key: 'Approved',     label: 'Approved Time Off',   short: 'Approved',      color: '#22c55e' },
  { key: 'Sick',         label: 'Sick',                short: 'Sick',          color: '#3b82f6' },
  { key: 'Request',      label: 'Request',             short: 'Request',       color: '#ec4899' },
  // LateShow retired → merged into Tardy. Hidden from form/legend; old DB rows display as Tardy.
  { key: 'LateShow',     label: 'Tardy',               short: 'Tardy',         color: '#ef4444', hidden: true },
  // Partial Day merged into Approved Time Off — hidden; old DB rows display as Approved.
  { key: 'Partial',      label: 'Approved Time Off',   short: 'Approved',      color: '#22c55e', hidden: true },
  { key: 'DoctorOff',    label: 'Doctor Off',          short: 'Dr. Off',       color: '#22b8cf' },
  { key: 'DoctorOnCall', label: 'Dr. On Call',         short: 'Dr. On Call',   color: '#6366f1' },
  { key: 'TechOnCall',   label: 'Tech on Call',        short: 'Tech On Call',  color: '#8b5cf6', hidden: true },
];

// Types available for selection in the add/edit form and shown in the legend
const SELECTABLE_TYPES = ABSENCE_TYPES.filter(t => !t.hidden);

const DOCTORS = ['Dr. R', 'Dr. A', 'Dr. S', 'Dr. B'];

const TYPE_MAP = new Map(ABSENCE_TYPES.map(t => [t.key, t]));

// Maps retired type keys → their active canonical replacement (display + filter only;
// the DB value is not migrated — existing 'Partial' rows render as 'Approved Time Off').
const LEGACY_REMAP = { Partial: 'Approved', LateShow: 'Tardy' };

const colorOf = (key) => TYPE_MAP.get(LEGACY_REMAP[key] ?? key)?.color ?? '#6b7280';
const labelOf = (key) => TYPE_MAP.get(LEGACY_REMAP[key] ?? key)?.label ?? key;
const shortOf = (key) => TYPE_MAP.get(LEGACY_REMAP[key] ?? key)?.short ?? key;

// Canonical type key for filtering — remaps retired keys to their active replacement
const canonicalType = (key) => LEGACY_REMAP[key] ?? key;

// Office closures shown in neutral slate; holidays in sky blue (distinct from Tech On Call amber)
const CLOSED_COLOR  = '#64748b';
const HOLIDAY_COLOR = '#38bdf8';

// ONCALL_COLOR is the SINGLE SOURCE of amber shared by:
//   • the Tech On Call legend dot and on-call chips in this file
//   • the staff-card .pill-oncall-active in index.css (color/border: #f59e0b)
// Do not hardcode a second amber — keep index.css in sync with this value.
const ONCALL_COLOR = '#f59e0b';

// Doctor on-call rotation bars — teal, distinct from holiday sky blue, tech on-call amber,
// and the DoctorOnCall absence type indigo. Must not clash with #38bdf8 (holiday) or #6366f1.
const DOCTOR_ONCALL_COLOR = '#0891b2';

// Date helpers for Monday/Sunday snapping (used by override modal)
function addOffsetDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
}
function snapToMonday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return addOffsetDays(dateStr, 1 - dow);
}
function snapToSunday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  return addOffsetDays(dateStr, 7 - dow);
}

// Research assignments shown in purple (freed by Partial Day merge)
const RESEARCH_COLOR = '#8b5cf6';
const NOTE_COLOR = '#94a3b8';  // light slate grey — close to former Closed color

// Personal absence categories shown in the Roster view — excludes doctor-off,
// request, and other non-personal types.
const PERSONAL_ABSENCE_TYPES = ['Callout', 'Tardy', 'Sick', 'Approved'];

// Local-date today string — consistent with how the calendar uses it
function localTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Lower-bound date string for range filtering (null = no lower bound)
function rangeCutoffStr(range) {
  if (range === 'alltime') return null;
  const d = new Date();
  if (range === 'thisyear') return `${d.getFullYear()}-01-01`;
  // last12: exactly 12 months ago
  const c = new Date(d);
  c.setFullYear(c.getFullYear() - 1);
  return `${c.getFullYear()}-${String(c.getMonth() + 1).padStart(2, '0')}-${String(c.getDate()).padStart(2, '0')}`;
}

function absenceDays(absence) {
  return Math.round((parseUTC(absence.end_date) - parseUTC(absence.start_date)) / 86400000) + 1;
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function toDateStr(d) { return d.toISOString().slice(0, 10); }
function parseUTC(str) { return new Date(str + 'T00:00:00Z'); }
function dayAfter(dateStr) { const d = parseUTC(dateStr); d.setUTCDate(d.getUTCDate() + 1); return toDateStr(d); }

const MONTHS = [
  'January','February','March','April','May','June',
  'July','August','September','October','November','December',
];
const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

function formatDateDisplay(str) {
  const d = parseUTC(str);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;
}
function formatRange(start, end) {
  if (!start) return '';
  if (start === end) return formatDateDisplay(start);
  const s = parseUTC(start), e = parseUTC(end);
  if (s.getUTCFullYear() === e.getUTCFullYear()) {
    if (s.getUTCMonth() === e.getUTCMonth())
      return `${formatDateDisplay(start)}–${e.getUTCDate()}`;
    return `${formatDateDisplay(start)} – ${formatDateDisplay(end)}`;
  }
  return `${formatDateDisplay(start)} – ${formatDateDisplay(end)}, ${e.getUTCFullYear()}`;
}

// ISO week from a UTC midnight Date (avoids local-timezone getFullYear/Month/Date pitfalls)
function isoWeekUTC(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const w = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(w).padStart(2, '0')}`;
}

// Build 6-row × 7-col grid (Sun→Sat)
function buildGrid(year, month) {
  const firstDay = new Date(Date.UTC(year, month, 1));
  const dow = firstDay.getUTCDay();
  const cur = new Date(firstDay);
  cur.setUTCDate(1 - dow);
  const grid = [];
  for (let r = 0; r < 6; r++) {
    const week = [];
    for (let c = 0; c < 7; c++) {
      week.push(new Date(cur));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    grid.push(week);
  }
  return grid;
}

// ─── Legend (filter chips) ────────────────────────────────────────────────────

// Types visible in the legend for staff view (no personal absences)
const STAFF_LEGEND_KEYS = new Set(['DoctorOff', 'DoctorOnCall', 'Holiday', 'Research', 'OnCall', 'DoctorOncallRotation', 'Note']);

// Small eye icon shown on each legend chip to communicate toggle-ability
function ChipEye({ active }) {
  return active
    ? <Eye size={10} style={{ opacity: 0.5, flexShrink: 0 }} />
    : <EyeOff size={10} style={{ opacity: 0.7, flexShrink: 0 }} />;
}

function Legend({ activeCategories, onToggle, researchTableReady, oncallConfigured, doctorOncallConfigured, isAdmin, onAddDoctorOncall }) {
  // DoctorOnCall absence records are controlled via the DoctorOncallRotation toggle below —
  // exclude it here to avoid a duplicate "Dr. On Call" chip.
  const visibleTypes = (isAdmin ? SELECTABLE_TYPES : SELECTABLE_TYPES.filter(t => STAFF_LEGEND_KEYS.has(t.key)))
    .filter(t => t.key !== 'DoctorOnCall');

  return (
    <div className="absence-legend">
      {visibleTypes.map(t => {
        const active = activeCategories.has(t.key);
        return (
          <button
            key={t.key}
            className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
            onClick={() => onToggle(t.key)}
            title={active ? `Hide ${t.label}` : `Show ${t.label}`}
          >
            <span className="absence-legend-dot" style={{ background: t.color }} />
            <span>{t.label}</span>
            <ChipEye active={active} />
          </button>
        );
      })}
      {/* Holiday chip */}
      {(() => { const active = activeCategories.has('Holiday'); return (
        <button
          className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
          onClick={() => onToggle('Holiday')}
          title={active ? 'Hide Holidays' : 'Show Holidays'}
        >
          <span className="absence-legend-dot" style={{ background: HOLIDAY_COLOR }} />
          <span>🌴 Holiday</span>
          <ChipEye active={active} />
        </button>
      ); })()}
      {/* Note chip */}
      {(() => { const active = activeCategories.has('Note'); return (
        <button
          className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
          onClick={() => onToggle('Note')}
          title={active ? 'Hide Notes' : 'Show Notes'}
        >
          <span className="absence-legend-dot" style={{ background: NOTE_COLOR }} />
          <span>Note</span>
          <ChipEye active={active} />
        </button>
      ); })()}
      {/* Research chip */}
      {researchTableReady !== false && (() => { const active = activeCategories.has('Research'); return (
        <button
          className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
          onClick={() => onToggle('Research')}
          title={active ? 'Hide Research Assignments' : 'Show Research Assignments'}
        >
          <span className="absence-legend-dot" style={{ background: RESEARCH_COLOR }} />
          <span>Research</span>
          <ChipEye active={active} />
        </button>
      ); })()}
      {/* Dr. On Call Rotation chip */}
      {(doctorOncallConfigured || isAdmin) && (() => { const active = activeCategories.has('DoctorOncallRotation'); return (
        <span className="absence-legend-item-group">
          <button
            className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
            onClick={() => { onToggle('DoctorOncallRotation'); onToggle('DoctorOnCall'); }}
            title={active ? 'Hide Dr. On Call Schedule' : 'Show Dr. On Call Schedule'}
          >
            <span className="absence-legend-dot" style={{ background: DOCTOR_ONCALL_COLOR }} />
            <span>Dr. On Call</span>
            <ChipEye active={active} />
          </button>
          {isAdmin && (
            <button className="absence-legend-add-btn" onClick={onAddDoctorOncall} title="Add Doctor On Call entry">+</button>
          )}
        </span>
      ); })()}
      {/* Tech On Call chip */}
      {oncallConfigured && (() => { const active = activeCategories.has('OnCall'); return (
        <button
          className={`absence-legend-item${active ? '' : ' absence-legend-item--off'}`}
          onClick={() => onToggle('OnCall')}
          title={active ? 'Hide On-Call Schedule' : 'Show On-Call Schedule'}
        >
          <span className="absence-legend-dot" style={{ background: ONCALL_COLOR }} />
          <span>Tech On Call</span>
          <ChipEye active={active} />
        </button>
      ); })()}
    </div>
  );
}

// ─── Note Modal ───────────────────────────────────────────────────────────────
const NOTE_MAX_CHARS = 80;

function NoteModal({ dateStr, managerInitials, onSave, onClose }) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const d = parseUTC(dateStr);
  const dateLabel = `${DOW[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;

  const handleSave = async () => {
    if (!text.trim()) return;
    setSaving(true);
    await onSave({ date: dateStr, kind: 'note', label: text.trim(), entered_by: managerInitials ?? null });
    setSaving(false);
  };

  return (
    <div className="overlay-backdrop" style={{ zIndex: 320 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="overlay-modal" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15 }}>Add Note</span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{dateLabel}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Note
            </label>
            <textarea
              autoFocus
              maxLength={NOTE_MAX_CHARS}
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder="Enter a note for this date…"
              style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-surface)', color: 'var(--text-primary)', fontSize: 13, resize: 'vertical', minHeight: 80, fontFamily: 'inherit' }}
            />
            <div style={{ fontSize: 10, color: 'var(--text-muted)', textAlign: 'right' }}>{text.length}/{NOTE_MAX_CHARS}</div>
          </div>
          <button
            className="btn btn-primary"
            style={{ width: '100%' }}
            onClick={handleSave}
            disabled={!text.trim() || saving}
          >
            {saving ? 'Saving…' : 'Save Note'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Closure modal ────────────────────────────────────────────────────────────

// Saves one calendar_overrides row per day in range (existing schema has one date per row).
// Same label + locations across days — grouping for display happens at read time.
function ClinicClosedModal({ initStart, initEnd, managerInitials, onSave, onClose }) {
  const [startD, setStartD] = useState(initStart ?? '');
  const [endD,   setEndD]   = useState(initEnd   ?? '');
  const [selectedLocs, setSelectedLocs] = useState([...CLOSURE_LOCATIONS]); // default: all
  const [label,   setLabel]   = useState('');
  const [saving,  setSaving]  = useState(false);

  const allSelected = selectedLocs.length === CLOSURE_LOCATIONS.length;

  const toggleLoc = (loc) => {
    setSelectedLocs(prev =>
      prev.includes(loc) ? prev.filter(l => l !== loc) : [...prev, loc]
    );
  };
  const toggleAll = () => {
    setSelectedLocs(allSelected ? [] : [...CLOSURE_LOCATIONS]);
  };

  const canSave = startD && endD && endD >= startD && selectedLocs.length > 0 && label.trim();

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    // null = all locations (schema convention: null means every location is closed)
    const locations = allSelected ? null : selectedLocs;
    const entered_by = managerInitials ?? null;
    const labelStr = label.trim();
    // Write one row per calendar day in the range
    let d = parseUTC(startD);
    const endDate = parseUTC(endD);
    const payloads = [];
    while (d <= endDate) {
      payloads.push({ date: toDateStr(d), kind: 'office_closed', label: labelStr, locations, entered_by });
      d = new Date(d);
      d.setUTCDate(d.getUTCDate() + 1);
    }
    await onSave(payloads);
    setSaving(false);
  };

  return (
    <div className="overlay-backdrop" style={{ zIndex: 320 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="overlay-modal" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15 }}>Clinic Closed</span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Locations — first field, most important */}
          <div>
            <label className="setup-label">Locations</label>
            <div className="pill-group" style={{ marginTop: 4 }}>
              <button
                className={`pill small${allSelected ? ' active' : ''}`}
                onClick={toggleAll}
              >
                All Locations
              </button>
              {CLOSURE_LOCATIONS.map(loc => (
                <button
                  key={loc}
                  className={`pill small${selectedLocs.includes(loc) ? ' active' : ''}`}
                  onClick={() => toggleLoc(loc)}
                >
                  {loc}
                </button>
              ))}
            </div>
          </div>
          {/* Dates */}
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label className="setup-label">Start Date</label>
              <input
                type="date" className="setup-input" value={startD}
                onChange={e => { setStartD(e.target.value); if (e.target.value > endD) setEndD(e.target.value); }}
              />
            </div>
            <div style={{ flex: 1 }}>
              <label className="setup-label">End Date</label>
              <input
                type="date" className="setup-input" value={endD} min={startD}
                onChange={e => setEndD(e.target.value)}
              />
            </div>
          </div>
          {/* Label */}
          <div>
            <label className="setup-label">Reason / Label</label>
            <input
              className="setup-input"
              autoFocus
              value={label}
              onChange={e => setLabel(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && canSave) handleSave(); }}
              placeholder="E.g. Staff Training"
            />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 24px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <button className="btn btn-pill" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary btn-pill" onClick={handleSave} disabled={!canSave || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Person dedupe helper ──────────────────────────────────────────────────────
// One entry per unique name, preferring the tech record for color.
// Matches the Board.jsx staff-search dedup so all pickers stay consistent.
export function dedupeByName(people) {
  return Object.values(
    (people ?? []).reduce((acc, p) => {
      const key = p.name.trim().toLowerCase();
      if (!acc[key] || (p.staffType ?? 'tech') !== 'admin') acc[key] = p;
      return acc;
    }, {})
  );
}

// ─── Person typeahead ─────────────────────────────────────────────────────────

function PersonTypeahead({ value, onChange, roster, placeholder }) {
  // value = personKey string (empty string when unset)
  // roster = [{ label: string, key: string, color: string|null }]
  // color: roster staff use their board card color; doctors/others pass null → neutral dot
  const [query, setQuery]           = useState('');
  const [open, setOpen]             = useState(false);
  const [highlightIdx, setHighlight] = useState(-1);
  const inputRef = useRef(null);
  const listRef  = useRef(null);

  const selected = roster.find(r => r.key === value) ?? null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roster;
    return roster.filter(r => r.label.toLowerCase().includes(q));
  }, [query, roster]);

  // Reset highlight when filtered list changes
  useEffect(() => { setHighlight(-1); }, [filtered]);

  // Scroll highlighted item into view
  useEffect(() => {
    if (highlightIdx >= 0 && listRef.current) {
      const el = listRef.current.children[highlightIdx];
      el?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIdx]);

  const select = (item) => {
    onChange(item.key);
    setQuery('');
    setOpen(false);
    setHighlight(-1);
  };

  const clear = () => {
    onChange('');
    setQuery('');
    setHighlight(-1);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const handleKeyDown = (e) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true);
      return;
    }
    if (e.key === 'Escape') { setOpen(false); setHighlight(-1); return; }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight(i => Math.min(i + 1, filtered.length - 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight(i => Math.max(i - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightIdx >= 0 && filtered[highlightIdx]) select(filtered[highlightIdx]);
      else if (filtered.length === 1) select(filtered[0]);
      return;
    }
  };

  if (selected) {
    return (
      <div className="typeahead-chip">
        <span className="typeahead-chip-dot" style={{ background: selected.color ?? '#94a3b8' }} />
        <span className="typeahead-chip-label">{selected.label}</span>
        <button type="button" className="typeahead-chip-clear" onClick={clear} aria-label="Clear selection">
          <X size={12} />
        </button>
      </div>
    );
  }

  return (
    <div className="typeahead-wrap">
      <input
        ref={inputRef}
        className="setup-input typeahead-input"
        value={query}
        placeholder={placeholder ?? 'Search…'}
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={e => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={handleKeyDown}
      />
      {open && filtered.length > 0 && (
        <ul className="typeahead-dropdown" ref={listRef} onMouseDown={e => e.preventDefault()}>
          {filtered.map((item, i) => (
            <li
              key={item.key}
              className={`typeahead-option${i === highlightIdx ? ' typeahead-option--hi' : ''}`}
              onMouseEnter={() => setHighlight(i)}
              onMouseDown={() => select(item)}
            >
              <span className="typeahead-option-dot" style={{ background: item.color ?? '#94a3b8' }} />
              {item.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ─── Absence modal ────────────────────────────────────────────────────────────

function AbsenceModal({ mode, initStart, initEnd, initType, hideTypePicker, restrictedTypes, absence, people, absences, doctors, managerInitials, onSave, onDelete, onClose }) {
  const isEdit = mode === 'edit';
  const [personKey, setPersonKey] = useState(absence?.person_name ?? '');
  // If editing an absence with a retired/legacy type, remap to its canonical replacement.
  // 'Partial' → 'Approved'; unknown types fall back to '' so user must pick a current type.
  // initType allows callers (e.g. DayPanel Doctor Off shortcut) to pre-select a type.
  const [type,      setType]      = useState(() => {
    const raw = absence?.type ?? initType ?? 'Approved';
    const t   = LEGACY_REMAP[raw] ?? raw;
    return SELECTABLE_TYPES.some(s => s.key === t) ? t : '';
  });
  const [startD,    setStartD]    = useState(absence?.start_date ?? initStart ?? '');
  const [endD,      setEndD]      = useState(absence?.end_date   ?? initEnd   ?? '');
  // Partial time fields are optional for Approved Time Off; blank = full day off.
  const [pStart,    setPStart]    = useState(absence?.partial_start ?? '');
  const [pEnd,      setPEnd]      = useState(absence?.partial_end   ?? '');
  const [note,      setNote]      = useState(() => {
    // For Request type, note stores encoded accommodation — don't show raw encoding in text field
    if ((absence?.type ?? initType ?? 'Approved') === 'Request') return '';
    return absence?.note ?? '';
  });
  // Accommodation times for Request type (stored in note field as __req__:START:END)
  const initAcc = decodeAccommodation(absence?.note);
  const [accStart, setAccStart] = useState(initAcc?.start ?? null);
  const [accEnd,   setAccEnd]   = useState(initAcc?.end   ?? null);
  const [saving,    setSaving]    = useState(false);
  const [deleting,  setDeleting]  = useState(false);
  const [dupWarning, setDupWarning] = useState(null);
  const [saveError,   setSaveError]   = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  // Ref-based re-entry guard: setSaving(true) is async (schedules re-render) so a second
  // click that arrives before the first re-render sees saving===false and slips through.
  // A ref update is synchronous and blocks the second call in the same event-loop tick.
  const savingRef = useRef(false);

  const handleTypeSelect = (newType) => {
    const isDoctorType = (t) => t === 'DoctorOff' || t === 'DoctorOnCall';
    if (isDoctorType(type) !== isDoctorType(newType)) setPersonKey('');
    setType(newType);
  };

  const checkDup = useCallback(() => {
    if (!personKey || !startD || !endD) return null;
    return absences.find(a => {
      if (isEdit && a.id === absence?.id) return false;
      return a.person_name === personKey && a.end_date >= startD && a.start_date <= endD;
    }) ?? null;
  }, [personKey, startD, endD, absences, isEdit, absence]);

  const handleSubmit = async (force = false) => {
    if (savingRef.current) return;
    if (!personKey || !startD || !endD) return;
    if (!force) {
      const dup = checkDup();
      if (dup) { setDupWarning(dup); return; }
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    const payload = {
      person_name:   personKey,
      start_date:    startD,
      end_date:      endD,
      type,
      // Store partial times only when Approved and times are actually filled in
      partial_start: type === 'Approved' && pStart ? pStart : null,
      partial_end:   type === 'Approved' && pEnd   ? pEnd   : null,
      note:          type === 'Request'
        ? encodeAccommodation(accStart, accEnd)
        : note.trim() || null,
      entered_by:    managerInitials,
    };
    const result = isEdit ? await onSave(absence.id, payload) : await onSave(payload);
    if (result?.error) {
      setSaveError(typeof result.error === 'string' ? result.error : 'Save failed — check your connection and try again.');
    }
    savingRef.current = false;
    setSaving(false);
  };

  const handleDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    const result = await onDelete(absence.id);
    if (result?.error) setDeleteError('Delete failed — check your connection.');
    setDeleting(false);
  };

  const person = people.find(p => p.name.trim().toLowerCase() === personKey);
  const canSubmit = personKey && startD && endD && startD <= endD && SELECTABLE_TYPES.some(s => s.key === type);

  // When opened from a dedicated button (hideTypePicker), use the type's label as the noun.
  const entryNoun = hideTypePicker
    ? (TYPE_MAP.get(type)?.label ?? 'Absence')
    : 'Absence';

  return (
    <div className="overlay-backdrop" style={{ zIndex: 310 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="overlay-modal" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15 }}>{isEdit ? `Edit ${entryNoun}` : `Add ${entryNoun}`}</span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* Person / Doctor picker */}
          <div>
            <label className="setup-label">{(type === 'DoctorOff' || type === 'DoctorOnCall') ? 'Doctor' : 'Person'}</label>
            {(type === 'DoctorOff' || type === 'DoctorOnCall') ? (
              <PersonTypeahead
                value={personKey}
                onChange={setPersonKey}
                roster={(doctors ?? DOCTORS).map(d => ({ key: d, label: d, color: null }))}
                placeholder="Search Doctors…"
              />
            ) : (
              <PersonTypeahead
                value={personKey}
                onChange={setPersonKey}
                roster={dedupeByName(people)
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map(p => ({ key: p.name.trim().toLowerCase(), label: p.name, color: p.color ?? null }))}
                placeholder="Search Staff…"
              />
            )}
          </div>

          {/* Category — hidden for dedicated-type buttons (type is pre-set); filtered for Add Absence */}
          {!hideTypePicker && (
          <div>
            <label className="setup-label">Category</label>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(restrictedTypes
                ? SELECTABLE_TYPES.filter(t => restrictedTypes.includes(t.key))
                : SELECTABLE_TYPES
              ).map(t => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => handleTypeSelect(t.key)}
                  className="absence-type-btn"
                  style={{
                    '--type-color': t.color,
                    background:     type === t.key ? t.color : undefined,
                    borderColor:    type === t.key ? t.color : undefined,
                    color:          type === t.key ? '#fff'  : undefined,
                  }}
                >
                  <span className="absence-type-swatch" style={{ background: t.color, opacity: type === t.key ? 0 : 1 }} />
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          )}

          {/* Dates */}
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label className="setup-label">Start Date</label>
              <input type="date" className="setup-input" value={startD}
                onChange={e => { setStartD(e.target.value); if (e.target.value > endD) setEndD(e.target.value); }} />
            </div>
            <div style={{ flex: 1 }}>
              <label className="setup-label">End Date</label>
              <input type="date" className="setup-input" value={endD} min={startD}
                onChange={e => setEndD(e.target.value)} />
            </div>
          </div>

          {/* Partial-time adjustment — optional fields for Approved Time Off */}
          {type === 'Approved' && (
            <div>
              <label className="setup-label">
                Time Adjustment{' '}
                <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional — blank = full day off)</span>
              </label>
              <div style={{ display: 'flex', gap: 12, marginTop: 6 }}>
                <div style={{ flex: 1 }}>
                  <label className="setup-label" style={{ fontSize: 11 }}>Start</label>
                  <input type="time" className="setup-input" value={pStart} onChange={e => setPStart(e.target.value)} />
                </div>
                <div style={{ flex: 1 }}>
                  <label className="setup-label" style={{ fontSize: 11 }}>End</label>
                  <input type="time" className="setup-input" value={pEnd} onChange={e => setPEnd(e.target.value)} />
                </div>
              </div>
            </div>
          )}

          {/* Accommodation time (Request) or free-text note (all other types) */}
          {type === 'Request' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* Late Start row */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Late Start</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {[
                    { label: '9 AM',  value: 540 },
                    { label: '10 AM', value: 600 },
                    { label: '11 AM', value: 660 },
                    { label: '12 PM', value: 720 },
                    { label: '1 PM',  value: 780 },
                  ].map(p => (
                    <button
                      key={p.value}
                      type="button"
                      className={`trp-chip${accStart === p.value ? ' active' : ''}`}
                      style={{
                        background:  accStart === p.value ? '#fff' : undefined,
                        borderColor: accStart === p.value ? '#fff' : undefined,
                        color:       accStart === p.value ? '#111' : undefined,
                      }}
                      onClick={() => setAccStart(accStart === p.value ? null : p.value)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              {/* Early Leave row */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Early Leave</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {[
                    { label: '12 PM', value: 720 },
                    { label: '1 PM',  value: 780 },
                    { label: '2 PM',  value: 840 },
                    { label: '3 PM',  value: 900 },
                    { label: '4 PM',  value: 960 },
                    { label: '5 PM',  value: 1020 },
                  ].map(p => (
                    <button
                      key={p.value}
                      type="button"
                      className={`trp-chip${accEnd === p.value ? ' active' : ''}`}
                      style={{
                        background:  accEnd === p.value ? '#fff' : undefined,
                        borderColor: accEnd === p.value ? '#fff' : undefined,
                        color:       accEnd === p.value ? '#111' : undefined,
                      }}
                      onClick={() => setAccEnd(accEnd === p.value ? null : p.value)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div>
              <label className="setup-label">Note <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input className="setup-input" value={note} onChange={e => setNote(e.target.value)}
                placeholder="" />
            </div>
          )}

          {/* Duplicate warning */}
          {dupWarning && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px', background: 'rgba(245,158,11,0.1)', borderRadius: 8, border: '0.5px solid rgba(245,158,11,0.4)' }}>
              <AlertCircle size={14} style={{ color: '#f59e0b', flexShrink: 0, marginTop: 1 }} />
              <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                <strong>{person?.name ?? dupWarning.person_name}</strong> already has <em>{labelOf(dupWarning.type)}</em>{' '}
                ({formatRange(dupWarning.start_date, dupWarning.end_date)}) overlapping these dates.
                <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                  <button className="btn btn-primary btn-pill" style={{ fontSize: 11, minHeight: 26 }}
                    onClick={() => handleSubmit(true)} disabled={saving}>
                    {saving ? 'Adding…' : 'Add Anyway'}
                  </button>
                  <button className="btn btn-pill" style={{ fontSize: 11, minHeight: 26 }}
                    onClick={() => setDupWarning(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Save / delete error banners — shown inline so the manager sees them with the form */}
          {saveError && (
            <div className="absence-modal-error">
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{saveError}</span>
            </div>
          )}
          {deleteError && (
            <div className="absence-modal-error">
              <AlertCircle size={13} style={{ flexShrink: 0 }} />
              <span>{deleteError}</span>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', padding: '12px 24px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <div>
            {isEdit && (
              <button className="btn btn-pill" style={{ fontSize: 12, color: '#dc2626', borderColor: '#dc2626' }}
                onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : <><Trash2 size={13} /> Delete</>}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-pill" onClick={onClose}>Cancel</button>
            {!dupWarning && (
              <button className="btn btn-primary btn-pill" onClick={() => handleSubmit(false)} disabled={!canSubmit || saving}>
                {saving ? 'Saving…' : isEdit ? 'Save Changes' : `Add ${entryNoun}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Research Modal ────────────────────────────────────────────────────────────

function ResearchModal({ mode, initDate, assignment, people, managerInitials, onSave, onDelete, onClose }) {
  const isEdit = mode === 'edit';
  const [personKey, setPersonKey]   = useState(assignment?.person_name ?? '');
  const [startD,    setStartD]      = useState(assignment?.date ?? initDate ?? '');
  const [endD,      setEndD]        = useState(assignment?.date ?? initDate ?? '');
  const [startTime, setStartTime]   = useState(
    assignment?.start_min != null ? minutesToTimeInput(assignment.start_min) : ''
  );
  const [endTime,   setEndTime]     = useState(
    assignment?.end_min != null ? minutesToTimeInput(assignment.end_min) : ''
  );
  const [note,      setNote]        = useState(assignment?.note ?? '');
  const [saving,      setSaving]      = useState(false);
  const [deleting,    setDeleting]    = useState(false);
  const [saveError,   setSaveError]   = useState(null);
  const [deleteError, setDeleteError] = useState(null);

  const canSave = personKey && startD && endD && startD <= endD;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    const start_min = startTime ? timeInputToMinutes(startTime) : null;
    const end_min   = endTime   ? timeInputToMinutes(endTime)   : null;
    const noteVal   = note.trim() || null;
    if (isEdit) {
      const result = await onSave(assignment.id, {
        person_name: personKey,
        date:        startD,
        start_min,
        end_min,
        note:        noteVal,
      });
      if (result?.error) { setSaveError('Save failed — check your connection and try again.'); setSaving(false); return; }
    } else {
      // Insert one row per calendar day in the range; abort on first error
      let d = parseUTC(startD);
      const endDate = parseUTC(endD);
      while (d <= endDate) {
        const result = await onSave({
          person_name: personKey,
          date:        toDateStr(d),
          start_min,
          end_min,
          note:        noteVal,
          entered_by:  managerInitials ?? null,
        });
        if (result?.error) { setSaveError('Save failed — check your connection and try again.'); setSaving(false); return; }
        d = new Date(d);
        d.setUTCDate(d.getUTCDate() + 1);
      }
    }
    setSaving(false);
    onClose();
  };

  const handleDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    const result = await onDelete(assignment.id);
    if (result?.error) { setDeleteError('Delete failed — check your connection.'); setDeleting(false); return; }
    setDeleting(false);
    onClose();
  };

  return (
    <div className="overlay-backdrop" style={{ zIndex: 310 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="overlay-modal" style={{ maxWidth: 420 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15 }}>{isEdit ? 'Edit Research' : 'Add Research'}</span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* Person */}
          <div>
            <label className="setup-label">Person</label>
            <PersonTypeahead
              value={personKey}
              onChange={setPersonKey}
              roster={dedupeByName(people)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map(p => ({ key: p.name.trim().toLowerCase(), label: p.name, color: p.color ?? null }))}
              placeholder="Search Staff…"
            />
          </div>

          {/* Dates */}
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label className="setup-label">{isEdit ? 'Date' : 'Start Date'}</label>
              <input type="date" className="setup-input" value={startD}
                onChange={e => { setStartD(e.target.value); if (!isEdit && e.target.value > endD) setEndD(e.target.value); }} />
            </div>
            {!isEdit && (
              <div style={{ flex: 1 }}>
                <label className="setup-label">End Date</label>
                <input type="date" className="setup-input" value={endD} min={startD}
                  onChange={e => setEndD(e.target.value)} />
              </div>
            )}
          </div>

          {/* Time window (optional) */}
          <div>
            <label className="setup-label">
              Time Window{' '}
              <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional — blank = all day)</span>
            </label>
            <div style={{ display: 'flex', gap: 12, marginTop: 6 }}>
              <div style={{ flex: 1 }}>
                <label className="setup-label" style={{ fontSize: 11 }}>Start</label>
                <input type="time" className="setup-input" value={startTime} onChange={e => setStartTime(e.target.value)} />
              </div>
              <div style={{ flex: 1 }}>
                <label className="setup-label" style={{ fontSize: 11 }}>End</label>
                <input type="time" className="setup-input" value={endTime} onChange={e => setEndTime(e.target.value)} />
              </div>
            </div>
          </div>

          {/* Note */}
          <div>
            <label className="setup-label">Note <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
            <input className="setup-input" value={note} onChange={e => setNote(e.target.value)} placeholder="E.g. IRB Study, Chart Review…" />
          </div>

          {saveError && <div className="absence-modal-error">{saveError}</div>}
          {deleteError && <div className="absence-modal-error">{deleteError}</div>}

        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', padding: '12px 24px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <div>
            {isEdit && (
              <button className="btn btn-pill" style={{ fontSize: 12, color: '#dc2626', borderColor: '#dc2626' }}
                onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : <><Trash2 size={13} /> Delete</>}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-pill" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary btn-pill" onClick={handleSave} disabled={!canSave || saving}>
              {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Research'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Doctor On Call Entry Modal ──────────────────────────────────────────────

function DoctorOnCallEntryModal({ entry, existingEntries, onSave, onDelete, onClose }) {
  const isEdit = !!entry?.id;
  const [person,  setPerson]  = useState(entry?.person  ?? '');
  const [startD,  setStartD]  = useState(entry?.start   ?? '');
  const [endD,    setEndD]    = useState(entry?.end      ?? '');
  const [note,    setNote]    = useState(entry?.note     ?? '');
  const [saving,  setSaving]  = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saveError, setSaveError] = useState('');

  const canSave = person.trim() && startD && endD && endD >= startD;

  const handleSave = async () => {
    if (!canSave) return;
    setSaveError('');
    setSaving(true);
    await onSave({
      id: entry?.id ?? `doc-${Date.now()}`,
      person: person.trim(),
      start: startD,
      end: endD,
      note: note.trim() || null,
    });
    setSaving(false);
  };

  const handleDelete = async () => {
    if (!entry?.id) return;
    setDeleting(true);
    await onDelete(entry.id);
    setDeleting(false);
  };

  return (
    <div className="overlay-backdrop" style={{ zIndex: 320 }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="overlay-modal" style={{ maxWidth: 380 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15, display: 'flex', alignItems: 'center', gap: 7 }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: DOCTOR_ONCALL_COLOR, flexShrink: 0, display: 'inline-block' }} />
            {isEdit ? 'Edit' : 'Add'} Doctor On Call
          </span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="overlay-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label className="setup-label">Doctor</label>
            <select className="setup-input" value={person} onChange={e => setPerson(e.target.value)}>
              <option value="">— Select —</option>
              {DOCTORS.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label className="setup-label">Start Date</label>
              <input
                type="date" className="setup-input" value={startD}
                onChange={e => { setStartD(e.target.value); if (e.target.value > endD) setEndD(e.target.value); }}
              />
            </div>
            <div style={{ flex: 1 }}>
              <label className="setup-label">End Date</label>
              <input
                type="date" className="setup-input" value={endD} min={startD}
                onChange={e => setEndD(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="setup-label">Note <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional — e.g. Swap w/ Dr. R, Covering Dr. A)</span></label>
            <input className="setup-input" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Swap w/ Dr. R" maxLength={80} />
          </div>
        </div>
        {saveError && (
          <div style={{ padding: '0 24px 8px', fontSize: 12, color: '#dc2626' }}>{saveError}</div>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', padding: '12px 24px', borderTop: '0.5px solid var(--border)', flexShrink: 0 }}>
          <div>
            {isEdit && (
              <button className="btn btn-pill" style={{ fontSize: 12, color: '#dc2626', borderColor: '#dc2626' }}
                onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : <><Trash2 size={13} /> Delete</>}
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-pill" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary btn-pill" onClick={handleSave} disabled={!canSave || saving}>
              {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Add Entry'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Calendar bar hover tooltip ───────────────────────────────────────────────

function CalBarTooltip({ tip }) {
  if (!tip) return null;
  const { items, x, above, anchorY } = tip;
  return (
    <div
      style={{
        position: 'fixed',
        left: Math.min(x, window.innerWidth - 200),
        top: above ? anchorY - 6 : anchorY + 6,
        transform: above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        padding: '7px 10px',
        zIndex: 9999,
        pointerEvents: 'none',
        minWidth: 150,
        maxWidth: 240,
        boxShadow: '0 4px 14px rgba(0,0,0,0.35)',
      }}
    >
      {items.map((item, i) => (
        <div
          key={i}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            ...(i > 0 ? { marginTop: 5, paddingTop: 5, borderTop: '1px solid var(--border)' } : {}),
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: item.color, flexShrink: 0 }} />
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.name}</span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', paddingLeft: 13, lineHeight: 1.4 }}>{item.detail}</div>
        </div>
      ))}
    </div>
  );
}

// ─── Week row with spanning bars ──────────────────────────────────────────────

function WeekRow({ week, viewMonth, absences, closures, personByKey, todayStr, onDayClick, onDayDoubleClick, onAbsenceClick, activeCategories, currentWeekDates, dayPanelDate, oncallSettings, oncallOverrides, techDateOverrides, people, isAdmin, onTechBarClick, eligiblePool, dragRange, onCellMouseDown, onCellMouseEnter, suppressClickRef, researchAssignments, onResearchClick, showOncallPanel, doctorOncall, onDoctorOncallBarClick, notesByDate }) {
  const weekStart = toDateStr(week[0]);
  const weekEnd   = toDateStr(week[6]);
  const clickTimerRef = useRef(null);

  // Bar hover tooltip state
  const [barTip, setBarTip] = useState(null);
  const showBarTip = (e, items) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const above = rect.top > window.innerHeight * 0.55;
    setBarTip({ items, x, above, anchorY: above ? rect.top : rect.bottom });
  };
  const hideBarTip = () => setBarTip(null);

  // On-call: use Monday (index 1 in Sun–Sat row) to determine ISO week
  const rowMonday = week[1];
  const rowWeekStr = rowMonday ? isoWeekUTC(rowMonday) : null;

  const weekMonStr = toDateStr(week[1]); // Monday of this calendar row
  const showOnCallBar = activeCategories.has('OnCall') && !!(oncallSettings?.rotation?.length) && !!(oncallSettings?.anchorWeek);

  // Per-day on-call computation — handles both date-range overrides and week overrides
  const techOnCallByDay = (showOnCallBar && oncallSettings)
    ? week.map(day => getOnCallForDate(toDateStr(day), oncallSettings, oncallOverrides ?? [], techDateOverrides ?? []))
    : null;

  // Group consecutive same-person days into segments for bar rendering
  const techOnCallSegments = (() => {
    if (!techOnCallByDay) return [];
    const segs = [];
    let segStart = null;
    let segResult = null;
    for (let i = 0; i <= 7; i++) {
      const curr = techOnCallByDay[i]; // undefined at i=7 (loop end sentinel)
      const isSame = curr && segResult && curr.person === segResult.person && curr.isOverride === segResult.isOverride;
      if (!isSame) {
        if (segResult !== null && segStart !== null) segs.push({ startCol: segStart, endCol: i - 1, result: segResult });
        segStart = curr ? i : null;
        segResult = curr ?? null;
      }
    }
    return segs;
  })();
  const hasOnCallBar = techOnCallSegments.length > 0;

  // Block-start detection: show a tag only when the on-call person changes from the previous week.
  const onCallResult = ((showOncallPanel || showOnCallBar) && oncallSettings && rowWeekStr)
    ? getOnCallForWeek(rowWeekStr, oncallSettings, oncallOverrides ?? [])
    : null;
  const prevWeekStr = rowWeekStr ? addWeeks(rowWeekStr, -1) : null;
  const prevOnCallResult = ((showOncallPanel || showOnCallBar) && oncallSettings && prevWeekStr)
    ? getOnCallForWeek(prevWeekStr, oncallSettings, oncallOverrides ?? [])
    : null;
  const isBlockStart = !!(onCallResult &&
    onCallResult.person !== prevOnCallResult?.person &&
    (showOncallPanel || showOnCallBar));
  const onCallNameKey = isBlockStart ? onCallResult?.person?.trim()?.toLowerCase() : null;
  const hasAbsenceConflict = isBlockStart && onCallNameKey
    ? absences.some(a => a.person_name === onCallNameKey && a.start_date <= weekEnd && a.end_date >= weekStart)
    : false;

  // Highlight if any day of this calendar row falls in the board's current week
  const isCurrentWeek = week.some(d => currentWeekDates.has(toDateStr(d)));

  // Current-month date range within this week — used to prevent bars from
  // appearing twice at month boundaries (same week shows in both month panels).
  const thisMonthDays = week.filter(d => d.getUTCMonth() === viewMonth);
  const thisMonthStart = thisMonthDays.length > 0 ? toDateStr(thisMonthDays[0]) : null;
  const thisMonthEnd   = thisMonthDays.length > 0 ? toDateStr(thisMonthDays[thisMonthDays.length - 1]) : null;
  const inThisMonth = (start, end) =>
    thisMonthStart != null && end >= thisMonthStart && start <= thisMonthEnd;

  const weekAbsences = absences
    .filter(a => isAdmin && a.end_date >= weekStart && a.start_date <= weekEnd
      && activeCategories.has(canonicalType(a.type))
      && (canonicalType(a.type) !== 'Request' || isAdmin)
      && inThisMonth(a.start_date, a.end_date))
    .sort((a, b) => a.start_date.localeCompare(b.start_date) || a.person_name.localeCompare(b.person_name));

  // Closure bars — holidays and office closures controlled by separate toggles
  const weekClosures = closures.filter(c => {
    if (c.endDate < weekStart || c.startDate > weekEnd) return false;
    if (!inThisMonth(c.startDate, c.endDate)) return false;
    return c.kind === 'holiday' ? activeCategories.has('Holiday') : activeCategories.has('Closed');
  });

  // Research bars for this week
  const weekResearch = (activeCategories.has('Research') && researchAssignments?.length)
    ? researchAssignments.filter(ra => ra.date >= weekStart && ra.date <= weekEnd && inThisMonth(ra.date, ra.date))
    : [];

  // Click on cell → open day panel
  const handleCellInteraction = (ds, e) => {
    if (suppressClickRef?.current) { suppressClickRef.current = false; return; }
    const rect = e.currentTarget.getBoundingClientRect();
    onDayClick(ds, rect);
  };

  // Jump icon → navigate to that week on the board
  const handleJumpClick = (ds, e) => {
    e.stopPropagation();
    onDayDoubleClick(ds);
  };

  // Separate holidays (rendered as inline labels in cells) from office-closed (full bars)
  const weekHolidays    = weekClosures.filter(c => c.kind === 'holiday');
  const weekOfficeClosed = weekClosures.filter(c => c.kind !== 'holiday');

  // Doctor on-call entries that overlap this week (teal bars, lane 0+)
  const showDoctorOncallBars = activeCategories.has('DoctorOncallRotation') && !!(doctorOncall?.length);
  const weekDoctorOncall = showDoctorOncallBars
    ? (doctorOncall ?? []).filter(e => e.end >= weekStart && e.start <= weekEnd && inThisMonth(e.start, e.end))
    : [];

  // Lane layout: doctor on-call entries first, then tech on-call, then closures/absences/research
  const docBarCount = weekDoctorOncall.length;
  const techBarLane = docBarCount; // tech on-call starts after all doctor on-call bars
  const techBarCount = hasOnCallBar ? 1 : 0; // still 1 lane regardless of split count
  const barOffset = docBarCount + techBarCount; // closures/absences/research start here

  // Notes for days in this week — only for days belonging to this panel's viewMonth
  // to prevent a note from appearing twice in the overflow row of the adjacent month panel
  const weekNotes = (activeCategories.has('Note') && notesByDate)
    ? week.flatMap(d => d.getUTCMonth() === viewMonth ? (notesByDate.get(toDateStr(d)) ?? []) : [])
    : [];

  const allBars = docBarCount + techBarCount + weekOfficeClosed.length + weekAbsences.length + weekResearch.length + weekNotes.length;

  return (
    <div
      className={`absence-week-row${isCurrentWeek ? ' absence-week-row--current-week' : ''}`}
    >
      {week.map((day, col) => {
        const ds = toDateStr(day);
        const isThisMonth = day.getUTCMonth() === viewMonth;
        const isToday = ds === todayStr;
        const isPanelDay = ds === dayPanelDate;
        const isInDragRange = dragRange && ds >= dragRange.start && ds <= dragRange.end;
        const dayHoliday = weekHolidays.find(h => h.startDate === ds);
        return (
          <div
            key={col}
            className={`absence-day-cell${isToday ? ' absence-day-cell--today' : ''}${isPanelDay ? ' absence-day-cell--selected' : ''}${isInDragRange ? ' absence-day-cell--drag' : ''}`}
            onClick={(e) => handleCellInteraction(ds, e)}
            onMouseDown={isAdmin ? (e) => { if (e.button === 0) onCellMouseDown?.(ds, e); } : undefined}
            onMouseEnter={isAdmin ? () => onCellMouseEnter?.(ds) : undefined}
          >
            <span className={`absence-day-num${!isThisMonth ? ' absence-day-num--other' : ''}`}>
              {day.getUTCDate()}
            </span>
            {dayHoliday && (
              <div style={{
                display: 'inline-flex', alignItems: 'center', gap: 3,
                fontSize: 10, fontWeight: 600,
                color: HOLIDAY_COLOR,
                background: 'rgba(56,189,248,0.1)',
                border: '0.5px solid rgba(56,189,248,0.3)',
                borderRadius: 4,
                padding: '2px 5px',
                marginTop: 3,
                overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                maxWidth: '100%', pointerEvents: 'none',
              }}>
                🌴 {dayHoliday.label}
              </div>
            )}
            <button
              className="absence-day-jump-btn"
              onClick={(e) => handleJumpClick(ds, e)}
              title="Jump To This Week"
            >
              <ArrowUpRight size={13} />
            </button>
          </div>
        );
      })}

      {allBars > 0 && (
        <div className="absence-bars-layer" style={{ pointerEvents: 'none' }}>
          {/* Doctor on-call bars — teal, date-range based, lanes 0..N */}
          {weekDoctorOncall.map((entry, laneIdx) => {
            const barStart = entry.start < weekStart ? weekStart : entry.start;
            const barEnd   = entry.end   > weekEnd   ? weekEnd   : entry.end;
            const startCol = week.findIndex(d => toDateStr(d) === barStart);
            const endCol   = week.findIndex(d => toDateStr(d) === barEnd);
            if (startCol < 0 || endCol < 0) return null;
            const isBarStart = entry.start >= weekStart;
            const isBarEnd   = entry.end   <= weekEnd;
            const label = `${entry.person} · Dr. On Call${entry.note ? ` · ${entry.note}` : ''}`;
            const tipItems = [{ color: DOCTOR_ONCALL_COLOR, name: entry.person, detail: `Dr. On Call · ${formatRange(entry.start, entry.end)}${entry.note ? ` · ${entry.note}` : ''}` }];
            return (
              <div
                key={`doc-${entry.id}`}
                className="absence-bar doctor-oncall-cal-bar"
                style={{
                  left:   `calc(${startCol} / 7 * 100% + 2px)`,
                  width:  `calc(${endCol - startCol + 1} / 7 * 100% - 4px)`,
                  top:    `${30 + laneIdx * 22}px`,
                  background: DOCTOR_ONCALL_COLOR,
                  borderRadius: `${isBarStart ? 3 : 0}px ${isBarEnd ? 3 : 0}px ${isBarEnd ? 3 : 0}px ${isBarStart ? 3 : 0}px`,
                  opacity: 0.9,
                  pointerEvents: 'auto',
                  cursor: isAdmin ? 'pointer' : 'default',
                }}
                title={label}
                onMouseEnter={e => showBarTip(e, tipItems)}
                onMouseLeave={hideBarTip}
                onClick={isAdmin ? (e) => { e.stopPropagation(); onDoctorOncallBarClick?.(entry, weekMonStr); } : undefined}
              >
                <span className="absence-bar-label">{label}</span>
              </div>
            );
          })}
          {/* Tech On-Call bar — per-day segments; overrides shown in person's color */}
          {hasOnCallBar && techOnCallSegments.map((seg, idx) => {
            const isFirst = idx === 0;
            const isLast  = idx === techOnCallSegments.length - 1;
            const leftOffset = isFirst ? 2 : 0;
            const rightPad   = isLast  ? 2 : 0;
            const segPersonColor = seg.result.isOverride
              ? (people ?? []).find(p => p.name.trim().toLowerCase() === seg.result.person?.trim()?.toLowerCase())?.color ?? ONCALL_COLOR
              : ONCALL_COLOR;
            const segLabel = `${seg.result.person} · ${seg.result.isOverride ? 'On Call Switch' : 'Tech On Call'}`;
            const tipDetail = seg.result.isOverride
              ? `Override · ${formatRange(toDateStr(week[seg.startCol]), toDateStr(week[seg.endCol]))}${seg.result.note ? ` · ${seg.result.note}` : ''}`
              : (() => {
                  const blockPos = getBlockPosition(dateStrToIsoWeek(toDateStr(week[seg.startCol])), oncallSettings);
                  if (!blockPos) return '';
                  const bStart = addWeeks(dateStrToIsoWeek(toDateStr(week[seg.startCol])), -(blockPos.weekInBlock - 1));
                  const bEnd   = addWeeks(dateStrToIsoWeek(toDateStr(week[seg.startCol])), blockPos.totalWeeks - blockPos.weekInBlock);
                  return `Tech On Call · ${formatBlockRange(bStart, bEnd)}`;
                })();
            return (
              <div
                key={idx}
                className="absence-bar oncall-cal-bar"
                style={{
                  left:         `calc(${seg.startCol} / 7 * 100% + ${leftOffset}px)`,
                  width:        `calc(${seg.endCol - seg.startCol + 1} / 7 * 100% - ${leftOffset + rightPad}px)`,
                  top:          `${30 + techBarLane * 22}px`,
                  background:   segPersonColor,
                  borderRadius: `${isFirst ? 3 : 0}px ${isLast ? 3 : 0}px ${isLast ? 3 : 0}px ${isFirst ? 3 : 0}px`,
                  opacity:      0.88,
                  pointerEvents: 'auto',
                  cursor:       isAdmin ? 'pointer' : 'default',
                }}
                title={segLabel}
                onMouseEnter={e => showBarTip(e, [{ color: segPersonColor, name: seg.result.person, detail: tipDetail }])}
                onMouseLeave={hideBarTip}
                onClick={isAdmin ? (e) => { e.stopPropagation(); onTechBarClick?.(weekMonStr); } : undefined}
              >
                <span className="absence-bar-label">{segLabel}</span>
              </div>
            );
          })}
          {/* Office-closed bars (holidays are now rendered as inline cell labels) */}
          {weekOfficeClosed.map((closure, laneIdx) => {
            const barStart = closure.startDate < weekStart ? weekStart : closure.startDate;
            const barEnd   = closure.endDate   > weekEnd   ? weekEnd   : closure.endDate;
            const startCol = week.findIndex(d => toDateStr(d) === barStart);
            const endCol   = week.findIndex(d => toDateStr(d) === barEnd);
            if (startCol < 0 || endCol < 0) return null;
            const isSStart = closure.startDate >= weekStart;
            const isSEnd   = closure.endDate   <= weekEnd;
            const locSuffix = closure.locations ? ` – ${closure.locations.join(', ')}` : '';
            const barLabel  = `${closure.label}${locSuffix}`;
            const closureTipDetail = `${formatRange(closure.startDate, closure.endDate)}${locSuffix}`;
            return (
              <div
                key={`c-${closure.startDate}-${closure.kind}-${laneIdx}`}
                className="absence-bar closure-bar"
                style={{
                  left:         `calc(${startCol} / 7 * 100% + 2px)`,
                  width:        `calc(${endCol - startCol + 1} / 7 * 100% - 4px)`,
                  top:          `${30 + (barOffset + laneIdx) * 22}px`,
                  background:   CLOSED_COLOR,
                  borderRadius: `${isSStart ? 3 : 0}px ${isSEnd ? 3 : 0}px ${isSEnd ? 3 : 0}px ${isSStart ? 3 : 0}px`,
                  pointerEvents: 'auto',
                  cursor: 'default',
                }}
                title={barLabel}
                onMouseEnter={e => showBarTip(e, [{ color: CLOSED_COLOR, name: closure.label || 'Clinic Closed', detail: closureTipDetail }])}
                onMouseLeave={hideBarTip}
              >
                <span className="absence-bar-label">{barLabel}</span>
                {closure.kind === 'office_closed' && <Building2 size={9} style={{ flexShrink: 0, marginLeft: 3, opacity: 0.9 }} />}
              </div>
            );
          })}

          {/* Absence bars after office-closed bars */}
          {weekAbsences.map((absence, idx) => {
            const laneIdx = weekOfficeClosed.length + idx;
            const barStart = absence.start_date < weekStart ? weekStart : absence.start_date;
            const barEnd   = absence.end_date   > weekEnd   ? weekEnd   : absence.end_date;
            const startCol = week.findIndex(d => toDateStr(d) === barStart);
            const endCol   = week.findIndex(d => toDateStr(d) === barEnd);
            if (startCol < 0 || endCol < 0) return null;

            const person   = personByKey.get(absence.person_name);
            const color    = colorOf(absence.type);
            const accommodationStr = absence.type === 'Request' ? formatAccommodationLabel(absence.note) : null;
            const requestSuffix = absence.type === 'Request' ? (accommodationStr ? ` · ${accommodationStr}` : ' · Off') : '';
            const label    = `${person?.name ?? absence.person_name} · ${shortOf(absence.type)}${requestSuffix}`;
            const isStart  = absence.start_date >= weekStart;
            const isEnd    = absence.end_date   <= weekEnd;
            const absName  = person?.name ?? absence.person_name;
            const noteStr = (absence.note && absence.type !== 'Request') ? ` · ${absence.note}` : '';
            const absTipDetail = `${shortOf(absence.type)} · ${formatRange(absence.start_date, absence.end_date)}${requestSuffix}${noteStr}`;

            return (
              <div
                key={absence.id}
                className="absence-bar"
                style={{
                  left:       `calc(${startCol} / 7 * 100% + 2px)`,
                  width:      `calc(${endCol - startCol + 1} / 7 * 100% - 4px)`,
                  top:        `${30 + (barOffset + laneIdx) * 22}px`,
                  background: color,
                  borderRadius: `${isStart ? 3 : 0}px ${isEnd ? 3 : 0}px ${isEnd ? 3 : 0}px ${isStart ? 3 : 0}px`,
                  pointerEvents: 'auto',
                }}
                onClick={onAbsenceClick ? e => { e.stopPropagation(); onAbsenceClick(absence); } : undefined}
                title={label}
                onMouseEnter={e => showBarTip(e, [{ color, name: absName, detail: absTipDetail }])}
                onMouseLeave={hideBarTip}
              >
                <span className="absence-bar-label">{label}</span>
                {absence.partial_start && <Clock size={9} style={{ flexShrink: 0, marginLeft: 3, opacity: 0.9 }} />}
              </div>
            );
          })}

          {/* Research bars */}
          {weekResearch.map((ra, idx) => {
            const laneIdx = barOffset + weekOfficeClosed.length + weekAbsences.length + idx;
            const startCol = week.findIndex(d => toDateStr(d) === ra.date);
            if (startCol < 0) return null;
            const person = personByKey.get((ra.person_name ?? '').trim().toLowerCase());
            const displayName = person?.name ?? ra.person_name;
            const timeStr = ra.start_min != null
              ? ` · ${minutesToTime(ra.start_min)}–${minutesToTime(ra.end_min ?? ra.start_min)}`
              : '';
            const label = `${displayName} · Research${timeStr}`;
            const resTipDetail = `Research · ${formatDateDisplay(ra.date)}${timeStr}`;
            return (
              <div
                key={`research-${ra.id}`}
                className="absence-bar"
                style={{
                  left:        `calc(${startCol} / 7 * 100% + 2px)`,
                  width:       `calc(1 / 7 * 100% - 4px)`,
                  top:         `${30 + laneIdx * 22}px`,
                  background:  RESEARCH_COLOR,
                  borderRadius: 3,
                  pointerEvents: 'auto',
                  cursor: onResearchClick ? 'pointer' : 'default',
                }}
                onClick={e => { e.stopPropagation(); onResearchClick?.(ra); }}
                title={label}
                onMouseEnter={e => showBarTip(e, [{ color: RESEARCH_COLOR, name: displayName, detail: resTipDetail }])}
                onMouseLeave={hideBarTip}
              >
                <span className="absence-bar-label">{label}</span>
              </div>
            );
          })}

          {/* Note bars — single-day, grey, rendered in bars layer so they are never buried */}
          {weekNotes.map((note, idx) => {
            const laneIdx = barOffset + weekOfficeClosed.length + weekAbsences.length + weekResearch.length + idx;
            const startCol = week.findIndex(d => toDateStr(d) === note.date);
            if (startCol < 0) return null;
            return (
              <div
                key={`note-${note.id}`}
                className="absence-bar"
                style={{
                  left:        `calc(${startCol} / 7 * 100% + 2px)`,
                  width:       `calc(1 / 7 * 100% - 4px)`,
                  top:         `${30 + laneIdx * 22}px`,
                  background:  NOTE_COLOR,
                  borderRadius: 3,
                  pointerEvents: 'none',
                  opacity: 0.85,
                }}
                title={note.label}
              >
                <span className="absence-bar-label">{note.label}</span>
              </div>
            );
          })}
        </div>
      )}
      <CalBarTooltip tip={barTip} />
    </div>
  );
}

// ─── Upcoming panel ───────────────────────────────────────────────────────────

function UpcomingPanel({ absences, closures, personByKey, todayStr, onAbsenceClick, activeCategories, oncallSettings, oncallOverrides, people, researchAssignments, onResearchClick, showOncallPanel }) {
  const cutoff = (() => { const d = parseUTC(todayStr); d.setUTCDate(d.getUTCDate() + 30); return toDateStr(d); })();

  const upcomingAbsences = absences
    .filter(a => a.end_date >= todayStr && a.start_date <= cutoff && activeCategories.has(canonicalType(a.type)))
    .map(a => ({
      key: `a-${a.id}`,
      date: a.start_date,
      color: colorOf(a.type),
      title: personByKey.get(a.person_name)?.name ?? a.person_name,
      detail: `${labelOf(a.type)} · ${formatRange(a.start_date, a.end_date)}`,
      note: a.partial_start ? `${a.partial_start}–${a.partial_end}` : (a.note ?? null),
      onClick: onAbsenceClick ? () => onAbsenceClick(a) : null,
    }));

  const upcomingClosures = closures
    .filter(c => {
      if (c.endDate < todayStr || c.startDate > cutoff) return false;
      return c.kind === 'holiday' ? activeCategories.has('Holiday') : activeCategories.has('Closed');
    })
    .map(c => {
      const locStr = c.locations ? c.locations.join(', ') + ' closed' : 'All locations closed';
      const dateRange = c.startDate === c.endDate
        ? formatDateDisplay(c.startDate)
        : formatRange(c.startDate, c.endDate);
      return {
        key: `c-${c.startDate}-${c.endDate}-${c.kind}`,
        date: c.startDate,
        color: c.kind === 'holiday' ? HOLIDAY_COLOR : CLOSED_COLOR,
        title: c.kind === 'holiday' ? c.label : locStr,
        detail: c.kind === 'holiday'
          ? dateRange
          : `${dateRange}${c.label ? ` — ${c.label}` : ''}`,
        note: null,
        onClick: null,
      };
    });

  // On-call entries: one per week that falls within the next 30 days
  const upcomingOncall = [];
  if (showOncallPanel && oncallSettings?.rotation?.length > 0 && oncallSettings?.anchorWeek) {
    const todayDate = parseUTC(todayStr);
    const cutoffDate = parseUTC(cutoff);
    // Start from Monday of today's week
    let weekMon = mondayOfWeek(isoWeekUTC(todayDate));
    while (weekMon <= cutoffDate) {
      const monStr = toDateStr(weekMon);
      if (monStr <= cutoff) {
        const wk = isoWeekUTC(weekMon);
        const result = getOnCallForWeek(wk, oncallSettings, oncallOverrides ?? []);
        if (result) {
          const pColor = (people ?? []).find(p => p.name.trim().toLowerCase() === result.person.trim().toLowerCase())?.color ?? ONCALL_COLOR;
          upcomingOncall.push({
            key: `oncall-${wk}`,
            date: monStr,
            color: pColor,
            title: result.person,
            detail: `Tech On Call · ${wk.replace('-W', ' W')}${result.isOverride ? ' (override)' : ''} (rotation)`,
            note: null,
            onClick: null,
          });
        }
      }
      const next = new Date(weekMon);
      next.setUTCDate(next.getUTCDate() + 7);
      weekMon = next;
    }
  }

  // Research upcoming entries
  const upcomingResearch = (activeCategories.has('Research') && researchAssignments?.length)
    ? researchAssignments
        .filter(ra => ra.date >= todayStr && ra.date <= cutoff)
        .map(ra => {
          const person = personByKey.get((ra.person_name ?? '').trim().toLowerCase());
          const timeNote = ra.start_min != null
            ? `${minutesToTime(ra.start_min)} – ${minutesToTime(ra.end_min ?? ra.start_min)}`
            : null;
          return {
            key: `research-${ra.id}`,
            date: ra.date,
            color: RESEARCH_COLOR,
            title: person?.name ?? ra.person_name,
            detail: `Research · ${formatDateDisplay(ra.date)}`,
            note: timeNote ?? ra.note ?? null,
            onClick: onResearchClick ? () => onResearchClick(ra) : null,
          };
        })
    : [];

  const upcoming = [...upcomingAbsences, ...upcomingClosures, ...upcomingOncall, ...upcomingResearch]
    .sort((a, b) => a.date.localeCompare(b.date));

  return (
    <div className="absence-upcoming-section">
      <div className="absence-upcoming-title">Upcoming 30 days</div>
      <div className="absence-upcoming-list">
        {upcoming.length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '16px 0', textAlign: 'center' }}>No upcoming absences or closures</div>
        )}
        {upcoming.map(item => (
          <div
            key={item.key}
            className={`absence-upcoming-item${item.onClick ? '' : ' absence-upcoming-item--static'}`}
            onClick={item.onClick ?? undefined}
            style={item.onClick ? undefined : { cursor: 'default' }}
          >
            <div className="absence-upcoming-dot" style={{ background: item.color }} />
            <div className="absence-upcoming-info">
              <div className="absence-upcoming-name">{item.title}</div>
              <div className="absence-upcoming-detail">{item.detail}</div>
              {item.note && <div className="absence-upcoming-note">{item.note}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Day panel (anchored near clicked cell) ───────────────────────────────────

function DayPanel({ dateStr, rect, absences, personByKey, holidayDetail, dayClosures, dayNotes, isAdmin, managerInitials, onClose, onJumpAndClose, onAddAbsence, onAddRequest, onAddDoctorOff, onAddDoctorOnCall, onAddTechOnCall, onAbsenceClick, onToggleHolidayOpen, onMoveHoliday, onResetMove, onSetHolidayScope, onAddClosure, onDeleteClosure, onAddResearch, researchTableReady, onAddNote, onDeleteNote }) {
  // Staff (non-admin) cannot see individual absence entries (Callout, Sick, Approved, Tardy, etc.)
  // They can only see the informational categories visible in the legend (Holiday, Note, Research, On Call).
  const dayAbsences = isAdmin
    ? absences.filter(a => a.start_date <= dateStr && a.end_date >= dateStr)
    : [];
  const d = parseUTC(dateStr);
  const dateLabel = `${DOW[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;

  const [togglingHoliday, setTogglingHoliday] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [scopeEditorOpen, setScopeEditorOpen] = useState(false);
  const [scopeSelection, setScopeSelection] = useState(null);
  const [scopeSaving, setScopeSaving] = useState(false);
  const [showMoveUI, setShowMoveUI] = useState(false);
  const [moveDate, setMoveDate] = useState('');
  const [moveSaving, setMoveSaving] = useState(false);

  const panelWidth = 300;
  let left = Math.round(rect.left);
  if (left + panelWidth > window.innerWidth - 12) left = window.innerWidth - panelWidth - 12;
  if (left < 8) left = 8;
  let top = Math.round(rect.bottom + 6);
  if (top + 320 > window.innerHeight - 8) top = Math.round(rect.top) - 326;
  if (top < 8) top = 8;

  const computedDate = holidayDetail?.computedDate ?? dateStr;
  const moveMin = (() => { const dm = parseUTC(computedDate); dm.setUTCDate(dm.getUTCDate() - 7); return dm.toISOString().slice(0, 10); })();
  const moveMax = (() => { const dm = parseUTC(computedDate); dm.setUTCDate(dm.getUTCDate() + 7); return dm.toISOString().slice(0, 10); })();

  const openScopeEditor = () => {
    setScopeSelection(holidayDetail?.closedLocations ?? null);
    setScopeEditorOpen(true);
  };

  const toggleScopeLocation = (loc) => {
    setScopeSelection(prev => {
      const current = prev ?? CLOSURE_LOCATIONS; // null means all selected
      if (current.includes(loc)) {
        const next = current.filter(l => l !== loc);
        return next.length === 0 ? [] : next;
      } else {
        const next = [...current, loc];
        return next.length === CLOSURE_LOCATIONS.length ? null : next; // null = all
      }
    });
  };

  const openMoveUI = () => {
    setMoveDate(dateStr);
    setShowMoveUI(true);
  };

  const handleToggleHoliday = async () => {
    setTogglingHoliday(true);
    if (holidayDetail?.status === 'open') {
      if (holidayDetail.openOverrideId) await onToggleHolidayOpen('remove', holidayDetail.openOverrideId, null);
    } else {
      await onToggleHolidayOpen('add', null, { date: dateStr, kind: 'holiday_open', entered_by: managerInitials ?? null });
    }
    setTogglingHoliday(false);
  };

  const handleSaveScope = async () => {
    setScopeSaving(true);
    await onSetHolidayScope(dateStr, holidayDetail.name, scopeSelection);
    setScopeSaving(false);
    setScopeEditorOpen(false);
  };

  const handleMoveSubmit = async () => {
    if (!moveDate || moveDate === computedDate) return;
    setMoveSaving(true);
    await onMoveHoliday(holidayDetail.name, moveDate);
    setMoveSaving(false);
    setShowMoveUI(false);
    onClose();
  };

  const handleDeleteClosure = async (id) => {
    setDeletingId(id);
    await onDeleteClosure(id);
    setDeletingId(null);
  };

  return (
    <div
      className="day-panel"
      style={{ top, left, width: panelWidth }}
      onClick={e => e.stopPropagation()}
    >
      <div className="day-panel-header">
        <span className="day-panel-date">{dateLabel}</span>
        <button className="btn btn-icon" style={{ minHeight: 24, padding: '2px 4px' }} onClick={onClose}>
          <X size={13} />
        </button>
      </div>

      {/* Holiday label — informational only, no clinic closure management */}
      {holidayDetail && holidayDetail.status !== 'moved_away' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 14px 4px' }}>
          <span style={{ fontSize: 13 }}>🌴</span>
          <span style={{ fontSize: 12, fontWeight: 600, color: HOLIDAY_COLOR }}>
            {holidayDetail.name}
          </span>
        </div>
      )}

      {/* Office-closed entries */}
      {dayClosures.length > 0 && (
        <div className="day-panel-closures">
          {dayClosures.map(c => (
            <div key={c.id} className="day-panel-closure-item">
              <Building2 size={11} style={{ color: CLOSED_COLOR, flexShrink: 0 }} />
              <span className="day-panel-closure-label">
                {c.label}
                {c.locations && c.locations.length > 0 && (
                  <span style={{ opacity: 0.65, fontSize: 10, marginLeft: 4 }}>
                    ({c.locations.join(', ')})
                  </span>
                )}
              </span>
              {isAdmin && (
                <button
                  className="btn btn-icon"
                  style={{ minHeight: 20, padding: '1px 3px', marginLeft: 'auto', color: 'var(--text-muted)' }}
                  onClick={() => handleDeleteClosure(c.id)}
                  disabled={deletingId === c.id}
                  title="Delete Closure"
                >
                  {deletingId === c.id ? '…' : <Trash2 size={11} />}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Notes for this day */}
      {dayNotes?.length > 0 && (
        <div className="day-panel-closures">
          {dayNotes.map(n => (
            <div key={n.id} className="day-panel-closure-item">
              <span style={{ fontSize: 11, color: NOTE_COLOR, flexShrink: 0 }}>●</span>
              <span className="day-panel-closure-label" style={{ color: NOTE_COLOR }}>{n.label}</span>
              {isAdmin && (
                <button
                  className="btn btn-icon"
                  style={{ minHeight: 20, padding: '1px 3px', marginLeft: 'auto', color: 'var(--text-muted)' }}
                  onClick={() => onDeleteNote(n.id)}
                  title="Delete Note"
                >
                  <Trash2 size={11} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="day-panel-absence-list">
        {dayAbsences.length === 0 && dayClosures.length === 0 && (!dayNotes || dayNotes.length === 0) && (
          <div className="day-panel-empty">{isAdmin ? 'No Absences This Day' : 'No entries this day'}</div>
        )}
        {isAdmin && dayAbsences.length === 0 && dayClosures.length > 0 && (
          <div className="day-panel-empty">No staff absences</div>
        )}
        {dayAbsences.map(a => {
          const person = personByKey.get(a.person_name);
          const color = colorOf(a.type);
          return (
            <div
              key={a.id}
              className={`day-panel-absence-item${onAbsenceClick ? '' : ' day-panel-absence-item--static'}`}
              onClick={onAbsenceClick ? () => onAbsenceClick(a) : undefined}
            >
              <span className="day-panel-dot" style={{ background: color }} />
              <span className="day-panel-name">{person?.name ?? a.person_name}</span>
              <span className="day-panel-type" style={{ color }}>{shortOf(a.type)}</span>
            </div>
          );
        })}
      </div>

      <div className="day-panel-actions">
        {isAdmin && (
          <>
            <button
              className="btn btn-pill btn-primary"
              style={{ fontSize: 11, minHeight: 26, gap: 4, width: '100%' }}
              onClick={() => onAddAbsence(dateStr)}
            >
              <Plus size={11} /> Add Absence
            </button>
            <div style={{ borderTop: '0.5px solid var(--border)', margin: '2px 0' }} />
            {onAddResearch && researchTableReady && (
              <button
                className="btn btn-pill"
                style={{ fontSize: 11, minHeight: 26, gap: 4, width: '100%', color: RESEARCH_COLOR, borderColor: RESEARCH_COLOR }}
                onClick={() => onAddResearch(dateStr)}
              >
                <Plus size={11} /> Research
              </button>
            )}
            {onAddDoctorOnCall && (
              <button
                className="btn btn-pill"
                style={{ fontSize: 11, minHeight: 26, gap: 4, width: '100%', color: DOCTOR_ONCALL_COLOR, borderColor: DOCTOR_ONCALL_COLOR }}
                onClick={() => onAddDoctorOnCall(dateStr)}
              >
                <Plus size={11} /> Dr On Call
              </button>
            )}
            {onAddTechOnCall && (
              <button
                className="btn btn-pill"
                style={{ fontSize: 11, minHeight: 26, gap: 4, width: '100%', color: ONCALL_COLOR, borderColor: ONCALL_COLOR }}
                onClick={() => onAddTechOnCall(dateStr)}
              >
                <Plus size={11} /> Tech on Call
              </button>
            )}
            {onAddNote && (
              <button
                className="btn btn-pill"
                style={{ fontSize: 11, minHeight: 26, gap: 4, width: '100%' }}
                onClick={() => onAddNote(dateStr)}
              >
                <Plus size={11} /> Note
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── History view ─────────────────────────────────────────────────────────────

// ─── RosterPanel ──────────────────────────────────────────────────────────────
// Lists every person once (deduped by personKey), with their personal-absence
// day-counts for the selected time range.  Clicking a row opens PersonAbsenceDetail.
function RosterPanel({ people, absences, onPersonClick }) {
  const [search, setSearch]   = useState('');
  const [range,  setRange]    = useState('last12');

  const roster = useMemo(() => dedupeByName(people), [people]);

  const todayStr = useMemo(localTodayStr, []);
  const cutoff   = useMemo(() => rangeCutoffStr(range), [range]);

  // Per-personKey day counts for the three personal-absence categories.
  const personSummary = useMemo(() => {
    const acc = {};
    for (const a of absences) {
      const ct = canonicalType(a.type);
      if (!PERSONAL_ABSENCE_TYPES.includes(ct)) continue;
      if (cutoff && a.start_date < cutoff) continue;
      if (a.start_date > todayStr) continue; // skip future entries
      const k = a.person_name;
      if (!acc[k]) acc[k] = { Callout: 0, Sick: 0, Approved: 0 };
      acc[k][ct] = (acc[k][ct] || 0) + absenceDays(a);
    }
    return acc;
  }, [absences, cutoff, todayStr]);

  const filtered = useMemo(() => {
    if (!search.trim()) return roster;
    const q = search.trim().toLowerCase();
    return roster.filter(p => p.name.toLowerCase().includes(q));
  }, [roster, search]);

  const RANGE_OPTIONS = [
    { key: 'last12',   label: 'Last 12 Mo.' },
    { key: 'thisyear', label: 'This Year' },
    { key: 'alltime',  label: 'All Time' },
  ];

  return (
    <div className="absence-roster">
      <div className="absence-roster-controls">
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {RANGE_OPTIONS.map(r => (
            <button key={r.key} className={`pill small${range === r.key ? ' active' : ''}`} onClick={() => setRange(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          className="setup-input"
          placeholder="Search staff…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          style={{ maxWidth: 200, fontSize: 12, height: 28, padding: '0 8px' }}
        />
      </div>
      <div className="absence-roster-list">
        {filtered.map(p => {
          const key = p.name.trim().toLowerCase();
          const s = personSummary[key] ?? {};
          const hasActivity = (s.Callout ?? 0) + (s.Sick ?? 0) + (s.Approved ?? 0) > 0;
          return (
            <div key={key} className="absence-roster-row" onClick={() => onPersonClick(key, p)}>
              <span className="absence-roster-row-dot" style={{ background: p.color }} />
              <span className="absence-roster-row-name">{p.name}</span>
              {hasActivity ? (
                <span className="absence-roster-row-counts">
                  {s.Callout > 0 && (
                    <span className="absence-roster-count-chip" style={{ background: `${colorOf('Callout')}18`, color: colorOf('Callout'), borderColor: `${colorOf('Callout')}50` }}>
                      {s.Callout}d callout
                    </span>
                  )}
                  {s.Sick > 0 && (
                    <span className="absence-roster-count-chip" style={{ background: `${colorOf('Sick')}18`, color: colorOf('Sick'), borderColor: `${colorOf('Sick')}50` }}>
                      {s.Sick}d sick
                    </span>
                  )}
                  {s.Approved > 0 && (
                    <span className="absence-roster-count-chip" style={{ background: `${colorOf('Approved')}18`, color: colorOf('Approved'), borderColor: `${colorOf('Approved')}50` }}>
                      {s.Approved}d PTO
                    </span>
                  )}
                </span>
              ) : (
                <span className="absence-roster-row-none">—</span>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div style={{ padding: '32px 16px', textAlign: 'center', fontSize: 13, color: 'var(--text-muted)' }}>
            No staff match
          </div>
        )}
      </div>
    </div>
  );
}

// ─── PersonAbsenceDetail ──────────────────────────────────────────────────────
// Shows one person's personal-absence history with day-count totals.
// Linked tech+admin records are merged by personKey (same lowercased name).
function PersonAbsenceDetail({ personKey, personName, personColor, absences, onBack }) {
  const [range, setRange] = useState('last12');

  const todayStr = useMemo(localTodayStr, []);
  const cutoff   = useMemo(() => rangeCutoffStr(range), [range]);

  const entries = useMemo(() =>
    absences
      .filter(a => {
        if (a.person_name !== personKey) return false;
        if (!PERSONAL_ABSENCE_TYPES.includes(canonicalType(a.type))) return false;
        if (cutoff && a.start_date < cutoff) return false;
        return true;
      })
      .sort((a, b) => b.start_date.localeCompare(a.start_date)),
  [absences, personKey, cutoff]);

  const counts = useMemo(() => {
    const c = { Callout: 0, Sick: 0, Approved: 0 };
    for (const a of entries) {
      const ct = canonicalType(a.type);
      if (c[ct] !== undefined) c[ct] += absenceDays(a);
    }
    return c;
  }, [entries]);

  const RANGE_OPTIONS = [
    { key: 'last12',   label: 'Last 12 Mo.' },
    { key: 'thisyear', label: 'This Year' },
    { key: 'alltime',  label: 'All Time' },
  ];

  const DETAIL_TYPES = [
    { key: 'Callout',  label: 'Last-Minute Callout',  color: colorOf('Callout')  },
    { key: 'Tardy',    label: 'Tardy',                color: colorOf('Tardy')    },
    { key: 'Sick',     label: 'Sick',                 color: colorOf('Sick')     },
    { key: 'Approved', label: 'Approved Time Off',    color: colorOf('Approved') },
  ];

  return (
    <div className="absence-roster">
      {/* Sub-header: back + name + range */}
      <div className="absence-roster-detail-header">
        <button className="btn btn-icon" onClick={onBack} title="Back to roster">
          <ChevronLeft size={16} />
        </button>
        <span className="absence-roster-row-dot" style={{ background: personColor, width: 10, height: 10, borderRadius: '50%', display: 'inline-block', flexShrink: 0 }} />
        <span style={{ fontWeight: 600, fontSize: 14 }}>{personName}</span>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 4 }}>
          {RANGE_OPTIONS.map(r => (
            <button key={r.key} className={`pill small${range === r.key ? ' active' : ''}`} onClick={() => setRange(r.key)}>
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Totals */}
      <div className="absence-roster-totals">
        {DETAIL_TYPES.map(({ key, label, color }) => (
          <div key={key} className="absence-roster-total-chip" style={{ borderColor: `${color}50`, background: `${color}10` }}>
            <span className="absence-roster-total-count" style={{ color }}>{counts[key]}</span>
            <span className="absence-roster-total-label">{label}</span>
            <span className="absence-roster-total-unit" style={{ color: 'var(--text-muted)' }}>days</span>
          </div>
        ))}
      </div>

      {/* Entry list */}
      <div className="absence-history-list">
        {entries.length === 0 ? (
          <div className="absence-history-empty">No absences in this period</div>
        ) : (
          entries.map(a => {
            const color = colorOf(a.type);
            const days  = absenceDays(a);
            return (
              <div key={a.id} className="absence-history-row" style={{ cursor: 'default' }}>
                <div className="absence-history-row-dot" style={{ background: color }} />
                <div className="absence-history-row-date">{formatRange(a.start_date, a.end_date)}</div>
                <div className="absence-history-row-type" style={{ background: color }}>{labelOf(a.type)}</div>
                {days > 1 && (
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0 }}>{days}d</div>
                )}
                {a.note && <div className="absence-history-row-note">{a.note}</div>}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

const STAFF_HISTORY_TYPES = new Set(['DoctorOff', 'DoctorOnCall']);

function AbsenceHistory({ absences, people, personByKey, onAbsenceClick, isAdmin }) {
  const [selectedKey, setSelectedKey] = useState('');
  const [selectedYear, setSelectedYear] = useState('all');
  // History type filter — staff only see DoctorOff + DoctorOnCall
  const [activeTypes, setActiveTypes] = useState(() =>
    isAdmin ? new Set(SELECTABLE_TYPES.map(t => t.key)) : new Set(STAFF_HISTORY_TYPES)
  );

  // All years present in absences data
  const allYears = [...new Set(absences.map(a => a.start_date.slice(0, 4)))].sort().reverse();

  const personAbsences = absences.filter(a => {
    if (selectedKey && a.person_name !== selectedKey) return false;
    if (selectedYear !== 'all' && !a.start_date.startsWith(selectedYear)) return false;
    // Use canonical type so old 'Partial' rows pass through when 'Approved' is active
    if (!activeTypes.has(canonicalType(a.type))) return false;
    return true;
  }).sort((a, b) => b.start_date.localeCompare(a.start_date));

  // Summary counts by category for selected person + year (ignoring type filter for summary).
  // Old 'Partial' rows are counted under 'Approved' via LEGACY_REMAP.
  const summaryBase = absences.filter(a => {
    if (selectedKey && a.person_name !== selectedKey) return false;
    if (selectedYear !== 'all' && !a.start_date.startsWith(selectedYear)) return false;
    return true;
  });
  const counts = Object.fromEntries(ABSENCE_TYPES.map(t => [
    t.key,
    summaryBase.filter(a => canonicalType(a.type) === t.key).length,
  ]));
  const totalDays = summaryBase.reduce((sum, a) => {
    const start = parseUTC(a.start_date), end = parseUTC(a.end_date);
    return sum + Math.round((end - start) / 86400000) + 1;
  }, 0);

  const toggleType = (key) => {
    setActiveTypes(prev => {
      const next = new Set(prev);
      if (next.has(key)) { if (next.size > 1) next.delete(key); }
      else next.add(key);
      return next;
    });
  };

  const selectedPerson = personByKey.get(selectedKey);

  return (
    <div className="absence-history">
      {/* Controls */}
      <div className="absence-history-controls">
        {/* Person selector — admin only */}
        {isAdmin && (
          <select
            className="setup-input"
            style={{ maxWidth: 200, fontSize: 13 }}
            value={selectedKey}
            onChange={e => setSelectedKey(e.target.value)}
          >
            <option value="">All Staff</option>
            {[...people].sort((a, b) => a.name.localeCompare(b.name)).map(p => (
              <option key={p.id} value={p.name.trim().toLowerCase()}>{p.name}</option>
            ))}
          </select>
        )}

        {/* Year filter */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <button
            className={`pill small${selectedYear === 'all' ? ' active' : ''}`}
            onClick={() => setSelectedYear('all')}
          >All Time</button>
          {allYears.map(y => (
            <button
              key={y}
              className={`pill small${selectedYear === y ? ' active' : ''}`}
              onClick={() => setSelectedYear(y)}
            >{y}</button>
          ))}
        </div>

        {/* Category filter — staff only see DoctorOff + DoctorOnCall */}
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(isAdmin ? SELECTABLE_TYPES : SELECTABLE_TYPES.filter(t => STAFF_HISTORY_TYPES.has(t.key))).map(t => (
            <button
              key={t.key}
              className="absence-type-filter-btn"
              style={{
                background:  activeTypes.has(t.key) ? t.color : undefined,
                borderColor: activeTypes.has(t.key) ? t.color : undefined,
                color:       activeTypes.has(t.key) ? '#fff'  : undefined,
                opacity:     activeTypes.has(t.key) ? 1 : 0.45,
              }}
              onClick={() => toggleType(t.key)}
            >
              {t.short}
            </button>
          ))}
        </div>
      </div>

      {/* Summary counts */}
      {summaryBase.length > 0 && (
        <div className="absence-history-summary">
          <div className="absence-history-summary-header">
            {selectedPerson
              ? <><span style={{ fontWeight: 700 }}>{selectedPerson.name}</span> — </>
              : 'All Staff — '
            }
            {selectedYear !== 'all' ? selectedYear : 'All Time'} · {totalDays} Day{totalDays !== 1 ? 's' : ''} Total
          </div>
          <div className="absence-history-summary-counts">
            {ABSENCE_TYPES.filter(t => counts[t.key] > 0).map(t => (
              <span key={t.key} className="absence-history-count-chip"
                style={{ background: `${t.color}18`, borderColor: `${t.color}40`, color: t.color }}>
                <span style={{ fontWeight: 700 }}>{counts[t.key]}</span> {t.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Chronological list */}
      <div className="absence-history-list">
        {personAbsences.length === 0 && (
          <div style={{ color: 'var(--text-muted)', fontSize: 13, padding: '32px 0', textAlign: 'center' }}>
            {selectedKey ? 'No Absences Recorded For This Person' : 'No Absences Match The Selected Filters'}
          </div>
        )}
        {personAbsences.map(a => {
          const person = personByKey.get(a.person_name);
          const color  = colorOf(a.type);
          return (
            <div key={a.id} className="absence-history-row" style={{ cursor: onAbsenceClick ? 'pointer' : 'default' }} onClick={onAbsenceClick ? () => onAbsenceClick(a) : undefined}>
              <div className="absence-history-row-dot" style={{ background: color }} />
              <div className="absence-history-row-date">{formatRange(a.start_date, a.end_date)}</div>
              {!selectedKey && (
                <div className="absence-history-row-person" style={{ color: person?.color }}>
                  {person?.name ?? a.person_name}
                </div>
              )}
              <div className="absence-history-row-type" style={{ color }}>
                {labelOf(a.type)}
                {a.partial_start && (
                  <span style={{ opacity: 0.7, fontSize: 10, marginLeft: 5 }}>
                    {a.partial_start}–{a.partial_end}
                  </span>
                )}
              </div>
              {a.note && <div className="absence-history-row-note">{a.note}</div>}
              {a.entered_by && (
                <div className="absence-history-row-meta">Entered By {a.entered_by}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Drag-range chooser ───────────────────────────────────────────────────────

function RangeChooser({ start, end, x, y, onAddAbsence, onClose }) {
  const width = 200;
  const left = Math.min(Math.max(x - width / 2, 8), window.innerWidth - width - 8);
  const top  = Math.min(y + 10, window.innerHeight - 120);
  const label = start === end ? formatDateDisplay(start) : formatRange(start, end);
  return (
    <div
      className="range-chooser"
      style={{ top, left, width }}
      onClick={e => e.stopPropagation()}
    >
      <div className="range-chooser-label">{label}</div>
      <button className="btn btn-pill range-chooser-btn" onClick={onAddAbsence}>
        Add Absence
      </button>
    </div>
  );
}

// ─── Tech On-Call Override Modal ───────────────────────────────────────────────

// ─── Doctor On-Call Override Modal ─────────────────────────────────────────────

const OVERRIDE_INPUT_STYLE = {
  padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)',
  background: 'var(--bg-surface)', color: 'var(--text-primary)', fontSize: 13, width: '100%',
};
const OVERRIDE_LABEL_STYLE = {
  fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase',
  letterSpacing: '0.05em', marginBottom: 5, display: 'block',
};
const OVERRIDE_SECTION_STYLE = {
  display: 'flex', flexDirection: 'column', gap: 4,
};
const OVERRIDE_BODY_STYLE = {
  padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 16,
};

function DocOncallOverrideModal({ initStart, initEnd, existingEntries, onSave, onDelete, onClose }) {
  const [startStr, setStartStr] = useState(initStart ?? '');
  const [endStr,   setEndStr]   = useState(initEnd   ?? initStart ?? '');
  const [person,   setPerson]   = useState('');
  const [note,     setNote]     = useState('');
  const [saving,   setSaving]   = useState(false);

  const handleStartChange = (val) => {
    setStartStr(val);
    if (endStr < val) setEndStr(val);
  };
  const handleSave = async () => {
    if (!startStr || !endStr || !person || saving) return;
    setSaving(true);
    await onSave({ id: `doc-${Date.now()}`, person, start: startStr, end: endStr, note: note.trim() || null });
    setSaving(false);
    onClose();
  };

  const overlapping = (existingEntries ?? []).filter(e => e.end >= startStr && e.start <= endStr);

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className="overlay-modal" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: DOCTOR_ONCALL_COLOR, flexShrink: 0, display: 'inline-block' }} />
            Dr. On Call · Coverage Override
          </span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>
        <div style={OVERRIDE_BODY_STYLE}>
          {/* Date row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div style={OVERRIDE_SECTION_STYLE}>
              <label style={OVERRIDE_LABEL_STYLE}>From</label>
              <input type="date" style={OVERRIDE_INPUT_STYLE} value={startStr}
                onChange={e => handleStartChange(e.target.value)} />
            </div>
            <div style={OVERRIDE_SECTION_STYLE}>
              <label style={OVERRIDE_LABEL_STYLE}>To</label>
              <input type="date" style={OVERRIDE_INPUT_STYLE} value={endStr} min={startStr}
                onChange={e => setEndStr(e.target.value)} />
            </div>
          </div>
          {/* Doctor */}
          <div style={OVERRIDE_SECTION_STYLE}>
            <label style={OVERRIDE_LABEL_STYLE}>Who covers</label>
            <select style={OVERRIDE_INPUT_STYLE} value={person} onChange={e => setPerson(e.target.value)}>
              <option value="">— Select doctor —</option>
              {DOCTORS.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          {/* Note */}
          <div style={OVERRIDE_SECTION_STYLE}>
            <label style={OVERRIDE_LABEL_STYLE}>Note <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span></label>
            <input type="text" style={OVERRIDE_INPUT_STYLE} value={note}
              onChange={e => setNote(e.target.value)} placeholder="e.g. Holiday swap" maxLength={80} />
          </div>
          <button
            className="btn btn-primary btn-pill"
            style={{ alignSelf: 'flex-end', minHeight: 36, padding: '0 20px' }}
            disabled={!startStr || !endStr || !person || saving}
            onClick={handleSave}
          >
            {saving ? 'Saving…' : 'Save Override'}
          </button>
          {overlapping.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <div style={{ ...OVERRIDE_LABEL_STYLE, marginBottom: 8 }}>Existing Coverage This Period</div>
              {overlapping.map(o => (
                <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)', padding: '5px 0', borderBottom: '0.5px solid var(--border)' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ color: 'var(--text-primary)' }}>{o.person}</strong>
                    <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>{formatRange(o.start, o.end)}{o.note ? ` · ${o.note}` : ''}</span>
                  </div>
                  {onDelete && (
                    <button
                      onClick={() => onDelete(o.id)}
                      title="Delete this entry"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 3, borderRadius: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}
                      onMouseEnter={e => e.currentTarget.style.color = '#ef4444'}
                      onMouseLeave={e => e.currentTarget.style.color = 'var(--text-muted)'}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Tech On-Call Override Modal ────────────────────────────────────────────────

function TechOncallOverrideModal({ weekMonStr, settings, techDateOverrides, eligiblePool, people, onClose, onSave, onDelete }) {
  const defaultEnd = addOffsetDays(weekMonStr, 6);
  const [startStr, setStartStr] = useState(weekMonStr);
  const [endStr,   setEndStr]   = useState(defaultEnd);
  const [note,     setNote]     = useState('');
  const [saving,   setSaving]   = useState(false);

  const personColor = (name) =>
    (people ?? []).find(p => p.name.trim().toLowerCase() === name.trim().toLowerCase())?.color ?? ONCALL_COLOR;

  const handleStartChange = (val) => {
    if (!val) return;
    setStartStr(val);
    if (endStr < val) setEndStr(val);
  };
  const handleSave = async (personName) => {
    if (!startStr || !endStr || saving) return;
    setSaving(true);
    await onSave({ id: `tdo-${Date.now()}`, person: personName, start: startStr, end: endStr, note: note.trim() || null });
    setSaving(false);
    setNote('');
  };

  const normalPerson = settings?.anchorWeek && startStr
    ? getOnCallPerson(dateStrToIsoWeek(startStr), settings)
    : null;

  const sortedOverrides = [...(techDateOverrides ?? [])].sort((a, b) => a.start.localeCompare(b.start));

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className="overlay-modal" style={{ maxWidth: 400 }} onClick={e => e.stopPropagation()}>
        <div className="overlay-header">
          <span style={{ fontWeight: 600, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: ONCALL_COLOR, flexShrink: 0, display: 'inline-block' }} />
            Tech On Call · Coverage Override
          </span>
          <button className="overlay-close" onClick={onClose}><X size={16} /></button>
        </div>

        <div style={OVERRIDE_BODY_STYLE}>
          {/* Date row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div style={OVERRIDE_SECTION_STYLE}>
              <label style={OVERRIDE_LABEL_STYLE}>From</label>
              <input type="date" style={OVERRIDE_INPUT_STYLE} value={startStr}
                onChange={e => handleStartChange(e.target.value)} />
            </div>
            <div style={OVERRIDE_SECTION_STYLE}>
              <label style={OVERRIDE_LABEL_STYLE}>To</label>
              <input type="date" style={OVERRIDE_INPUT_STYLE} value={endStr} min={startStr}
                onChange={e => setEndStr(e.target.value)} />
            </div>
          </div>

          {/* Note */}
          <div style={OVERRIDE_SECTION_STYLE}>
            <label style={OVERRIDE_LABEL_STYLE}>Note <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(optional)</span></label>
            <input type="text" style={OVERRIDE_INPUT_STYLE} value={note}
              onChange={e => setNote(e.target.value)} placeholder="e.g. covering swap" maxLength={60} />
          </div>

          {/* Info: who's normally on call */}
          {normalPerson && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: 8, background: 'var(--bg-surface)', border: '1px solid var(--border)' }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Rotation:</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{normalPerson}</span>
            </div>
          )}

          {/* Person picker */}
          <div style={OVERRIDE_SECTION_STYLE}>
            <label style={OVERRIDE_LABEL_STYLE}>Who covers this period</label>
            <div className="oncall-pool-pills" style={{ gap: 8 }}>
              {(eligiblePool ?? []).map(p => (
                <button
                  key={p.id}
                  className="oncall-pool-pill"
                  disabled={saving || !startStr || !endStr}
                  onClick={() => handleSave(p.name)}
                >
                  <span className="oncall-pool-pill-dot" style={{ background: p.color }} />
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* Existing date-range overrides */}
          {sortedOverrides.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
              <div style={{ ...OVERRIDE_LABEL_STYLE, marginBottom: 8 }}>Existing Overrides</div>
              {sortedOverrides.map(o => {
                const personColor = (people ?? []).find(p => p.name.trim().toLowerCase() === o.person?.trim()?.toLowerCase())?.color ?? ONCALL_COLOR;
                return (
                  <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '5px 0', borderBottom: '0.5px solid var(--border)' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: personColor, flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong style={{ color: 'var(--text-primary)' }}>{o.person}</strong>
                      <span style={{ marginLeft: 6, color: 'var(--text-muted)' }}>{o.start === o.end ? o.start : `${o.start} – ${o.end}`}{o.note ? ` · ${o.note}` : ''}</span>
                    </div>
                    {onDelete && (
                      <button
                        onClick={() => onDelete(o.id)}
                        title="Delete this override"
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 3, borderRadius: 4, display: 'flex', alignItems: 'center', flexShrink: 0 }}
                        onMouseEnter={e => e.currentTarget.style.color = '#ef4444'}
                        onMouseLeave={e => e.currentTarget.style.color = 'var(--text-muted)'}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

// ─── Main calendar ────────────────────────────────────────────────────────────

export default function AbsenceCalendar({ onClose, currentWeek, onJumpToWeek }) {
  const {
    data, absences, addAbsence, editAbsence, removeAbsence, managerInitials, addLog,
    calendarOverrides, addCalendarOverride, removeCalendarOverride, isAdmin,
    oncall, oncallOverrides, saveOncall,
    researchAssignments, researchTableReady, addResearchAssignment, editResearchAssignment, removeResearchAssignment,
  } = useApp();
  const people      = data.people ?? [];
  const doctors     = (data.providers ?? []).map(p => p.name);
  const personByKey = useMemo(
    () => new Map(people.map(p => [p.name.trim().toLowerCase(), p])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.people],
  );

  // Eligible pool: techs with the 'On Call' role, deduped by name
  const eligiblePool = useMemo(
    () => dedupeByName(people.filter(p => (p.roles ?? []).includes('On Call'))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.people],
  );
  const eligibleNames = useMemo(
    () => new Set(eligiblePool.map(p => p.name)),
    [eligiblePool],
  );
  // Use the raw rotation as stored — filtering by eligibleNames shifted blocks
  // when a person in the rotation lacked the 'On Call' role flag, causing the
  // calendar to show a different person than the rotation list for each block.
  // eligibleNames is still used by the popover's add-override UI below.
  const effectiveOncallSettings = useMemo(() => oncall ?? null, [oncall]);

  // Doctor on-call rotation array (date-range based, separate from tech on-call ISO-week rotation)
  const doctorOncall = useMemo(() => oncall?.doctorOncall ?? [], [oncall]);

  const handleSaveDoctorOncallEntry = useCallback(async (entry) => {
    const existing = oncall?.doctorOncall ?? [];
    const idx = existing.findIndex(e => e.id === entry.id);
    const next = idx >= 0
      ? existing.map((e, i) => (i === idx ? entry : e))
      : [...existing, entry];
    const sorted = [...next].sort((a, b) => a.start.localeCompare(b.start));
    await saveOncall({ ...(oncall ?? {}), doctorOncall: sorted });
    setDocOncallModal(null);
  }, [oncall, saveOncall]);

  const handleDeleteDoctorOncallEntry = useCallback(async (id) => {
    const existing = oncall?.doctorOncall ?? [];
    await saveOncall({ ...(oncall ?? {}), doctorOncall: existing.filter(e => e.id !== id) });
    setDocOncallModal(null);
  }, [oncall, saveOncall]);

  const handleSaveTechDateOverride = useCallback(async (entry) => {
    const existing = oncall?.techDateOverrides ?? [];
    const idx = existing.findIndex(e => e.id === entry.id);
    const next = idx >= 0
      ? existing.map((e, i) => (i === idx ? entry : e))
      : [...existing, entry];
    const sorted = [...next].sort((a, b) => a.start.localeCompare(b.start));
    await saveOncall({ ...(oncall ?? {}), techDateOverrides: sorted });
    addLog({ action: `Tech on-call date split: ${entry.person} ${entry.start}–${entry.end}${entry.note ? ` · ${entry.note}` : ''}`, initials: managerInitials ?? undefined });
  }, [oncall, saveOncall, addLog, managerInitials]);

  const handleDeleteTechDateOverride = useCallback(async (id) => {
    const existing = oncall?.techDateOverrides ?? [];
    const found = existing.find(e => e.id === id);
    await saveOncall({ ...(oncall ?? {}), techDateOverrides: existing.filter(e => e.id !== id) });
    if (found) addLog({ action: `Tech on-call date split removed: ${found.person} ${found.start}–${found.end}`, initials: managerInitials ?? undefined });
  }, [oncall, saveOncall, addLog, managerInitials]);

  const todayStr = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();

  // Open on the current actual month — not the board week's Monday, which can
  // fall in the prior month (e.g. the week of Sep 1–5 has Monday Aug 31).
  // Open on today's month. Use UTC to match how all calendar dates are computed.
  const _initToday = new Date();
  const [view,           setView]           = useState('calendar'); // 'calendar' | 'history' | 'roster'
  // Roster sub-navigation: null = roster list, object = { key, name, color } for person detail
  const [rosterPerson,   setRosterPerson]   = useState(null);
  const [showOncallPanel, setShowOncallPanel] = useState(false);
  const [viewYear,  setViewYear]  = useState(_initToday.getUTCFullYear());
  const [viewMonth, setViewMonth] = useState(_initToday.getUTCMonth());
  const [modal,          setModal]          = useState(null); // absence modal
  const [showCalendarLog, setShowCalendarLog] = useState(false); // calendar change log drawer
  const [closureModal,   setClosureModal]   = useState(null); // { initStart, initEnd }
  const [rangeChooser,   setRangeChooser]   = useState(null); // { start, end, x, y }
  const [dayPanel,       setDayPanel]       = useState(null); // { dateStr, rect }
  const [researchModal,  setResearchModal]  = useState(null); // null | { mode, initDate, assignment }
  const [dragRange,    setDragRange]    = useState(null); // { start, end } dateStr
  const dragActiveRef   = useRef(false);
  const dragStartRef    = useRef(null);
  const dragRangeRef    = useRef(null);
  const dragConfirmedRef = useRef(false);
  const suppressClickRef = useRef(false);
  const scrollerRef     = useRef(null);    // 3-panel native scroll container
  const prevPanelRef    = useRef(null);    // prev-month panel element
  const currPanelRef    = useRef(null);    // current-month panel element
  const isSettlingRef   = useRef(false);   // true while we programmatically reset scrollTop
  const [techOverrideModal, setTechOverrideModal] = useState(null); // { weekMonStr }
  const [noteModal, setNoteModal] = useState(null); // null | { dateStr }
  const [docOncallModal, setDocOncallModal] = useState(null); // null | { entry } — entry has id when editing

  // Category filter chips — staff view only shows non-personal types
  const CAL_CAT_STORAGE_KEY = isAdmin ? 'shiftcraft.cal.cat.admin' : 'shiftcraft.cal.cat.staff';
  const [activeCategories, setActiveCategories] = useState(() => {
    const allKeys = new Set([...SELECTABLE_TYPES.map(t => t.key), 'Closed', 'Holiday', 'Research', 'OnCall', 'DoctorOncallRotation', 'Note']);
    const staffDefaults = new Set(['DoctorOff', 'DoctorOnCall', 'Holiday', 'Research', 'OnCall', 'DoctorOncallRotation', 'Note']);
    try {
      const storageKey = isAdmin ? 'shiftcraft.cal.cat.admin' : 'shiftcraft.cal.cat.staff';
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const arr = JSON.parse(saved);
        // Accept saved keys that are valid; also ensure DoctorOncallRotation is always included
        // for users who saved before it was added (so new category shows by default on upgrade).
        const validKeys = arr.filter(k => allKeys.has(k));
        if (validKeys.length > 0) {
          const s = new Set(validKeys);
          if (!arr.includes('DoctorOncallRotation')) s.add('DoctorOncallRotation');
          // DoctorOnCall absence records always follow DoctorOncallRotation (no separate toggle)
          if (s.has('DoctorOncallRotation')) s.add('DoctorOnCall'); else s.delete('DoctorOnCall');
          return s;
        }
      }
    } catch { /* ignore */ }
    return isAdmin ? new Set([...SELECTABLE_TYPES.map(t => t.key), 'Closed', 'Holiday', 'Research', 'OnCall', 'DoctorOncallRotation', 'Note']) : staffDefaults;
  });
  // Persist to localStorage whenever categories change
  useEffect(() => {
    try { localStorage.setItem(CAL_CAT_STORAGE_KEY, JSON.stringify([...activeCategories])); } catch { /* ignore */ }
  }, [activeCategories, CAL_CAT_STORAGE_KEY]);
  const toggleCategory = useCallback((key) => {
    setActiveCategories(prev => {
      const next = new Set(prev);
      if (next.has(key)) { if (next.size > 1) next.delete(key); }
      else next.add(key);
      return next;
    });
  }, []);

  // ─── Holiday / override derived data ───────────────────────────────────────

  // Federal holidays for current + adjacent years
  const federalHolidays = useMemo(() => {
    return [
      ...getFederalHolidays(viewYear - 1),
      ...getFederalHolidays(viewYear),
      ...getFederalHolidays(viewYear + 1),
    ];
  }, [viewYear]);

  // movedByName: Map<holidayName, override> — holiday_moved overrides
  const movedByName = useMemo(
    () => new Map((calendarOverrides ?? []).filter(o => o.kind === 'holiday_moved').map(o => [o.holiday_name, o])),
    [calendarOverrides]
  );

  // openByDate: Map<dateStr, override> — holiday_open overrides
  const openByDate = useMemo(
    () => new Map((calendarOverrides ?? []).filter(o => o.kind === 'holiday_open').map(o => [o.date, o])),
    [calendarOverrides]
  );

  // scopeByDate: Map<dateStr, override> — holiday_scope overrides
  const scopeByDate = useMemo(
    () => new Map((calendarOverrides ?? []).filter(o => o.kind === 'holiday_scope').map(o => [o.date, o])),
    [calendarOverrides]
  );

  // officeClosedByDate: Map<dateStr, override[]>
  const officeClosedByDate = useMemo(() => {
    const map = new Map();
    (calendarOverrides ?? []).filter(o => o.kind === 'office_closed').forEach(o => {
      if (!map.has(o.date)) map.set(o.date, []);
      map.get(o.date).push(o);
    });
    return map;
  }, [calendarOverrides]);

  // notesByDate: Map<dateStr, calendarOverride[]>
  const notesByDate = useMemo(() => {
    const map = new Map();
    (calendarOverrides ?? []).filter(o => o.kind === 'note').forEach(o => {
      const arr = map.get(o.date) ?? [];
      arr.push(o);
      map.set(o.date, arr);
    });
    return map;
  }, [calendarOverrides]);

  // movedToByDate: Map<movedToDate, { name, originalDate, id }>
  const movedToByDate = useMemo(() => {
    const map = new Map();
    for (const [name, ovr] of movedByName) {
      const originalHoliday = federalHolidays.find(h => h.name === name);
      if (originalHoliday) {
        map.set(ovr.date, { name, originalDate: originalHoliday.date, id: ovr.id });
      }
    }
    return map;
  }, [movedByName, federalHolidays]);

  // closureMap: use buildClosureMap — accounts for moves, open overrides, scope
  const closureMap = useMemo(
    () => buildClosureMap(federalHolidays, calendarOverrides ?? []),
    [federalHolidays, calendarOverrides]
  );

  // officeClosedSpans: group consecutive same-label+locations DB rows into date spans.
  // Lets WeekRow render one spanning bar instead of N single-day bars.
  const officeClosedSpans = useMemo(() => {
    const entries = (calendarOverrides ?? [])
      .filter(o => o.kind === 'office_closed')
      .sort((a, b) => a.date.localeCompare(b.date));

    const spans = [];
    for (const entry of entries) {
      const locKey = JSON.stringify((entry.locations ?? null) === null ? null : [...(entry.locations ?? [])].sort());
      const lbl = entry.label ?? '';
      const last = spans[spans.length - 1];
      if (last && last._locKey === locKey && last.label === lbl && dayAfter(last.endDate) === entry.date) {
        last.endDate = entry.date;
        last.ids.push(entry.id);
      } else {
        spans.push({ startDate: entry.date, endDate: entry.date, label: lbl, locations: entry.locations ?? null, ids: [entry.id], _locKey: locKey });
      }
    }
    return spans;
  }, [calendarOverrides]);

  // allClosures: display-only array (startDate/endDate) for WeekRow bars + UpcomingPanel
  const allClosures = useMemo(() => {
    const result = [];
    // Holidays: always single-day
    for (const [date, entry] of closureMap) {
      if (entry.kind !== 'holiday') continue;
      result.push({
        kind: 'holiday',
        startDate: date, endDate: date,
        label: `${entry.name}${entry.moved ? ' (moved)' : ''}`,
        locations: entry.closedLocations,
      });
    }
    // Office-closed: grouped spans
    for (const span of officeClosedSpans) {
      result.push({
        kind: 'office_closed',
        startDate: span.startDate, endDate: span.endDate,
        label: span.label,
        locations: span.locations,
        ids: span.ids,
      });
    }
    return result.sort((a, b) => a.startDate.localeCompare(b.startDate));
  }, [closureMap, officeClosedSpans]);

  // Per-date holiday detail for the DayPanel
  const holidayDetailByDate = useMemo(() => {
    const map = new Map();

    // Original computed holiday dates
    for (const h of federalHolidays) {
      const movedOvr = movedByName.get(h.name);
      const openOvr = openByDate.get(h.date);
      const scopeOvr = scopeByDate.get(h.date);

      if (movedOvr) {
        map.set(h.date, {
          status: 'moved_away',
          name: h.name,
          movedToDate: movedOvr.date,
          movedOverrideId: movedOvr.id,
          computedDate: h.date,
          closedLocations: null,
          scopeOverrideId: null,
          openOverrideId: null,
        });
      } else if (openOvr) {
        map.set(h.date, {
          status: 'open',
          name: h.name,
          openOverrideId: openOvr.id,
          computedDate: h.date,
          movedToDate: null,
          movedOverrideId: null,
          closedLocations: null,
          scopeOverrideId: null,
        });
      } else if (scopeOvr) {
        map.set(h.date, {
          status: 'scoped',
          name: h.name,
          closedLocations: scopeOvr.locations ?? [],
          scopeOverrideId: scopeOvr.id,
          computedDate: h.date,
          movedToDate: null,
          movedOverrideId: null,
          openOverrideId: null,
        });
      } else {
        map.set(h.date, {
          status: 'observed',
          name: h.name,
          closedLocations: null,
          computedDate: h.date,
          movedToDate: null,
          movedOverrideId: null,
          openOverrideId: null,
          scopeOverrideId: null,
        });
      }
    }

    // Moved-to dates (where the holiday now lives)
    for (const [date, info] of movedToByDate) {
      map.set(date, {
        status: 'moved_here',
        name: info.name,
        originalDate: info.originalDate,
        movedOverrideId: info.id,
        computedDate: null,
        movedToDate: date,
        closedLocations: null,
        scopeOverrideId: null,
        openOverrideId: null,
      });
    }

    return map;
  }, [federalHolidays, movedByName, openByDate, scopeByDate, movedToByDate]);

  // ──────────────────────────────────────────────────────────────────────────

  // Set of dateStr for Mon–Sun of the currently viewed board week (for row highlight)
  const currentWeekDates = useMemo(() => {
    if (!currentWeek) return new Set();
    const mon = mondayOfWeek(currentWeek);
    const dates = new Set();
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon);
      d.setUTCDate(mon.getUTCDate() + i);
      dates.add(toDateStr(d));
    }
    return dates;
  }, [currentWeek]);

  // Escape layering: closure modal → absence modal → range chooser → dayPanel → roster detail → calendar
  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'Escape') {
        if (closureModal)    { setClosureModal(null);     return; }
        if (modal)           { setModal(null);             return; }
        if (rangeChooser)    { setRangeChooser(null);     return; }
        if (techOverrideModal) { setTechOverrideModal(null); return; }
        if (dayPanel)        { setDayPanel(null);          return; }
        if (showOncallPanel) { setShowOncallPanel(false); return; }
        if (rosterPerson)    { setRosterPerson(null);     return; }
        if (view !== 'calendar') { setView('calendar');   return; }
        onClose();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [closureModal, modal, rangeChooser, techOverrideModal, dayPanel, showOncallPanel, rosterPerson, view, onClose]);

  // ─── Drag-range selection (manager only) ───────────────────────────────────
  const handleCellMouseDown = useCallback((ds) => {
    dragActiveRef.current = true;
    dragConfirmedRef.current = false;
    dragStartRef.current = ds;
    dragRangeRef.current = { start: ds, end: ds };
    setDragRange(null); // don't highlight single cell yet (wait for confirmed drag)
  }, []);

  const handleCellMouseEnter = useCallback((ds) => {
    if (!dragActiveRef.current || ds === dragStartRef.current) return;
    dragConfirmedRef.current = true;
    const start = dragStartRef.current;
    const [s, e] = ds < start ? [ds, start] : [start, ds];
    const range = { start: s, end: e };
    dragRangeRef.current = range;
    setDragRange(range);
  }, []);

  // Global mouseup: end drag; show chooser if range confirmed
  useEffect(() => {
    const handleMouseUp = (ev) => {
      if (!dragActiveRef.current) return;
      dragActiveRef.current = false;
      if (dragConfirmedRef.current && dragRangeRef.current) {
        suppressClickRef.current = true;
        setTimeout(() => { suppressClickRef.current = false; }, 100);
        const { start, end } = dragRangeRef.current;
        setRangeChooser({ start, end, x: ev.clientX, y: ev.clientY });
      }
      setDragRange(null);
      dragRangeRef.current = null;
      dragConfirmedRef.current = false;
    };
    document.addEventListener('mouseup', handleMouseUp);
    return () => document.removeEventListener('mouseup', handleMouseUp);
  }, []);

  const grid = buildGrid(viewYear, viewMonth);

  // ── 3-panel seamless scroll navigation ───────────────────────────────────
  // Prev / current / next month grids stacked vertically in a native overflow
  // scroll container. The browser handles all pixel-perfect scrolling; we only
  // advance the month pointer when the scroll position crosses a panel boundary.

  const prevYearNum  = viewMonth === 0  ? viewYear - 1 : viewYear;
  const prevMonthNum = viewMonth === 0  ? 11 : viewMonth - 1;
  const nextYearNum  = viewMonth === 11 ? viewYear + 1 : viewYear;
  const nextMonthNum = viewMonth === 11 ? 0  : viewMonth + 1;

  const prevGrid = useMemo(() => buildGrid(prevYearNum,  prevMonthNum),  [prevYearNum,  prevMonthNum]);
  const nextGrid = useMemo(() => buildGrid(nextYearNum,  nextMonthNum),  [nextYearNum,  nextMonthNum]);

  const prevMonth = useCallback(() => {
    setViewYear(prevYearNum);
    setViewMonth(prevMonthNum);
  }, [prevYearNum, prevMonthNum]);

  const nextMonth = useCallback(() => {
    setViewYear(nextYearNum);
    setViewMonth(nextMonthNum);
  }, [nextYearNum, nextMonthNum]);

  const goToday = () => {
    const now = new Date();
    setViewYear(now.getUTCFullYear());
    setViewMonth(now.getUTCMonth());
  };

  // After the month pointer changes, reset the scroller so the current panel
  // is visible at the top (prev panel is hidden above the scroll viewport).
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const prev     = prevPanelRef.current;
    if (!scroller || !prev) return;
    isSettlingRef.current = true;
    // Position scroll so the current panel's top edge is exactly at the viewport top
    scroller.scrollTop = prev.offsetHeight;
    // Re-enable onScroll after the browser has processed the position reset
    requestAnimationFrame(() => { isSettlingRef.current = false; });
  }, [viewYear, viewMonth]);

  // Boundary detection: advance month pointer only when the scroll position
  // crosses the edge of the prev or current panel.
  const handleScroll = useCallback(() => {
    if (isSettlingRef.current) return;
    const scroller = scrollerRef.current;
    const prev     = prevPanelRef.current;
    const curr     = currPanelRef.current;
    if (!scroller || !prev || !curr) return;

    const { scrollTop, clientHeight, scrollHeight } = scroller;

    if (scrollTop <= 0) {
      // Scrolled up past the top of the prev panel → go to previous month
      isSettlingRef.current = true; // block re-entry until useLayoutEffect re-positions
      prevMonth();
    } else if (scrollTop + clientHeight >= scrollHeight - 1) {
      // Scrolled down past the bottom of the next panel → go to next month
      isSettlingRef.current = true; // block re-entry until useLayoutEffect re-positions
      nextMonth();
    }
  }, [prevMonth, nextMonth]);

  // Single-click: open day panel anchored near the cell
  const handleDayClick = useCallback((ds, rect) => {
    setDayPanel({ dateStr: ds, rect });
  }, []);

  // Double-click: jump to the week containing that day and close calendar
  const handleDayDoubleClick = useCallback((ds) => {
    if (onJumpToWeek) onJumpToWeek(isoWeek(parseUTC(ds)));
    onClose();
  }, [onJumpToWeek, onClose]);

  const handleAbsenceClick = useCallback((absence) => {
    setDayPanel(null);
    setModal({ mode: 'edit', absence });
  }, []);

  const handleSave = useCallback(async (...args) => {
    // ── Post gate: block saving a personal absence when the person already has
    // assignments in the current week on the absence's dates. Covers clinic slots
    // and additional tasks. Linked-record pairs are matched by display name.
    const PERSONAL_AB_TYPES = new Set(['Approved Time Off', 'Sick', 'Last-Minute Callout']);
    const DAYS_LIST = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const payload = modal?.mode === 'edit' ? args[1] : args[0];
    if (payload && PERSONAL_AB_TYPES.has(payload.type)) {
      const monday = mondayOfWeek(currentWeek);
      const personIds = new Set(
        (data.people ?? [])
          .filter(p => p.name.trim().toLowerCase() === (payload.person_name ?? '').trim().toLowerCase())
          .map(p => p.id)
      );
      if (personIds.size > 0) {
        const conflicts = [];
        for (let i = 0; i < 5; i++) {
          const d = new Date(monday);
          d.setUTCDate(monday.getUTCDate() + i);
          const dateStr = d.toISOString().slice(0, 10);
          if (dateStr < payload.start_date || dateStr > payload.end_date) continue;
          const dayName = DAYS_LIST[i];
          const dateLabel = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
          for (const clinic of data.clinics ?? []) {
            if (clinic.day !== dayName) continue;
            for (const [slotKey, slotVal] of Object.entries(clinic.slots ?? {})) {
              const assignedId = typeof slotVal === 'string' ? slotVal
                : (slotVal && typeof slotVal === 'object' ? slotVal.personId : null);
              if (assignedId && personIds.has(assignedId)) {
                conflicts.push(`${slotKey} at ${clinic.location} (${clinic.provider}) on ${dateLabel}`);
              }
            }
          }
          for (const task of data.additionalTasks ?? []) {
            const taskDayIdx = DAYS_LIST.indexOf(task.day);
            if (taskDayIdx < 0) continue;
            const taskDate = new Date(monday);
            taskDate.setUTCDate(monday.getUTCDate() + taskDayIdx);
            if (taskDate.toISOString().slice(0, 10) !== dateStr) continue;
            if (task.assignedPersonId && personIds.has(task.assignedPersonId)) {
              conflicts.push(`${task.label} task on ${dateLabel}`);
            }
          }
        }
        if (conflicts.length > 0) {
          const name = payload.person_name;
          return { error: `Cannot save absence — ${name} has existing assignments:\n• ${conflicts.join('\n• ')}\nRemove those assignments first.` };
        }
      }
    }

    let result;
    if (modal?.mode === 'edit') {
      const old = modal?.absence;
      result = await editAbsence(...args);
      if (!result.error) {
        const newPayload = args[1];
        const name = newPayload?.person_name ?? old?.person_name ?? '?';
        const typeChanged = old?.type && newPayload?.type && old.type !== newPayload.type
          ? `${labelOf(old.type)} → ${labelOf(newPayload.type)}`
          : labelOf(newPayload?.type ?? old?.type);
        const datesChanged = (old?.start_date !== newPayload?.start_date || old?.end_date !== newPayload?.end_date)
          ? `${formatRange(old?.start_date, old?.end_date)} → ${formatRange(newPayload?.start_date, newPayload?.end_date)}`
          : formatRange(newPayload?.start_date, newPayload?.end_date);
        const rawNote = newPayload?.note ?? '';
        const noteStr = rawNote ? ` · "${formatAccommodationLabel(rawNote) ?? rawNote}"` : '';
        addLog({
          action: `Updated absence for ${name}: ${typeChanged}, ${datesChanged}${noteStr}`,
          personName: name, day: '', detail: '',
          category: 'calendar',
        });
      }
    } else {
      result = await addAbsence(...args);
      if (!result.error) {
        const payload = args[0];
        const name = payload?.person_name ?? '?';
        const rawNote = payload?.note ?? '';
        const noteStr = rawNote ? ` · "${formatAccommodationLabel(rawNote) ?? rawNote}"` : '';
        addLog({
          action: `Added ${labelOf(payload?.type)} for ${name}: ${formatRange(payload?.start_date, payload?.end_date)}${noteStr}`,
          personName: name, day: '', detail: '',
          category: 'calendar',
        });
        // Ensure the newly added type's category is visible so the bar immediately appears,
        // even if the user had previously toggled that legend category off.
        const catKey = canonicalType(payload?.type);
        if (catKey) setActiveCategories(prev => prev.has(catKey) ? prev : new Set([...prev, catKey]));
      }
    }
    if (!result.error) setModal(null);
  }, [modal, addAbsence, editAbsence, addLog, personByKey, data, currentWeek]);

  const handleDelete = useCallback(async (id) => {
    const absence = modal?.absence;
    const result  = await removeAbsence(id);
    if (!result.error) {
      const name = absence?.person_name ?? '?';
      const rawNote = absence?.note ?? '';
      const noteStr = rawNote ? ` · "${formatAccommodationLabel(rawNote) ?? rawNote}"` : '';
      addLog({
        action: `Removed ${labelOf(absence?.type)} for ${name}: ${formatRange(absence?.start_date, absence?.end_date)}${noteStr}`,
        personName: name, day: '', detail: '',
        category: 'calendar',
      });
      setModal(null);
    }
  }, [modal, removeAbsence, addLog, personByKey]);

  const handleToggleHolidayOpen = useCallback(async (action, id, payload) => {
    if (action === 'add') {
      const { error } = await addCalendarOverride(payload);
      if (!error) addLog({ action: 'Holiday marked open', personName: '', day: payload?.date ?? '', detail: 'Overridden as working day', category: 'calendar' });
    } else {
      const { error } = await removeCalendarOverride(id);
      if (!error) addLog({ action: 'Holiday open override removed', personName: '', day: '', detail: 'Holiday restored to closed', category: 'calendar' });
    }
  }, [addCalendarOverride, removeCalendarOverride, addLog]);

  // Move a holiday to a new date (replaces any existing holiday_moved override for that holiday)
  const handleMoveHoliday = useCallback(async (holidayName, newDate) => {
    const existing = (calendarOverrides ?? []).find(o => o.kind === 'holiday_moved' && o.holiday_name === holidayName);
    if (existing) {
      const { error } = await removeCalendarOverride(existing.id);
      if (error) return;
    }
    const { error } = await addCalendarOverride({ date: newDate, kind: 'holiday_moved', holiday_name: holidayName });
    if (!error) addLog({ action: `Holiday moved: ${holidayName} → ${newDate}`, personName: '', day: newDate, detail: '', category: 'calendar' });
  }, [calendarOverrides, removeCalendarOverride, addCalendarOverride, addLog]);

  // Reset a moved holiday back to its computed date
  const handleResetMove = useCallback(async (overrideId) => {
    const override = (calendarOverrides ?? []).find(o => o.id === overrideId);
    const { error } = await removeCalendarOverride(overrideId);
    if (!error) addLog({ action: `Holiday move reset: ${override?.holiday_name ?? ''}`, personName: '', day: '', detail: '', category: 'calendar' });
  }, [calendarOverrides, removeCalendarOverride, addLog]);

  // Set location scope for a holiday (null = all; array = specific closed locations)
  const handleSetHolidayScope = useCallback(async (dateStr, holidayName, locations) => {
    const existing = (calendarOverrides ?? []).find(o => o.kind === 'holiday_scope' && o.date === dateStr);
    if (existing) {
      const { error } = await removeCalendarOverride(existing.id);
      if (error) return;
    }
    if (locations !== null && locations.length > 0 && locations.length < CLOSURE_LOCATIONS.length) {
      const { error } = await addCalendarOverride({ date: dateStr, kind: 'holiday_scope', holiday_name: holidayName, locations });
      if (!error) addLog({ action: 'Holiday scope set', personName: '', day: dateStr, detail: `${holidayName}: ${locations.join(', ')}` });
    } else {
      addLog({ action: 'Holiday scope reset', personName: '', day: dateStr, detail: `${holidayName}: all locations` });
    }
  }, [calendarOverrides, removeCalendarOverride, addCalendarOverride, addLog]);

  const handleAddClosure = useCallback(async (payloads) => {
    const arr = Array.isArray(payloads) ? payloads : [payloads];
    for (const p of arr) {
      const { error } = await addCalendarOverride(p);
      if (error) return;
      addLog({ action: 'Office closure added', personName: '', day: p.date ?? '', detail: p.label ? `${p.label}${p.locations ? ` (${p.locations})` : ''}` : p.date ?? '' });
    }
    setClosureModal(null);
  }, [addCalendarOverride, addLog]);

  const handleDeleteClosure = useCallback(async (id) => {
    const override = (calendarOverrides ?? []).find(o => o.id === id);
    const { error } = await removeCalendarOverride(id);
    if (!error) addLog({ action: 'Office closure removed', personName: '', day: override?.date ?? '', detail: override?.label ?? '' });
  }, [calendarOverrides, removeCalendarOverride, addLog]);

  const handleAddNote = useCallback((ds) => {
    setDayPanel(null);
    setNoteModal({ dateStr: ds });
  }, []);

  const handleSaveNote = useCallback(async (payload) => {
    const { error } = await addCalendarOverride(payload);
    if (!error) {
      addLog({ action: 'Note added', personName: '', day: payload.date ?? '', detail: payload.label ?? '' });
      setNoteModal(null);
      setActiveCategories(prev => prev.has('Note') ? prev : new Set([...prev, 'Note']));
    }
  }, [addCalendarOverride, addLog]);

  const handleDeleteNote = useCallback(async (id) => {
    const override = (calendarOverrides ?? []).find(o => o.id === id);
    const { error } = await removeCalendarOverride(id);
    if (!error) addLog({ action: 'Note removed', personName: '', day: override?.date ?? '', detail: override?.label ?? '' });
  }, [calendarOverrides, removeCalendarOverride, addLog]);

  const handleAddDoctorOff = useCallback((ds) => {
    setDayPanel(null);
    setModal({ mode: 'add', initStart: ds, initEnd: ds, initType: 'DoctorOff', hideTypePicker: true });
  }, []);

  const handleAddDoctorOnCall = useCallback((ds) => {
    setDayPanel(null);
    setModal({ mode: 'add', initStart: ds, initEnd: ds, initType: 'DoctorOnCall', hideTypePicker: true });
  }, []);

  const handleAddTechOnCall = useCallback((ds) => {
    setDayPanel(null);
    setModal({ mode: 'add', initStart: ds, initEnd: ds, initType: 'TechOnCall', hideTypePicker: true });
  }, []);

  const handleAddRequest = useCallback((ds) => {
    setDayPanel(null);
    setModal({ mode: 'add', initStart: ds, initEnd: ds, initType: 'Request', hideTypePicker: true });
  }, []);

  const handleAddResearch = useCallback((dateStr) => {
    setDayPanel(null);
    setResearchModal({ mode: 'add', initDate: dateStr });
  }, []);

  const handleResearchClick = useCallback((ra) => {
    if (!isAdmin) return;
    setResearchModal({ mode: 'edit', assignment: ra });
  }, [isAdmin]);

  const handleResearchSave = useCallback(async (idOrPayload, payloadOrUndefined) => {
    if (payloadOrUndefined !== undefined) {
      // edit: (id, payload)
      const result = await editResearchAssignment(idOrPayload, payloadOrUndefined);
      if (!result?.error) {
        const p = payloadOrUndefined;
        const noteStr = p.note ? ` — "${p.note}"` : '';
        addLog({ action: `Research updated: ${p.person_name ?? '?'} on ${formatDateDisplay(p.date)}${noteStr}`, personName: p.person_name ?? '', day: p.date ?? '', detail: p.note ?? '' });
      }
      return result;
    } else {
      // add: (payload)
      const result = await addResearchAssignment(idOrPayload);
      if (!result?.error) {
        const p = idOrPayload;
        const noteStr = p.note ? ` — "${p.note}"` : '';
        addLog({ action: `Research assigned: ${p.person_name ?? '?'} on ${formatDateDisplay(p.date)}${noteStr}`, personName: p.person_name ?? '', day: p.date ?? '', detail: p.note ?? '' });
      }
      return result;
    }
  }, [addResearchAssignment, editResearchAssignment, addLog]);

  const handleResearchDelete = useCallback(async (id) => {
    const ra = (researchAssignments ?? []).find(r => r.id === id);
    const result = await removeResearchAssignment(id);
    if (!result?.error) {
      const noteStr = ra?.note ? ` — "${ra.note}"` : '';
      addLog({ action: `Research removed: ${ra?.person_name ?? '?'} on ${formatDateDisplay(ra?.date)}${noteStr}`, personName: ra?.person_name ?? '', day: ra?.date ?? '', detail: ra?.note ?? '' });
    }
    return result;
  }, [researchAssignments, removeResearchAssignment, addLog]);

  // ─── Tech on-call override modal handler (manager only) ──────
  const handleTechBarClick = useCallback((weekMonStr) => {
    setDayPanel(null);
    setTechOverrideModal({ weekMonStr });
  }, []);

  return (
    <div
      className="absence-overlay"
      onClick={showOncallPanel ? () => setShowOncallPanel(false) : undefined}
    >
      <div className="absence-panel" onClick={showOncallPanel ? e => e.stopPropagation() : undefined}>

        {/* ── Header ── */}
        <div className="absence-header">
          {view === 'calendar' ? (
            <>
              <button className="btn btn-icon" onClick={prevMonth} title="Previous month"><ChevronLeft size={16} /></button>
              <span className="absence-month-label">{MONTHS[viewMonth]} {viewYear}</span>
              <button className="btn btn-icon" onClick={nextMonth} title="Next month"><ChevronRight size={16} /></button>
              <button className="btn btn-pill" style={{ fontSize: 11, minHeight: 26, padding: '2px 10px' }} onClick={goToday}>
                This Month
              </button>
            </>
          ) : view === 'roster' && rosterPerson ? (
            // Person detail sub-header: back arrow + name
            <>
              <button className="btn btn-icon" onClick={() => setRosterPerson(null)} title="Back to Roster">
                <ChevronLeft size={16} />
              </button>
              <span className="absence-month-label" style={{ paddingLeft: 0, minWidth: 0 }}>
                {rosterPerson.name}
              </span>
            </>
          ) : (
            <span className="absence-month-label" style={{ paddingLeft: 4 }}>
              {view === 'roster' ? 'Roster' : 'Absence Records'}
            </span>
          )}
          <div style={{ flex: 1 }} />
          {/* On call panel button — manager only */}
          {isAdmin && (
            <button
              className={`btn btn-pill topbar-mobile-hidden${showOncallPanel ? ' active' : ''}`}
              style={{ fontSize: 11, minHeight: 26, padding: '2px 10px', gap: 4 }}
              onClick={() => setShowOncallPanel(s => !s)}
              title={showOncallPanel ? 'Close Tech On-Call Panel' : 'Manage Tech On-Call Rotation'}
            >
              <PhoneCall size={13} />
              Tech On Call
            </button>
          )}
          {/* Roster button — manager only */}
          {isAdmin && (
            <button
              className={`btn btn-pill topbar-mobile-hidden${view === 'roster' ? ' active' : ''}`}
              style={{ fontSize: 11, minHeight: 26, padding: '2px 10px', gap: 4 }}
              onClick={() => { setView(v => v === 'roster' ? 'calendar' : 'roster'); setRosterPerson(null); }}
              title={view === 'roster' ? 'Back To Calendar' : 'Absence Roster'}
            >
              <Users size={13} />
              Roster
            </button>
          )}
          {/* Absence records toggle */}
          <button
            className={`btn btn-pill topbar-mobile-hidden${view === 'history' ? ' active' : ''}`}
            style={{ fontSize: 11, minHeight: 26, padding: '2px 10px', gap: 4 }}
            onClick={() => { setView(v => v === 'history' ? 'calendar' : 'history'); setRosterPerson(null); }}
            title={view === 'history' ? 'Back To Calendar' : 'View all absence records'}
          >
            <ClipboardList size={13} />
            {view === 'history' ? 'Calendar' : 'Records'}
          </button>
          {/* Calendar change log — manager only */}
          {isAdmin && (
            <button
              className={`btn btn-pill topbar-mobile-hidden${showCalendarLog ? ' active' : ''}`}
              style={{ fontSize: 11, minHeight: 26, padding: '2px 10px', gap: 4 }}
              onClick={() => setShowCalendarLog(v => !v)}
              title="Calendar change log"
            >
              <History size={13} strokeWidth={1.5} />
              Change Log
            </button>
          )}
          {isAdmin && view === 'calendar' && (
            <button
              className="btn btn-pill"
              style={{ fontSize: 11, minHeight: 26, padding: '2px 10px', gap: 4 }}
              onClick={() => setModal({ mode: 'add', initStart: todayStr, initEnd: todayStr })}
            >
              <Plus size={12} /> Add
            </button>
          )}
          <button className="btn btn-icon" onClick={onClose} title="Close"><X size={16} /></button>
        </div>

        {/* ── Body ── */}
        {view === 'calendar' ? (
          <div className="absence-body">
            <div className="absence-cal-section">
              <div className="absence-dow-row">
                {DOW.map(d => <div key={d} className="absence-dow-cell">{d}</div>)}
              </div>
              <Legend activeCategories={activeCategories} onToggle={toggleCategory} researchTableReady={researchTableReady} oncallConfigured={!!(effectiveOncallSettings?.rotation?.length && effectiveOncallSettings?.anchorWeek)} doctorOncallConfigured={doctorOncall.length > 0} isAdmin={isAdmin} onAddDoctorOncall={() => setDocOncallModal({ entry: null })} />
              {/* 3-panel native scroll container — prev / current / next month */}
              <div ref={scrollerRef} className="absence-grid-scroller" onScroll={handleScroll}>
                {/* Prev month panel */}
                <div ref={prevPanelRef} className="absence-grid">
                  {prevGrid.map((week, wi) => (
                    <WeekRow
                      key={wi}
                      week={week}
                      viewMonth={prevMonthNum}
                      absences={absences}
                      closures={allClosures}
                      personByKey={personByKey}
                      todayStr={todayStr}
                      onDayClick={handleDayClick}
                      onDayDoubleClick={handleDayDoubleClick}
                      onAbsenceClick={isAdmin ? handleAbsenceClick : undefined}
                      activeCategories={activeCategories}
                      currentWeekDates={currentWeekDates}
                      dayPanelDate={null}
                      oncallSettings={effectiveOncallSettings}
                      oncallOverrides={oncallOverrides}
                      techDateOverrides={oncall?.techDateOverrides ?? []}
                      people={people}
                      isAdmin={isAdmin}
                      onTechBarClick={isAdmin ? handleTechBarClick : undefined}
                      eligiblePool={eligiblePool}
                      dragRange={null}
                      onCellMouseDown={undefined}
                      onCellMouseEnter={undefined}
                      suppressClickRef={suppressClickRef}
                      researchAssignments={researchAssignments}
                      onResearchClick={undefined}
                      showOncallPanel={showOncallPanel}
                      doctorOncall={doctorOncall}
                      onDoctorOncallBarClick={undefined}
                      notesByDate={notesByDate}
                    />
                  ))}
                </div>
                {/* Current month panel */}
                <div ref={currPanelRef} className="absence-grid">
                  {grid.map((week, wi) => (
                    <WeekRow
                      key={wi}
                      week={week}
                      viewMonth={viewMonth}
                      absences={absences}
                      closures={allClosures}
                      personByKey={personByKey}
                      todayStr={todayStr}
                      onDayClick={handleDayClick}
                      onDayDoubleClick={handleDayDoubleClick}
                      onAbsenceClick={isAdmin ? handleAbsenceClick : undefined}
                      activeCategories={activeCategories}
                      currentWeekDates={currentWeekDates}
                      dayPanelDate={dayPanel?.dateStr ?? null}
                      oncallSettings={effectiveOncallSettings}
                      oncallOverrides={oncallOverrides}
                      techDateOverrides={oncall?.techDateOverrides ?? []}
                      people={people}
                      isAdmin={isAdmin}
                      onTechBarClick={isAdmin ? handleTechBarClick : undefined}
                      eligiblePool={eligiblePool}
                      dragRange={dragRange}
                      onCellMouseDown={isAdmin ? handleCellMouseDown : undefined}
                      onCellMouseEnter={isAdmin ? handleCellMouseEnter : undefined}
                      suppressClickRef={suppressClickRef}
                      researchAssignments={researchAssignments}
                      onResearchClick={isAdmin ? handleResearchClick : undefined}
                      showOncallPanel={showOncallPanel}
                      doctorOncall={doctorOncall}
                      onDoctorOncallBarClick={isAdmin ? (entry, wkMon) => setDocOncallModal({ override: true, initStart: wkMon, initEnd: addOffsetDays(wkMon, 6) }) : undefined}
                      notesByDate={notesByDate}
                    />
                  ))}
                </div>
                {/* Next month panel */}
                <div className="absence-grid">
                  {nextGrid.map((week, wi) => (
                    <WeekRow
                      key={wi}
                      week={week}
                      viewMonth={nextMonthNum}
                      absences={absences}
                      closures={allClosures}
                      personByKey={personByKey}
                      todayStr={todayStr}
                      onDayClick={handleDayClick}
                      onDayDoubleClick={handleDayDoubleClick}
                      onAbsenceClick={isAdmin ? handleAbsenceClick : undefined}
                      activeCategories={activeCategories}
                      currentWeekDates={currentWeekDates}
                      dayPanelDate={null}
                      oncallSettings={effectiveOncallSettings}
                      oncallOverrides={oncallOverrides}
                      techDateOverrides={oncall?.techDateOverrides ?? []}
                      people={people}
                      isAdmin={isAdmin}
                      onTechBarClick={isAdmin ? handleTechBarClick : undefined}
                      eligiblePool={eligiblePool}
                      dragRange={null}
                      onCellMouseDown={undefined}
                      onCellMouseEnter={undefined}
                      suppressClickRef={suppressClickRef}
                      researchAssignments={researchAssignments}
                      onResearchClick={undefined}
                      showOncallPanel={showOncallPanel}
                      doctorOncall={doctorOncall}
                      onDoctorOncallBarClick={undefined}
                      notesByDate={notesByDate}
                    />
                  ))}
                </div>
              </div>
            </div>
            <UpcomingPanel
              absences={absences}
              closures={allClosures}
              personByKey={personByKey}
              todayStr={todayStr}
              onAbsenceClick={isAdmin ? handleAbsenceClick : null}
              activeCategories={activeCategories}
              oncallSettings={effectiveOncallSettings}
              oncallOverrides={oncallOverrides}
              people={people}
              researchAssignments={researchAssignments}
              onResearchClick={isAdmin ? handleResearchClick : undefined}
              showOncallPanel={showOncallPanel}
            />
          </div>
        ) : view === 'roster' ? (
          rosterPerson ? (
            <PersonAbsenceDetail
              personKey={rosterPerson.key}
              personName={rosterPerson.name}
              personColor={rosterPerson.color}
              absences={absences}
              onBack={() => setRosterPerson(null)}
            />
          ) : (
            <RosterPanel
              people={people}
              absences={absences}
              onPersonClick={(key, p) => setRosterPerson({ key, name: p.name, color: p.color })}
            />
          )
        ) : (
          <AbsenceHistory
            absences={isAdmin ? absences : absences.filter(a => STAFF_HISTORY_TYPES.has(a.type))}
            people={people}
            personByKey={personByKey}
            onAbsenceClick={isAdmin ? handleAbsenceClick : undefined}
            isAdmin={isAdmin}
          />
        )}
      </div>

      {/* On-call side panel — slides in from the right, manager only */}
      {isAdmin && showOncallPanel && (
        <div className="oncall-side-panel" onClick={e => e.stopPropagation()}>
          <div className="oncall-side-panel-header">
            <span className="oncall-side-panel-title">On Call</span>
            <button className="btn btn-icon" style={{ minHeight: 28 }} onClick={() => setShowOncallPanel(false)} title="Close">
              <X size={16} />
            </button>
          </div>
          <div className="oncall-side-panel-body">
            <OnCallManager />
          </div>
        </div>
      )}

      {/* Tech on-call override modal — manager only */}
      {isAdmin && techOverrideModal && !modal && !closureModal && (
        <TechOncallOverrideModal
          weekMonStr={techOverrideModal.weekMonStr}
          settings={effectiveOncallSettings}
          techDateOverrides={oncall?.techDateOverrides ?? []}
          eligiblePool={eligiblePool}
          people={people}
          onClose={() => setTechOverrideModal(null)}
          onSave={handleSaveTechDateOverride}
          onDelete={handleDeleteTechDateOverride}
        />
      )}

      {/* Day panel — anchored near clicked cell, above modal layer */}
      {dayPanel && !modal && !closureModal && !researchModal && (
        <DayPanel
          dateStr={dayPanel.dateStr}
          rect={dayPanel.rect}
          absences={absences}
          personByKey={personByKey}
          holidayDetail={holidayDetailByDate.get(dayPanel.dateStr) ?? null}
          dayClosures={officeClosedByDate.get(dayPanel.dateStr) ?? []}
          dayNotes={notesByDate.get(dayPanel.dateStr) ?? []}
          isAdmin={isAdmin}
          managerInitials={managerInitials}
          onClose={() => setDayPanel(null)}
          onJumpAndClose={() => {
            if (onJumpToWeek) onJumpToWeek(isoWeek(parseUTC(dayPanel.dateStr)));
            onClose();
          }}
          onAddAbsence={(ds) => {
            setDayPanel(null);
            setModal({ mode: 'add', initStart: ds, initEnd: ds, restrictedTypes: ['Callout', 'Tardy', 'Approved', 'Sick', 'Request', 'DoctorOff'], initType: 'Callout' });
          }}
          onAddRequest={isAdmin ? handleAddRequest : undefined}
          onAddDoctorOff={isAdmin ? handleAddDoctorOff : undefined}
          onAddDoctorOnCall={isAdmin ? handleAddDoctorOnCall : undefined}
          onAddTechOnCall={isAdmin ? handleAddTechOnCall : undefined}
          onAbsenceClick={isAdmin ? handleAbsenceClick : undefined}
          onToggleHolidayOpen={handleToggleHolidayOpen}
          onMoveHoliday={handleMoveHoliday}
          onResetMove={handleResetMove}
          onSetHolidayScope={handleSetHolidayScope}
          onAddClosure={(ds) => {
            setDayPanel(null);
            setClosureModal({ initStart: ds, initEnd: ds });
          }}
          onDeleteClosure={handleDeleteClosure}
          onAddResearch={handleAddResearch}
          researchTableReady={researchTableReady}
          onAddNote={isAdmin ? handleAddNote : undefined}
          onDeleteNote={isAdmin ? handleDeleteNote : undefined}
        />
      )}

      {modal && (
        <AbsenceModal
          mode={modal.mode}
          initStart={modal.initStart}
          initEnd={modal.initEnd}
          initType={modal.initType ?? undefined}
          hideTypePicker={modal.hideTypePicker ?? false}
          restrictedTypes={modal.restrictedTypes ?? undefined}
          absence={modal.absence}
          people={people}
          absences={absences}
          doctors={doctors}
          managerInitials={managerInitials}
          onSave={handleSave}
          onDelete={handleDelete}
          onClose={() => setModal(null)}
        />
      )}

      {closureModal && (
        <ClinicClosedModal
          initStart={closureModal.initStart}
          initEnd={closureModal.initEnd}
          managerInitials={managerInitials}
          onSave={handleAddClosure}
          onClose={() => setClosureModal(null)}
        />
      )}

      {noteModal && isAdmin && (
        <NoteModal
          dateStr={noteModal.dateStr}
          managerInitials={managerInitials}
          onSave={handleSaveNote}
          onClose={() => setNoteModal(null)}
        />
      )}

      {researchModal && (
        <ResearchModal
          mode={researchModal.mode}
          initDate={researchModal.initDate ?? null}
          assignment={researchModal.assignment ?? null}
          people={people}
          managerInitials={managerInitials}
          onSave={handleResearchSave}
          onDelete={handleResearchDelete}
          onClose={() => setResearchModal(null)}
        />
      )}

      {docOncallModal && isAdmin && docOncallModal.override && (
        <DocOncallOverrideModal
          initStart={docOncallModal.initStart}
          initEnd={docOncallModal.initEnd}
          existingEntries={doctorOncall}
          onSave={handleSaveDoctorOncallEntry}
          onDelete={handleDeleteDoctorOncallEntry}
          onClose={() => setDocOncallModal(null)}
        />
      )}
      {docOncallModal && isAdmin && !docOncallModal.override && (
        <DoctorOnCallEntryModal
          entry={docOncallModal.entry}
          existingEntries={doctorOncall}
          onSave={handleSaveDoctorOncallEntry}
          onDelete={handleDeleteDoctorOncallEntry}
          onClose={() => setDocOncallModal(null)}
        />
      )}

      {rangeChooser && (
        <RangeChooser
          start={rangeChooser.start}
          end={rangeChooser.end}
          x={rangeChooser.x}
          y={rangeChooser.y}
          onAddAbsence={() => {
            setModal({ mode: 'add', initStart: rangeChooser.start, initEnd: rangeChooser.end });
            setRangeChooser(null);
          }}
          onClose={() => setRangeChooser(null)}
        />
      )}

      {/* Calendar change log drawer — manager only */}
      {isAdmin && showCalendarLog && (
        <ChangeLogDrawer
          filterCategory="calendar"
          onClose={() => setShowCalendarLog(false)}
        />
      )}
    </div>
  );
}
