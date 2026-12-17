import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { Pencil, AlertTriangle, Users, Power, Check } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { getSlotLabel, getSlotTimeLabel, getSlotPersonId, getSlotTimeObj, formatVariableSlotTime, formatOpenerTimeDisplay, formatOpeningFDTimeDisplay, formatClosingFDOverlayDisplay, formatScribeTimeDisplay, formatClosingOverlayDisplay, minutesToTime, SLOT_TYPES, OBS_SLOT_TYPES, SLOT_DISPLAY_LABELS, calcSlotHours, calcPersonWeeklyHours, slotEffectiveRange, STANDING_CLINIC_TASKS, generateId } from '../data/seed.js';
import { TimeRangePicker } from './TimeRangePicker.jsx';

function fmtHours(h) {
  return `~${Number(h.toFixed(2))}h`;
}

function HoursPill({ slotHrs }) {
  if (slotHrs == null) return null;
  return <span className="slot-hours-num">{fmtHours(slotHrs)}</span>;
}
import SlotPopover from './SlotPopover.jsx';
import { getConflictPersonDays } from './ConflictBanner.jsx';
import { getConflictingRequests } from '../utils/absenceUtils.js';

function PatientBadge({ count }) {
  if (count == null) return null;
  const cls = count >= 68 ? 'red' : count >= 55 ? 'amber' : 'neutral';
  return (
    <div className="patient-badge">
      <div className={`pt-dot ${cls}`} />
      {count}
    </div>
  );
}

function VariableTimeEditor({ slotType, slotVal, clinic, clinicId, onClose }) {
  const { updateSlotTime } = useApp();
  const timeObj = getSlotTimeObj(slotVal);
  const defaultEndIsClose = timeObj.end == null || timeObj.end === 'close';
  // null start = Open semantic: pass null to store as "Open" so the card shows "Open – ..."
  const defaultStartIsOpen = timeObj.start == null;
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={defaultStartIsOpen ? null : timeObj.start}
        defaultEnd={!defaultEndIsClose ? timeObj.end : null}
        defaultEndIsClose={defaultEndIsClose}
        defaultStartIsOpen={defaultStartIsOpen}
        openSemantic={true}
        openTime={clinic?.startTime ?? null}
        onSave={(s, e) => { updateSlotTime(clinicId, slotType, s, e); onClose(); }}
        onCancel={onClose}
      />
    </div>
  );
}

function ScribeTimeEditor({ slotVal, clinicId, clinic, onClose }) {
  const { updateSlotTime } = useApp();
  const timeObj = getSlotTimeObj(slotVal);
  // null start = 1st Patient default; null/close end = Close default
  const defaultEndIsClose = timeObj.end == null || timeObj.end === 'close';
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={timeObj.start ?? null}
        defaultEnd={!defaultEndIsClose ? timeObj.end : null}
        defaultEndIsClose={defaultEndIsClose}
        openTime={clinic?.startTime ?? null}
        onSave={(s, e) => {
          // scribe uses null for close, not 'close' string
          updateSlotTime(clinicId, 'scribe', s, e === 'close' ? null : e);
          onClose();
        }}
        onCancel={onClose}
      />
      <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '2px 0 2px' }}>
        Leave Start blank for 1st Patient; Close = end of clinic
      </div>
    </div>
  );
}

function OpenerTimeEditor({ slotVal, clinicId, clinic, slotType = 'opener', onClose }) {
  const { updateSlotTime } = useApp();
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  const openTime = clinic ? (clinic.startTime - 15) : null;
  // Migration compat: treat stored literal openTime as the Open semantic so the editor
  // opens with the Open badge active on existing slots that pre-date this change.
  const defaultStartIsOpen = obj.start == null || (openTime != null && obj.start === openTime);
  // Migration compat: null end from old saves = Close semantic (treat same as 'close' string).
  const defaultEndIsClose = obj.end == null || obj.end === 'close';
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={defaultStartIsOpen ? null : obj.start}
        defaultEnd={!defaultEndIsClose ? obj.end : null}
        defaultEndIsClose={defaultEndIsClose}
        defaultStartIsOpen={defaultStartIsOpen}
        openSemantic={true}
        openTime={openTime}
        onSave={(s, e) => {
          // Also catch manual-typed exact openTime → store null (Open semantic)
          const finalStart = (s != null && openTime != null && s === openTime) ? null : s;
          // Pass 'close' through unchanged so formatOpenerTimeDisplay shows "Close"
          // and rawSlotHours uses endTime+60 for the closing buffer.
          updateSlotTime(clinicId, slotType, finalStart, e);
          onClose();
        }}
        onCancel={onClose}
      />
    </div>
  );
}

