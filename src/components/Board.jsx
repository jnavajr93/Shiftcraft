import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, AlertTriangle, PhoneCall } from 'lucide-react';
import { useApp, mondayOfWeek, isoWeek } from '../context/AppContext.jsx';
import { DAYS } from '../data/seed.js';
import ClinicCard from './ClinicCard.jsx';
import { getOnCallForWeek, getOnCallForDate, getPersonNextBlock, formatBlockRange } from '../utils/oncall.js';

const LOCATION_ORDER = ['Phoenix', 'Chandler', 'Estrella', 'Scottsdale', 'OBS'];

// Portal dropdown — renders into document.body so parent overflow:hidden can't clip it
function SuggestionDropdown({ suggestions, activeIdx, anchorRef, onPick, onHover }) {
  const [rect, setRect] = useState(null);
  useEffect(() => {
    function update() {
      if (anchorRef.current) setRect(anchorRef.current.getBoundingClientRect());
    }
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => { window.removeEventListener('resize', update); window.removeEventListener('scroll', update, true); };
  }, [anchorRef]);
  if (!rect) return null;
  return (
    <div style={{
      position: 'fixed',
      top: rect.bottom + 4,
      left: rect.left,
      width: rect.width,
      zIndex: 9999,
      background: 'var(--bg-elevated)',
      border: '0.5px solid var(--border-strong)',
      borderRadius: 'var(--radius)',
      overflow: 'hidden',
      boxShadow: '0 4px 16px rgba(0,0,0,0.18)',
    }}>
      {suggestions.map((p, i) => (
        <button
          key={p.id}
          className={`search-suggestion${i === activeIdx ? ' search-suggestion--active' : ''}`}
          onMouseDown={e => { e.preventDefault(); onPick(p.id); }}
          onMouseEnter={() => onHover(i)}
        >
          <div className="dot" style={{ background: p.color }} />
          {p.name}
        </button>
      ))}
    </div>
  );
}

