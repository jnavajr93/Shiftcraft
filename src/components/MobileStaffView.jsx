import { useState, useEffect, useRef } from 'react';
import { Search, User, X, AlertTriangle, PhoneCall } from 'lucide-react';
import { useApp, isoWeek, mondayOfWeek } from '../context/AppContext.jsx';
import TriageBoard from './TriageBoard.jsx';
import {
  DAYS,
  getRenderedSlotEntries,
  getSlotPersonId,
  getSlotLabel,
  formatVariableSlotTime,
  formatOpenerTimeDisplay,
  formatOpeningFDTimeDisplay,
  formatClosingOverlayDisplay,
  formatClosingFDOverlayDisplay,
  formatScribeTimeDisplay,
  OBS_SLOT_TYPES,
} from '../data/seed.js';
import { getOnCallForDate } from '../utils/oncall.js';

const ONCALL_COLOR = '#f59e0b';

const STORAGE_KEY = 'shiftcraft_my_name';

function todayDayIdx(currentWeek) {
  const dow = new Date().getDay(); // 0=Sun..6=Sat
  if (currentWeek !== isoWeek(new Date()) || dow < 1 || dow > 5) return null;
  return dow - 1;
}

export default function MobileStaffView({ onPersonClick, onOpenOnCallRotation, boardTab, setBoardTab }) {
  const { data, boardClinics, isAdmin, currentWeek, effectiveAdditionalTasks, oncall, oncallOverrides } = useApp();
  const showNotPosted = !isAdmin && boardClinics === null;

  const [dayIdx, setDayIdx] = useState(() => todayDayIdx(currentWeek) ?? 0);
  useEffect(() => { setDayIdx(todayDayIdx(currentWeek) ?? 0); }, [currentWeek]);
  const todayIdx = todayDayIdx(currentWeek);

  // My schedule — single nameSearch state; no separate showSearch phase
  const [myName, setMyName] = useState(() => localStorage.getItem(STORAGE_KEY) ?? '');
  const [nameSearch, setNameSearch] = useState('');

  // Item 1: Dedupe by name — one suggestion per unique person; prefer tech record for color.
  // Clinic tab: exclude triage staff. Triage tab: triage-only (handled separately below).
  const nameSuggestions = nameSearch.trim()
    ? Object.values(
        (data.people ?? [])
          .filter(p => p.staffType !== 'triage' && p.name.toLowerCase().includes(nameSearch.toLowerCase()))
          .reduce((acc, p) => {
            const key = p.name.toLowerCase();
            // Keep tech (non-admin) record so color is correct; overwrite admin if tech seen later
            if (!acc[key] || (p.staffType ?? 'tech') !== 'admin') acc[key] = p;
            return acc;
          }, {})
      )
    : [];

  // Triage tab suggestions — triage staff only, deduped by name
  const triageSuggestions = nameSearch.trim()
    ? Object.values(
        (data.people ?? [])
          .filter(p => p.staffType === 'triage' && p.name.toLowerCase().includes(nameSearch.toLowerCase()))
          .reduce((acc, p) => { acc[p.name.toLowerCase()] = p; return acc; }, {})
      )
    : [];

  // Selecting a name from suggestions: save it for the "My Schedule" button,
  // then open PersonOverlay directly (combined view, correct for dual-role staff).
  const selectName = (person) => {
    setMyName(person.name);
    localStorage.setItem(STORAGE_KEY, person.name);
    setNameSearch('');
    onPersonClick(person.id);
  };

  // "My Schedule" button: look up the saved name and open PersonOverlay.
  const openMySchedule = () => {
    const person = (data.people ?? []).find(
      p => p.staffType !== 'triage' && p.name.toLowerCase() === myName.toLowerCase()
    ) ?? (data.people ?? []).find(p => p.name.toLowerCase() === myName.toLowerCase());
    if (person) onPersonClick(person.id);
  };

  const clearMyName = () => {
    setMyName('');
    localStorage.removeItem(STORAGE_KEY);
  };

  // Effective date for on-call pills:
  // Always use today so the pill always reflects who is actually on call right now,
  // regardless of which week is being viewed.
  const oncallEffectiveDate = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();

  // On-call pills — uses today for current week so mid-week switches are reflected
  const onCallForWeek = (oncall?.rotation?.length && oncall?.anchorWeek)
    ? getOnCallForDate(oncallEffectiveDate, oncall, oncallOverrides ?? [], oncall?.techDateOverrides ?? [])
    : null;
  const onCallPersonColor = onCallForWeek
    ? ((data.people ?? []).find(p => p.name.trim().toLowerCase() === onCallForWeek.person.trim().toLowerCase())?.color ?? ONCALL_COLOR)
    : null;

  // Doctor on-call pill — use today for current week, Monday for others
  const doctorOnCallForWeek = (() => {
    const entries = oncall?.doctorOncall;
    if (!entries?.length) return null;
    return entries.find(e => e.start <= oncallEffectiveDate && e.end >= oncallEffectiveDate) ?? null;
  })();

  // Touch swipe to change day
  const touchStartX = useRef(null);
  const handleTouchStart = (e) => { touchStartX.current = e.touches[0].clientX; };
  const handleTouchEnd = (e) => {
    if (touchStartX.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(dx) < 44) return;
    if (dx < 0) setDayIdx(d => Math.min(d + 1, 4));
    if (dx > 0) setDayIdx(d => Math.max(d - 1, 0));
  };

  const day = boardClinics ? DAYS[dayIdx] : null;
  const dayClinics = boardClinics ? boardClinics.filter(c =>
    c.day === day && c.open &&
    getRenderedSlotEntries(c).some(([, slotVal]) => !!getSlotPersonId(slotVal))
  ) : [];

  return (
    <div className="mobile-staff-view">
      {/* Board tab switcher */}
      {boardTab !== undefined && setBoardTab && (
        <div className="board-tab-bar">
          <button
            className={`board-tab-btn${boardTab === 'clinics' ? ' active' : ''}`}
            onClick={() => setBoardTab('clinics')}
          >
            Clinics
          </button>
          <button
            className={`board-tab-btn${boardTab === 'triage' ? ' active' : ''}`}
            onClick={() => setBoardTab('triage')}
          >
            Non Clinical
          </button>
        </div>
      )}

      {boardTab === 'triage' ? (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', minHeight: 0 }}>
          <div className="mobile-name-bar">
            <div className="mobile-name-search-wrap">
              <Search size={15} className="mobile-search-icon" />
              <input
                className="mobile-name-input"
                type="text"
                placeholder="Search Staff…"
                value={nameSearch}
                onChange={e => setNameSearch(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              {triageSuggestions.length > 0 && (
                <div className="mobile-name-suggestions">
                  {triageSuggestions.map(p => (
                    <button
                      key={p.id}
                      className="mobile-name-suggestion"
                      onClick={() => { onPersonClick(p.id); setNameSearch(''); }}
                    >
                      <div className="dot" style={{ background: p.color }} />
                      {p.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="staff-notice-bar staff-notice-bar--mobile">
            <div className="staff-notice-text">
              <AlertTriangle size={12} />
              <span>The schedule is subject to change with short notice. It is your responsibility to review your schedule daily.</span>
            </div>
          </div>
          {showNotPosted ? (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              height: 260, color: 'var(--text-muted)', fontSize: 14, flexDirection: 'column', gap: 8,
            }}>
              <span style={{ fontSize: 18, opacity: 0.4 }}>📋</span>
              Schedule not yet posted for this week.
            </div>
          ) : (
            <>
              <div className="mobile-day-tabs">
                {DAYS.map((d, i) => (
                  <button
                    key={d}
                    className={[
                      'mobile-day-tab',
                      i === dayIdx ? 'active' : '',
                      i === todayIdx ? 'today' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => setDayIdx(i)}
                  >
                    {d}
                  </button>
                ))}
              </div>
              <div
                className="mobile-day-content"
                onTouchStart={handleTouchStart}
                onTouchEnd={handleTouchEnd}
              >
                <TriageBoard myName={myName} searchQuery={nameSearch} onPersonClick={onPersonClick} mobileDayIdx={dayIdx} />
              </div>
            </>
          )}
        </div>
      ) : (
      <>
      {/* Item 5: single-field search bar — no two-step tap-then-type */}
      <MobileNameBar
        myName={myName}
        nameSearch={nameSearch}
        nameSuggestions={nameSuggestions}
        onNameChange={setNameSearch}
        onSelectName={selectName}
        onShowMySchedule={openMySchedule}
        onClearMyName={clearMyName}
      />

      {/* Standing staff notice + on-call pills — always visible */}
      <div className="staff-notice-bar staff-notice-bar--mobile">
        <div className="staff-notice-text">
          <AlertTriangle size={12} />
          <span>The schedule is subject to change with short notice. It is your responsibility to review your schedule daily.</span>
        </div>
        <div className="staff-oncall-pills">
          {doctorOnCallForWeek && (
            <span
              className="staff-oncall-pill staff-doctor-oncall-pill"
              title={`Dr. On Call: ${doctorOnCallForWeek.person}${doctorOnCallForWeek.note ? ` · ${doctorOnCallForWeek.note}` : ''}`}
            >
              <PhoneCall size={11} />
              <span className="staff-oncall-pill-dot" style={{ background: '#0891b2' }} />
              <span>Dr. On Call: {doctorOnCallForWeek.person}</span>
            </span>
          )}
          {onCallForWeek && (
            <button className="staff-oncall-pill" onClick={onOpenOnCallRotation} title="View on-call rotation">
              <PhoneCall size={11} />
              <span className="staff-oncall-pill-dot" style={{ background: onCallPersonColor }} />
              <span>On Call: {onCallForWeek.person}</span>
            </button>
          )}
        </div>
      </div>

      {boardClinics === null ? (
        <div className="mobile-not-posted">
          <span style={{ fontSize: 20, opacity: 0.4 }}>📋</span>
          Schedule Not Yet Posted For This Week.
        </div>
      ) : (
        <>
          {/* Day tabs */}
          <div className="mobile-day-tabs">
            {DAYS.map((d, i) => (
              <button
                key={d}
                className={[
                  'mobile-day-tab',
                  i === dayIdx ? 'active' : '',
                  i === todayIdx ? 'today' : '',
                ].filter(Boolean).join(' ')}
                onClick={() => setDayIdx(i)}
              >
                {d}
              </button>
            ))}
          </div>

          {/* Day content */}
          <div
            className="mobile-day-content"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {dayClinics.length === 0 ? (
              <div className="mobile-empty-day">No Open Clinics On {day}</div>
            ) : (
              dayClinics.map(clinic => (
                <MobileClinicCard
                  key={clinic.id}
                  clinic={clinic}
                  people={data.people}
                  onPersonClick={onPersonClick}
                />
              ))
            )}
          </div>
        </>
      )}

      </>
      )}
    </div>
  );
}

// Item 5: unified name bar — the bar IS the input when no name is set; no secondary box appears
function MobileNameBar({ myName, nameSearch, nameSuggestions, onNameChange, onSelectName, onShowMySchedule, onClearMyName }) {
  return (
    <div className="mobile-name-bar">
      {myName ? (
        <>
          <button className="mobile-my-btn" onClick={onShowMySchedule}>
            <User size={13} />
            {myName}'s Schedule
          </button>
          <button
            className="btn-icon"
            style={{ marginLeft: 6, flexShrink: 0 }}
            onClick={onClearMyName}
            aria-label="Clear my name"
          >
            <X size={16} />
          </button>
        </>
      ) : (
        <div className="mobile-name-search-wrap">
          <Search size={15} className="mobile-search-icon" />
          {/* Item 2: suppress iOS Contact AutoFill */}
          <input
            className="mobile-name-input"
            type="text"
            placeholder="Search Staff…"
            value={nameSearch}
            onChange={e => onNameChange(e.target.value)}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          {nameSuggestions.length > 0 && (
            <div className="mobile-name-suggestions">
              {nameSuggestions.map(p => (
                <button key={p.id} className="mobile-name-suggestion" onClick={() => onSelectName(p)}>
                  <div className="dot" style={{ background: p.color }} />
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MobileClinicCard({ clinic, people, onPersonClick }) {
  // Hide slots with no person assigned — same rule as desktop staff view
  const slots = getRenderedSlotEntries(clinic).filter(([, slotVal]) => !!getSlotPersonId(slotVal));

  return (
    <div className="mobile-clinic-card">
      <div className="mobile-clinic-location">{clinic.location}</div>
      {slots.length === 0 ? (
        <div className="mobile-clinic-empty">No Staff Assigned</div>
      ) : (
        <div className="mobile-clinic-slots">
          {slots.map(([slotType, slotVal]) => {
            const pid = getSlotPersonId(slotVal);
            const person = pid ? people.find(p => p.id === pid) : null;
            const label = getSlotLabel(slotType, clinic.location);

            let time = '';
            if (slotType === 'scribe') {
              time = formatScribeTimeDisplay(slotVal) ?? '1st Patient – Close';
            } else if (slotType === 'opener' || slotType === 'opener2') {
              time = formatOpenerTimeDisplay(clinic, slotVal);
            } else if (slotType === 'openingFrontDesk') {
              time = formatOpeningFDTimeDisplay(slotVal, clinic);
            } else if (slotType === 'closing' || slotType === 'closing2') {
              time = formatClosingOverlayDisplay(slotVal, clinic);
            } else if (slotType === 'closingFrontDesk') {
              time = formatClosingFDOverlayDisplay(slotVal);
            } else if (slotType === 'frontDesk') {
              time = formatVariableSlotTime(slotVal) ?? 'Open – Close';
            } else if (slotType === 'middle' || slotType === 'training' || slotType === 'training2') {
              time = formatVariableSlotTime(slotVal) ?? '';
            } else if (OBS_SLOT_TYPES.includes(slotType)) {
              time = 'Open – Close';
            }

            return (
              <div key={slotType} className="mobile-slot-row">
                <div className="mobile-slot-label">{label}</div>
                <div className="mobile-slot-person">
                  {person ? (
                    <button
                      className="mobile-person-btn"
                      onClick={() => onPersonClick(person.id)}
                    >
                      <div className="dot" style={{ background: person.color }} />
                      {person.name}
                    </button>
                  ) : (
                    <span className="mobile-slot-empty">—</span>
                  )}
                </div>
                {time && <div className="mobile-slot-time">{time}</div>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