function ClosingTimeEditor({ slotVal, clinicId, clinic, slotType = 'closing', onClose }) {
  const { updateSlotTime } = useApp();
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  const defaultStartTime = slotType === 'closingFrontDesk' ? 630 : 540; // 10:30 or 9:00
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={obj.start ?? defaultStartTime}
        defaultEnd={null}
        defaultEndIsClose={obj.end == null}
        onSave={(s, e) => {
          // closing uses null for close end
          updateSlotTime(clinicId, slotType, s, e === 'close' ? null : e);
          onClose();
        }}
        onCancel={onClose}
      />
    </div>
  );
}

function SlotRow({ clinic, slotType, onPersonClick, matchedPersonIds, hasSearch, conflictSet, clinicOpen }) {
  const { data, isAdmin, assignSlot, absences, weekMonday, focusedSlots, trackSlotFocus, untrackSlotFocus } = useApp();
  const slotVal = clinic.slots[slotType];
  const personId = getSlotPersonId(slotVal);
  const person = personId ? data.people.find(p => p.id === personId) : null;
  const [showPopover, setShowPopover] = useState(false);
  const [editingTime, setEditingTime] = useState(false);

  // Broadcast to other managers via Presence on hover (not just popover open).
  // onMouseEnter the row → track this slot. Popover close → untrack.
  // The clinic card's onMouseLeave clears when the manager leaves the card entirely.
  const handleSlotMouseEnter = () => { if (isAdmin) trackSlotFocus(clinic.id, slotType); };
  useEffect(() => {
    if (!isAdmin) return;
    if (!showPopover) untrackSlotFocus();
  }, [showPopover, isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which other managers are hovering/editing this exact slot right now?
  const slotEditors = Object.entries(focusedSlots ?? {})
    .filter(([, s]) => s.clinicId === clinic.id && s.slotType === slotType)
    .map(([initials]) => initials);

  const droppableId = `slot:${clinic.id}:${slotType}`;
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: droppableId });
  const triggerRef = useRef(null);
  const setRef = useCallback((el) => { setDropRef(el); triggerRef.current = el; }, [setDropRef]);

  const isVariable = slotType === 'middle' || slotType === 'training' || slotType === 'training2';
  const isScribe = slotType === 'scribe' || slotType === 'scribe2';
  const isOpener = slotType === 'opener' || slotType === 'opener2';
  const isClosing = slotType === 'closing' || slotType === 'closing2';
  const isOpeningFrontDesk = slotType === 'openingFrontDesk';
  const isClosingFrontDesk = slotType === 'closingFrontDesk';
  const isFrontDesk = slotType === 'frontDesk';
  const isFDSlot = isOpeningFrontDesk || isClosingFrontDesk || isFrontDesk;
  // Suppress role warning if person has a slot-specific MUST_PAIR lock for this slot
  const isMustPairForThisSlot = person && (person.lockedTo ?? []).some(e =>
    typeof e === 'object' && e.provider === clinic.provider && e.slot === slotType
  );
  // FD slots have no matching role — suppress the warning
  // opener2/closing2/scribe2/training2 share the same role as their base slot
  const roleKey = slotType === 'opener2' ? 'opener' : slotType === 'closing2' ? 'closing' : slotType === 'scribe2' ? 'scribe' : slotType === 'training2' ? 'training' : slotType;
  const hasRoleWarning = person && !isMustPairForThisSlot && !isFDSlot && !person.roles.map(r => r.toLowerCase()).includes(roleKey);
  const showWarning = isAdmin && hasRoleWarning;
  const hasConflict = person && conflictSet && conflictSet.has(`${person.id}:${clinic.day}`);

  // Accommodation conflict: amber warning when Request time overlaps this slot
  const hasAccommodationConflict = (() => {
    if (!person || !absences?.length || !weekMonday) return false;
    const { start, end } = slotEffectiveRange(slotType, clinic);
    return getConflictingRequests(
      (person.name ?? '').trim().toLowerCase(),
      clinic.day, weekMonday, absences, start, end,
    ).length > 0;
  })();

  const slotLabel = getSlotLabel(slotType, clinic.location);
  const slotTime = getSlotTimeLabel(clinic, slotType);
  const variableTimeDisplay = isVariable ? formatVariableSlotTime(slotVal) : null;
  const scribeTimeDisplay = isScribe ? formatScribeTimeDisplay(slotVal) : null;
  const scribeHasOverride = isScribe && slotVal && typeof slotVal === 'object' && (slotVal.start != null || slotVal.end != null);
  const showScribeTimeRow = isScribe && (clinicOpen || scribeHasOverride);
  // Opener display (uses clinic start time)
  const openerDisplay = isOpener ? formatOpenerTimeDisplay(clinic, slotVal)
    : isOpeningFrontDesk ? formatOpeningFDTimeDisplay(slotVal, clinic) : null;
  // Closing / Closing FD display pieces
  const isClosingType = isClosing || isClosingFrontDesk;
  const closingObj = (isClosingType && slotVal && typeof slotVal === 'object') ? slotVal : {};
  const closingDefaultStart = isClosingFrontDesk ? '10:30 AM' : '9:00 AM';
  const closingStartStr = isClosingType ? (closingObj.start != null ? minutesToTime(closingObj.start) : closingDefaultStart) : null;
  const closingEndStr   = isClosingType ? (closingObj.end   != null ? minutesToTime(closingObj.end)   : null) : null; // null = ~Close
  // Front Desk display
  const frontDeskDisplay = isFrontDesk ? (formatVariableSlotTime(slotVal) ?? 'Open – Close') : null;

  const isHighlighted = hasSearch && person && matchedPersonIds.includes(personId);
  const isDimmed = hasSearch && person && !matchedPersonIds.includes(personId);
  const interactive = isAdmin && clinicOpen;

  // Timeless violation: person assigned to a variable-time slot with no time set
  const isTimelessViolation = isVariable && isAdmin && person &&
    slotVal && typeof slotVal === 'object' && slotVal.start == null && slotVal.end == null;

  // Per-assignment hours: manager mode only, right-aligned on time row
  const slotHrs = (() => {
    if (!person || !isAdmin) return null;
    const h = calcSlotHours(clinic, slotType);
    return h > 0 ? Number(h.toFixed(2)) : null;
  })();

  const handleRowClick = () => {
    if (interactive) setShowPopover(s => !s);
  };

  return (
    <div className="slot-block" data-tour={slotType === 'scribe' ? 'slot-scribe' : slotType === 'middle' ? 'slot-middle' : undefined}>
      <div
        ref={setRef}
        className={[
          'slot-row',
          isOver && interactive ? 'drop-target' : '',
          showWarning ? 'warning-slot' : '',
          slotEditors.length > 0 ? 'slot-row--peer-active' : '',
        ].filter(Boolean).join(' ')}
        onClick={handleRowClick}
        onMouseEnter={handleSlotMouseEnter}
        style={{ cursor: interactive ? 'pointer' : 'default' }}
      >
        <div className="slot-label-col">
          <div className="slot-label">{SLOT_DISPLAY_LABELS[slotType] ?? slotType}</div>
          {!isOpener && !isClosing && !isOpeningFrontDesk && !isClosingFrontDesk && !isFrontDesk && slotTime && (
            <div className="slot-time">{slotTime}</div>
          )}
        </div>
        <div className="slot-content">
          {person ? (
            <div
              className={[
                'person-chip',
                isHighlighted ? 'highlighted' : '',
                isDimmed ? 'dimmed' : '',
                hasConflict ? 'conflict-ring' : '',
              ].filter(Boolean).join(' ')}
              onClick={e => { e.stopPropagation(); onPersonClick(personId); }}
            >
              <div className="dot" style={{ background: person.color }} />
              {person.name}
              {hasConflict && <AlertTriangle size={11} style={{ color: 'var(--red)', flexShrink: 0 }} />}
              {!hasConflict && hasAccommodationConflict && <AlertTriangle size={11} style={{ color: 'var(--amber)', flexShrink: 0 }} />}
            </div>
          ) : (
            <div className={[
              'slot-empty',
              isOver && interactive ? 'droppable' : '',
              slotType === 'scribe' ? 'slot-empty-scribe' : '',
            ].filter(Boolean).join(' ')}>
              {slotLabel}
            </div>
          )}
          {showWarning && (
            <span
              className="warning-icon"
              title="Not cleared for this role"
            >
              <AlertTriangle size={13} />
            </span>
          )}
          {slotEditors.map(initials => (
            <span key={initials} className="slot-focus-badge" title={`${initials} is editing this slot`}>
              {initials}
            </span>
          ))}
        </div>
        {showPopover && interactive && (
          <SlotPopover
            clinic={clinic}
            slotType={slotType}
            currentPersonId={personId}
            onAssign={(pid) => { assignSlot(clinic.id, slotType, pid); setShowPopover(false); }}
            onRemove={() => { assignSlot(clinic.id, slotType, null); setShowPopover(false); }}
            onClose={() => setShowPopover(false)}
            triggerRef={triggerRef}
          />
        )}
      </div>

      {/* Variable time row for middle/training */}
      {isVariable && (clinicOpen || variableTimeDisplay) && (
        editingTime ? (
          <VariableTimeEditor
            slotType={slotType}
            slotVal={slotVal}
            clinic={clinic}
            clinicId={clinic.id}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${isAdmin && clinicOpen ? ' editable' : ''}${isTimelessViolation ? ' slot-row--timeless' : ''}`}
            onClick={isAdmin && clinicOpen ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{variableTimeDisplay ?? (isAdmin && clinicOpen ? 'Set time…' : '—')}</span>
            {variableTimeDisplay && <HoursPill slotHrs={slotHrs} />}
            {isAdmin && clinicOpen && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}

      {/* Scribe time row */}
      {showScribeTimeRow && (
        editingTime ? (
          <ScribeTimeEditor
            slotVal={slotVal}
            clinicId={clinic.id}
            clinic={clinic}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${isAdmin && clinicOpen ? ' editable' : ''}`}
            onClick={isAdmin && clinicOpen ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{scribeTimeDisplay ?? '1st Patient – Close'}</span>
            <HoursPill slotHrs={slotHrs} />
            {isAdmin && clinicOpen && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}

      {/* Opener / Opening Front Desk time row */}
      {(isOpener || isOpeningFrontDesk) && clinicOpen && (
        editingTime && interactive ? (
          <OpenerTimeEditor
            slotVal={slotVal}
            clinicId={clinic.id}
            clinic={clinic}
            slotType={slotType}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${interactive ? ' editable' : ''}`}
            onClick={interactive ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{openerDisplay}</span>
            <HoursPill slotHrs={slotHrs} />
            {interactive && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}

      {/* Closing / Closing Front Desk time row */}
      {(isClosing || isClosingFrontDesk) && clinicOpen && (
        editingTime && interactive ? (
          <ClosingTimeEditor
            slotVal={slotVal}
            clinicId={clinic.id}
            clinic={clinic}
            slotType={slotType}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${interactive ? ' editable' : ''}`}
            onClick={interactive ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{closingStartStr} – {closingEndStr ?? 'Close'}</span>
            <HoursPill slotHrs={slotHrs} />
            {interactive && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}

      {/* Front Desk time row */}
      {isFrontDesk && clinicOpen && (
        editingTime && interactive ? (
          <VariableTimeEditor
            slotType={slotType}
            slotVal={slotVal}
            clinic={clinic}
            clinicId={clinic.id}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${interactive ? ' editable' : ''}`}
            onClick={interactive ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{frontDeskDisplay}</span>
            <HoursPill slotHrs={slotHrs} />
            {interactive && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}
    </div>
  );
}

const OBS_LABELS = {
  preop: 'Pre-Op/PACU',
  preop2: 'Pre-Op/PACU',
  sterile: 'Sterile Processing',
  circulator: 'Circulator',
  scrub: 'Scrub Tech',
};

function ObsTimeEditor({ slotType, slotVal, clinicId, clinic, onClose }) {
  const { updateSlotTime } = useApp();
  const obj = (slotVal && typeof slotVal === 'object') ? slotVal : {};
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={obj.start ?? null}
        defaultEnd={obj.end ?? null}
        defaultEndIsClose={false}
        openTime={clinic?.startTime ?? null}
        onSave={(s, e) => {
          updateSlotTime(clinicId, slotType, s, e === 'close' ? null : e);
          onClose();
        }}
        onCancel={onClose}
      />
      <div style={{ fontSize: 10, color: 'var(--text-muted)', padding: '2px 0 2px' }}>
        Leave blank to use provider-buffered hours
      </div>
    </div>
  );
}

function ObsSlotRow({ clinic, slotType, onPersonClick, matchedPersonIds, hasSearch, conflictSet, clinicOpen }) {
  const { data, isAdmin, assignSlot, absences, weekMonday } = useApp();
  const slotVal = clinic.slots[slotType];
  const personId = getSlotPersonId(slotVal);
  const person = personId ? data.people.find(p => p.id === personId) : null;
  const [showPopover, setShowPopover] = useState(false);
  const [editingTime, setEditingTime] = useState(false);

  const droppableId = `slot:${clinic.id}:${slotType}`;
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: droppableId });
  const triggerRef = useRef(null);
  const setRef = useCallback((el) => { setDropRef(el); triggerRef.current = el; }, [setDropRef]);

  const hasConflict = person && conflictSet && conflictSet.has(`${person.id}:${clinic.day}`);
  const hasAccommodationConflict = (() => {
    if (!person || !absences?.length || !weekMonday) return false;
    const { start, end } = slotEffectiveRange(slotType, clinic);
    return getConflictingRequests(
      (person.name ?? '').trim().toLowerCase(),
      clinic.day, weekMonday, absences, start, end,
    ).length > 0;
  })();
  const isHighlighted = hasSearch && person && matchedPersonIds.includes(personId);
  const isDimmed = hasSearch && person && !matchedPersonIds.includes(personId);
  const interactive = isAdmin && clinicOpen;
  const label = OBS_LABELS[slotType] ?? slotType;
  const obsTimeDisplay = formatVariableSlotTime(slotVal);
  // OBS slots always show "Open – Close" when no custom time is set.
  // The provider-buffered range is used for hours calculation only, not display.
  const defaultObsTimeDisplay = 'Open – Close';
  const slotHrs = (() => {
    if (!person || !isAdmin) return null;
    const h = calcSlotHours(clinic, slotType);
    return h > 0 ? Number(h.toFixed(2)) : null;
  })();

  return (
    <div className="slot-block">
      <div
        ref={setRef}
        className={['slot-row', isOver && interactive ? 'drop-target' : ''].filter(Boolean).join(' ')}
        onClick={interactive ? () => setShowPopover(s => !s) : undefined}
        style={{ cursor: interactive ? 'pointer' : 'default' }}
      >
        <div className="slot-label-col" style={{ whiteSpace: 'normal', minWidth: 80 }}>
          <div className="slot-label">{label}</div>
        </div>
        <div className="slot-content">
          {person ? (
            <div
              className={['person-chip', isHighlighted ? 'highlighted' : '', isDimmed ? 'dimmed' : '', hasConflict ? 'conflict-ring' : ''].filter(Boolean).join(' ')}
              onClick={e => { e.stopPropagation(); onPersonClick(personId); }}
            >
              <div className="dot" style={{ background: person.color }} />
              {person.name}
              {hasConflict && <AlertTriangle size={11} style={{ color: 'var(--red)', flexShrink: 0 }} />}
              {!hasConflict && hasAccommodationConflict && <AlertTriangle size={11} style={{ color: 'var(--amber)', flexShrink: 0 }} />}
            </div>
          ) : (
            <div className={['slot-empty', isOver && interactive ? 'droppable' : ''].filter(Boolean).join(' ')}>
              {label}
            </div>
          )}
        </div>
        {showPopover && interactive && (
          <SlotPopover
            clinic={clinic}
            slotType={slotType}
            currentPersonId={personId}
            onAssign={(pid) => { assignSlot(clinic.id, slotType, pid); setShowPopover(false); }}
            onRemove={() => { assignSlot(clinic.id, slotType, null); setShowPopover(false); }}
            onClose={() => setShowPopover(false)}
            triggerRef={triggerRef}
          />
        )}
      </div>

      {/* OBS time row */}
      {clinicOpen && (
        editingTime ? (
          <ObsTimeEditor
            slotType={slotType}
            slotVal={slotVal}
            clinicId={clinic.id}
            clinic={clinic}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${interactive ? ' editable' : ''}`}
            onClick={interactive ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            <span className="slot-time-label">{obsTimeDisplay ?? defaultObsTimeDisplay}</span>
            <HoursPill slotHrs={slotHrs} />
            {interactive && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}
    </div>
  );
}

// ─── Standing Task Row ────────────────────────────────────────────────────────

function StandingTaskRow({ clinic, taskDef }) {
  const { data, addTask, removeTask, assignTask } = useApp();
  const [showPicker, setShowPicker] = useState(false);
  const [pickerPos, setPickerPos] = useState(null);
  const pickerRef = useRef(null);
  const rowRef = useRef(null);

  const existingTask = useMemo(
    () => (data.additionalTasks ?? []).find(
      t => t._standingClinicId === clinic.id && t.label === taskDef.label
    ),
    [data.additionalTasks, clinic.id, taskDef.label]
  );
  const isChecked = !!existingTask;

  // Only people currently assigned to a slot in this clinic card
  const techPeople = useMemo(() => {
    const assignedIds = new Set(
      Object.values(clinic.slots ?? {})
        .map(sv => getSlotPersonId(sv))
        .filter(Boolean)
    );
    return (data.people ?? []).filter(p => assignedIds.has(p.id));
  }, [data.people, clinic.slots]);

  const assignedPerson = existingTask?.assignedPersonId
    ? data.people.find(p => p.id === existingTask.assignedPersonId) ?? null
    : null;

  // Close picker on outside click
  useEffect(() => {
    if (!showPicker) return;
    function onDown(e) {
      if (pickerRef.current && !pickerRef.current.contains(e.target) &&
          rowRef.current && !rowRef.current.contains(e.target)) {
        setShowPicker(false);
      }
    }
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showPicker]);

  // Reposition picker when shown (fixed position to escape clinic-card overflow:hidden)
  function openPicker() {
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect();
      setPickerPos({ top: rect.bottom + 2, right: window.innerWidth - rect.right });
    }
    setShowPicker(true);
  }

  function handleCheck(e) {
    e.stopPropagation();
    if (isChecked) {
      removeTask(existingTask.id);
      setShowPicker(false);
    } else {
      addTask({
        id: generateId(),
        label: taskDef.label,
        day: clinic.day,
        locationTag: clinic.location,
        assignedPersonId: null,
        start: null,
        end: null,
        _standingClinicId: clinic.id,
      });
      // Open picker immediately after checking
      openPicker();
    }
  }

  function handlePickPerson(personId) {
    if (existingTask) assignTask(existingTask.id, personId);
    setShowPicker(false);
  }

  return (
    <div
      ref={rowRef}
      className="slot-row"
      style={{ cursor: isChecked ? 'pointer' : 'default', position: 'relative', gap: 8 }}
      onClick={isChecked ? (e) => { e.stopPropagation(); if (showPicker) setShowPicker(false); else openPicker(); } : undefined}
    >
      {/* Custom dark-themed checkbox + label */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        onClick={e => e.stopPropagation()}
      >
        <div
          onClick={handleCheck}
          style={{
            width: 13, height: 13, flexShrink: 0, cursor: 'pointer',
            border: `1.5px solid ${isChecked ? '#22c55e' : 'var(--border-strong)'}`,
            borderRadius: 2,
            background: isChecked ? '#22c55e' : 'transparent',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          {isChecked && <Check size={9} style={{ color: '#fff', strokeWidth: 3 }} />}
        </div>
        <div className="slot-label">{taskDef.label}</div>
      </div>

      {/* Spacer */}
      <div style={{ flex: 1 }} />

      {/* Assignee or placeholder */}
      {isChecked && (
        assignedPerson ? (
          <div className="person-chip">
            <div className="dot" style={{ background: assignedPerson.color }} />
            {assignedPerson.name}
          </div>
        ) : (
          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>
            Assign staff…
          </span>
        )
      )}

      {/* Staff picker dropdown — position:fixed to escape clinic-card overflow:hidden */}
      {isChecked && showPicker && pickerPos && (
        <div
          ref={pickerRef}
          style={{
            position: 'fixed',
            top: pickerPos.top,
            right: pickerPos.right,
            zIndex: 400,
            background: 'var(--bg-elevated)', border: '0.5px solid var(--border-strong)',
            borderRadius: 'var(--radius)', padding: '4px 0',
            minWidth: 160, maxHeight: 220, overflowY: 'auto',
            boxShadow: '0 4px 16px rgba(0,0,0,0.22)',
          }}
          onClick={e => e.stopPropagation()}
        >
          {assignedPerson && (
            <div
              className="search-suggestion"
              style={{ color: 'var(--text-muted)', fontStyle: 'italic', fontSize: 12 }}
              onMouseDown={e => { e.preventDefault(); handlePickPerson(null); }}
            >
              Unassign
            </div>
          )}
          {techPeople.map(person => (
            <div
              key={person.id}
              className="search-suggestion"
              onMouseDown={e => { e.preventDefault(); handlePickPerson(person.id); }}
            >
              <div className="dot" style={{ background: person.color }} />
              {person.name}
            </div>
          ))}
          {techPeople.length === 0 && (
            <div style={{ padding: '6px 12px', fontSize: 12, color: 'var(--text-muted)' }}>No staff assigned to this clinic yet</div>
          )}
        </div>
      )}
    </div>
  );
}

export default function ClinicCard({ clinic, onPersonClick, onEditClinic, matchedPersonIds, hasSearch, isToday, isDoctorOff, holidayName }) {
  const { data, isAdmin, updateClinic, focusedSlots, untrackSlotFocus } = useApp();

  // Managers currently anywhere inside this clinic card
  const cardPeers = [...new Set(
    Object.entries(focusedSlots ?? {})
      .filter(([, s]) => s.clinicId === clinic.id)
      .map(([initials]) => initials)
  )];
  const showMiddleHint = isAdmin && clinic.open && (clinic.patientCount ?? 0) >= 68 && !getSlotPersonId(clinic.slots.middle);
  const conflictSet = isAdmin ? getConflictPersonDays(data.clinics, data.people) : null;
  const standingTasks = useMemo(() =>
    clinic.location !== 'OBS'
      ? STANDING_CLINIC_TASKS.filter(def =>
          def.day === clinic.day &&
          def.location === clinic.location &&
          (!def.provider || def.provider === clinic.provider)
        )
      : [],
    [clinic.location, clinic.day, clinic.provider]
  );

  if (isDoctorOff) {
    return (
      <div data-clinic-id={clinic.id} className={`clinic-card clinic-card--doctor-off${isToday ? ' col-today-cell' : ''}`}>
        <div className="clinic-card-header">
          <div className="clinic-card-header-row">
            <div className="clinic-card-title">{clinic.provider}</div>
            {isAdmin && onEditClinic && (
              <button
                className="clinic-edit-btn"
                onClick={() => onEditClinic(clinic.id)}
                title="Edit clinic (change provider for this week)"
                aria-label="Edit clinic"
              >
                <Pencil size={12} />
              </button>
            )}
          </div>
          <div className="clinic-card-header-row">
            <div className="clinic-card-sub">{clinic.location}</div>
          </div>
        </div>
        <div className="clinic-doctor-off-body">No clinic — {clinic.provider} off</div>
      </div>
    );
  }

  if (!clinic.open && !isAdmin) return null;

  return (
    <div
      data-tour="clinic-card"
      data-clinic-id={clinic.id}
      className={`clinic-card${!clinic.open ? ' closed' : ''}${isToday ? ' col-today-cell' : ''}`}
      onMouseLeave={() => { if (isAdmin) untrackSlotFocus(); }}
    >
      <div className="clinic-card-header">
        <div className="clinic-card-header-row">
          <div className="clinic-card-title">{clinic.provider}</div>
          {cardPeers.length > 0 && (
            <div className="clinic-card-peers">
              {cardPeers.map(i => <span key={i} className="clinic-peer-badge">{i}</span>)}
            </div>
          )}
          {isAdmin && (
            <div className="clinic-card-header-controls">
              <button
                className="clinic-edit-btn"
                onClick={(e) => { e.stopPropagation(); updateClinic(clinic.id, { open: !clinic.open }); }}
                title={clinic.open ? 'Mark as closed this week' : 'Mark as open'}
                style={{ color: clinic.open ? 'var(--text-muted)' : 'var(--red)' }}
              >
                <Power size={14} />
              </button>
              <button
                className="clinic-edit-btn"
                onClick={(e) => { e.stopPropagation(); onEditClinic(clinic.id); }}
                title="Edit clinic"
              >
                <Pencil size={14} />
              </button>
            </div>
          )}
        </div>
        <div className="clinic-card-header-row">
          <div className="clinic-card-sub">{clinic.location}</div>
          {(isAdmin || clinic.open) && (
            <div className="clinic-card-header-meta">
              {isAdmin && (
                <span className="clinic-time-pill">
                  {minutesToTime(clinic.startTime)} – {minutesToTime(clinic.endTime)}
                </span>
              )}
              {clinic.open && <PatientBadge count={clinic.patientCount} />}
            </div>
          )}
        </div>
      </div>
      {holidayName && clinic.open && (
        <div className="clinic-holiday-tag">
          {holidayName} – open
        </div>
      )}
      {!clinic.open && isAdmin ? (
        <div style={{
          padding: '10px 12px',
          fontSize: 12,
          color: 'var(--text-muted)',
          fontStyle: 'italic',
          textAlign: 'center',
        }}>
          Closed this week
        </div>
      ) : (
        <div>
          {clinic.location === 'OBS'
            ? (isAdmin ? OBS_SLOT_TYPES : OBS_SLOT_TYPES.filter(st => !!getSlotPersonId(clinic.slots[st]))).map(slotType => (
                <ObsSlotRow
                  key={slotType}
                  clinic={clinic}
                  slotType={slotType}
                  onPersonClick={onPersonClick}
                  matchedPersonIds={matchedPersonIds}
                  hasSearch={hasSearch}
                  conflictSet={conflictSet}
                  clinicOpen={clinic.open}
                />
              ))
            : (() => {
                const useSplitFD = (clinic.provider === 'Dr. R' && (clinic.day === 'Mon' || clinic.day === 'Fri'))
                  || (clinic.provider === 'Dr. A' && clinic.location !== 'Chandler');
                const fdSlots = useSplitFD
                  ? ['openingFrontDesk', 'closingFrontDesk']
                  : ['frontDesk'];
                const isScottsdaleFri = clinic.location === 'Scottsdale' && clinic.day === 'Fri';
                const clinicSlotTypes = [
                  ...fdSlots,
                  'scribe', ...(isScottsdaleFri ? ['scribe2'] : []),
                  'opener', ...(isScottsdaleFri ? ['opener2'] : []),
                  'middle', 'training', 'training2',
                  'closing', ...(isScottsdaleFri ? ['closing2'] : []),
                ];
                const visibleSlotTypes = isAdmin
                  ? clinicSlotTypes
                  : clinicSlotTypes.filter(st => !!getSlotPersonId(clinic.slots[st]));
                return visibleSlotTypes.map(slotType => (
                  <SlotRow
                    key={slotType}
                    clinic={clinic}
                    slotType={slotType}
                    onPersonClick={onPersonClick}
                    matchedPersonIds={matchedPersonIds}
                    hasSearch={hasSearch}
                    conflictSet={conflictSet}
                    clinicOpen={clinic.open}
                  />
                ));
              })()
          }
        </div>
      )}
      {isAdmin && clinic.open && standingTasks.length > 0 && standingTasks.map(def => (
        <StandingTaskRow key={`${def.label}:${def.location}:${def.day}`} clinic={clinic} taskDef={def} />
      ))}
      {showMiddleHint && (
        <div className="hint-middle">
          <Users size={12} />
          High volume — consider adding a Middle tech
        </div>
      )}
    </div>
  );
}