export default function Board({ search, setSearch, onPersonClick, onEditClinic, footer, onOpenOnCallRotation }) {
  const { data, isAdmin, boardClinics, currentWeek, doctorOffClinicIds, holidayWorkedMap, oncall, oncallOverrides } = useApp();
  const monday = mondayOfWeek(currentWeek);

  // ── Staff search dropdown ──────────────────────────────────────────────────
  // Dedupe by name: one row per person, prefer tech record for color dot.
  const searchSuggestions = (search.trim())
    ? Object.values(
        (data.people ?? [])
          .filter(p => p.staffType !== 'triage' && p.name.toLowerCase().includes(search.toLowerCase()))
          .reduce((acc, p) => {
            const key = p.name.toLowerCase();
            if (!acc[key] || (p.staffType ?? 'tech') !== 'admin') acc[key] = p;
            return acc;
          }, {})
      )
    : [];

  const [activeIdx, setActiveIdx] = useState(-1);
  // Reset keyboard selection when the query changes
  useEffect(() => { setActiveIdx(-1); }, [search]);

  const searchWrapRef = useRef(null);
  // Close dropdown when clicking outside the search wrap
  useEffect(() => {
    if (searchSuggestions.length === 0) return;
    const handler = (e) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target)) {
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [searchSuggestions.length, setSearch]);

  const handleSearchKeyDown = useCallback((e) => {
    if (searchSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx(i => Math.min(i + 1, searchSuggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (activeIdx >= 0 && activeIdx < searchSuggestions.length) {
        e.preventDefault();
        onPersonClick(searchSuggestions[activeIdx].id);
        setSearch('');
      }
    } else if (e.key === 'Escape') {
      setSearch('');
    }
  }, [searchSuggestions, activeIdx, onPersonClick, setSearch]);

  // Midnight rollover — tick increments at midnight so todayDay re-evaluates
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
    const t = setTimeout(() => setTick(n => n + 1), midnight - now);
    return () => clearTimeout(t);
  }, [tick]);

  // Today's column — Mon–Fri only, only when this is the current week
  const todayDay = (() => {
    const now = new Date();
    if (currentWeek !== isoWeek(now)) return null;
    const dow = now.getDay(); // 0=Sun,1=Mon..5=Fri,6=Sat
    return (dow >= 1 && dow <= 5) ? DAYS[dow - 1] : null;
  })();

  // Scroll today's column into view when navigating to the current week
  useEffect(() => {
    if (!todayDay) return;
    const t = setTimeout(() => {
      const el = document.querySelector('.col-header--today');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }, 60);
    return () => clearTimeout(t);
  }, [currentWeek, todayDay]);

  // Effective date for on-call pills: always today so the pill always reflects
  // who is actually on call right now, regardless of which week is being viewed.
  const oncallEffectiveDate = (() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  })();

  // On-call pills — staff view only
  const onCallForWeek = (!isAdmin && oncall?.rotation?.length && oncall?.anchorWeek)
    ? getOnCallForDate(oncallEffectiveDate, oncall, oncallOverrides ?? [], oncall?.techDateOverrides ?? [])
    : null;
  const onCallPersonColor = onCallForWeek
    ? ((data.people ?? []).find(p => p.name.trim().toLowerCase() === onCallForWeek.person.trim().toLowerCase())?.color ?? '#f59e0b')
    : null;
  const onCallBlock = (onCallForWeek && oncall?.anchorWeek)
    ? getPersonNextBlock(onCallForWeek.person, oncall, currentWeek)
    : null;
  const onCallDateRange = onCallBlock ? formatBlockRange(onCallBlock.startWeek, onCallBlock.endWeek) : null;

  // Doctor on-call pill — use today for current week, Monday for others
  const doctorOnCallForWeek = !isAdmin ? (() => {
    const entries = oncall?.doctorOncall;
    if (!entries?.length) return null;
    return entries.find(e => e.start <= oncallEffectiveDate && e.end >= oncallEffectiveDate) ?? null;
  })() : null;

  // Staff view: boardClinics is null when the week has never been posted
  const showNotPosted = !isAdmin && boardClinics === null;
  const clinics = isAdmin ? (data?.clinics ?? []) : (boardClinics ?? []);

  const matchedPersonIds = search.trim()
    ? data.people
        .filter(p => p.staffType !== 'triage' && p.name.toLowerCase().includes(search.toLowerCase()))
        .map(p => p.id)
    : [];

  // Fixed locations first, then any extra locations alphabetically
  const allLocations = [...new Set(clinics.map(c => c.location))];
  const extraLocations = allLocations.filter(loc => !LOCATION_ORDER.includes(loc)).sort();
  const orderedLocations = [...LOCATION_ORDER, ...extraLocations];

  // Sync horizontal scroll between the day-header strip and the clinic grid.
  // Both have min-width:1000px. The header strip uses overflow:hidden to hide
  // its own scrollbar; we mirror board-scroll's scrollLeft onto it.
  const scrollRef = useRef(null);
  const headerRef = useRef(null);
  useEffect(() => {
    const scroll = scrollRef.current;
    const header = headerRef.current;
    if (!scroll || !header) return;
    const onScroll = () => { header.scrollLeft = scroll.scrollLeft; };
    scroll.addEventListener('scroll', onScroll, { passive: true });
    return () => scroll.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="board-wrapper">
      {/* Search bar: OUTSIDE board-scroll — never scrolls away. */}
      <div className="board-search">
        <div className="search-wrap" ref={searchWrapRef}>
          <span className="search-icon"><Search size={15} /></span>
          <input
            data-tour="search-bar"
            className="search-input"
            type="search"
            placeholder="Search Staff…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            autoComplete="off"
          />
          {searchSuggestions.length > 0 && createPortal(
            <SuggestionDropdown
              suggestions={searchSuggestions}
              activeIdx={activeIdx}
              anchorRef={searchWrapRef}
              onPick={(id) => { onPersonClick(id); setSearch(''); }}
              onHover={setActiveIdx}
            />,
            document.body
          )}
        </div>
      </div>

      {/* Standing staff notice + on-call pills — staff view only */}
      {!isAdmin && (
        <div className="staff-notice-bar">
          <div className="staff-notice-text">
            <AlertTriangle size={13} />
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
                <span>Dr. On Call: {doctorOnCallForWeek.person}{doctorOnCallForWeek.note ? ` · ${doctorOnCallForWeek.note}` : ''}</span>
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
      )}

      {/* Day-header strip: OUTSIDE board-scroll — never scrolls away vertically.
          Horizontal scroll is mirrored from board-scroll via the JS listener above. */}
      {!showNotPosted && (
        <div ref={headerRef} className="board-day-headers" aria-hidden="true">
          <div className="board-day-headers-inner">
            {DAYS.map((day, idx) => {
              const d = new Date(monday);
              d.setUTCDate(monday.getUTCDate() + idx);
              const dateLabel = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
              const isToday = day === todayDay;
              return (
                <div key={day} className={`col-header${isToday ? ' col-header--today' : ''}`}>
                  <div className="col-header-day">{day}</div>
                  <div className="col-header-date">{dateLabel}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Clinic grid: the only thing that scrolls. */}
      <div ref={scrollRef} data-tour="week-board" className="board-scroll">
        {showNotPosted ? (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            height: 260, color: 'var(--text-muted)', fontSize: 14, flexDirection: 'column', gap: 8,
          }}>
            <span style={{ fontSize: 18, opacity: 0.4 }}>📋</span>
            Schedule not yet posted for this week.
          </div>
        ) : (
          <div className="board-grid">
            {orderedLocations.flatMap(loc =>
              DAYS.map(day => {
                const dayClinics = clinics.filter(
                  c => c.day === day && c.location === loc && (isAdmin || c.open)
                );
                const isToday = day === todayDay;
                if (dayClinics.length > 0) {
                  return (
                    <div
                      key={`cell-${loc}-${day}`}
                      className={isToday ? 'col-today-cell' : undefined}
                      style={{ display: 'flex', flexDirection: 'column', gap: 0 }}
                    >
                      {dayClinics.map(clinic => (
                        <ClinicCard
                          key={clinic.id}
                          clinic={clinic}
                          onPersonClick={onPersonClick}
                          onEditClinic={onEditClinic}
                          matchedPersonIds={matchedPersonIds}
                          hasSearch={search.trim().length > 0}
                          isToday={isToday}
                          isDoctorOff={doctorOffClinicIds?.has(clinic.id) ?? false}
                          holidayName={holidayWorkedMap?.get(clinic.id) ?? null}
                        />
                      ))}
                    </div>
                  );
                }
                return (
                  <div
                    key={`empty-${loc}-${day}`}
                    className={[
                      isAdmin ? 'clinic-row-placeholder' : 'clinic-row-placeholder clinic-row-placeholder--staff',
                      isToday ? 'col-today-cell' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    {isAdmin ? loc : null}
                  </div>
                );
              })
            )}
          </div>
        )}
        {footer}
      </div>
    </div>
  );
}
