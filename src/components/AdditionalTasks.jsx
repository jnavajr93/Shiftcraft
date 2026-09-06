import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useDroppable } from '@dnd-kit/core';
import { Plus, X, Trash2, Pencil, Zap } from 'lucide-react';
import { useApp, BUILTIN_TASK_TYPES } from '../context/AppContext.jsx';
import { mondayOfWeek } from '../context/AppContext.jsx';
import { getBlockingAbsence, formatAbsenceIneligibleReason } from '../utils/absenceUtils.js';
import { DAYS, generateId, minutesToTime, getAssignmentsForPerson, slotEffectiveRange, rangesOverlap } from '../data/seed.js';
import { TimeRangePicker } from './TimeRangePicker.jsx';

// ─── Portal positioning hook (shared pattern with SlotPopover) ────────────────
function usePortalPopover(triggerRef, onClose) {
  const contentRef = useRef(null);
  const [popoverStyle, setPopoverStyle] = useState({
    position: 'fixed', top: -9999, left: -9999, visibility: 'hidden', zIndex: 1000,
  });

  useLayoutEffect(() => {
    const trigger = triggerRef?.current;
    const content = contentRef.current;
    if (!trigger || !content) return;

    const tr = trigger.getBoundingClientRect();
    const pr = content.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const GAP = 4;
    const EDGE = 8;

    const spaceBelow = vh - tr.bottom - GAP;
    const top = pr.height <= spaceBelow
      ? tr.bottom + GAP
      : Math.max(EDGE, tr.top - GAP - pr.height);

    const left = Math.min(Math.max(EDGE, tr.left), vw - pr.width - EDGE);

    setPopoverStyle({
      position: 'fixed',
      top: Math.round(top),
      left: Math.round(left),
      visibility: 'visible',
      zIndex: 1000,
    });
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

  return { popoverStyle, contentRef };
}

function formatTaskTime(task) {
  const { start, end } = task;
  if (start == null && end == null) return null;
  const startStr = start != null ? minutesToTime(start) : '?';
  const endStr = end === 'close' ? 'Close' : end != null ? minutesToTime(end) : '?';
  return `${startStr} – ${endStr}`;
}

function TaskTimeEditor({ task, onSave, onClose }) {
  return (
    <div className="variable-time-editor" onClick={e => e.stopPropagation()}>
      <TimeRangePicker
        defaultStart={task.start ?? null}
        defaultEnd={task.end !== 'close' ? (task.end ?? null) : null}
        defaultEndIsClose={task.end === 'close'}
        onSave={onSave}
        onCancel={onClose}
      />
    </div>
  );
}

// ─── Task eligibility (no role check — any staff can take any task) ───────────
function taskIneligibleReason(person, task, clinics, allPeople, absences, weekMonday) {
  const pKey = person.name.trim().toLowerCase();
  const tStart = (task.start != null && task.start !== 'close') ? task.start : null;
  const tEnd   = (task.end   != null && task.end   !== 'close') ? task.end   : null;
  const blockingAbsence = getBlockingAbsence(pKey, task.day, weekMonday, absences, tStart, tEnd);
  if (blockingAbsence) return formatAbsenceIneligibleReason(blockingAbsence);

  if ((person.daysOff ?? []).includes(task.day)) return 'Off This Day';

  // Timeless tasks are all-shift annotations — no overlap or OBS conflicts apply.
  if (task.start == null) return null;

  const nameKey = person.name.trim().toLowerCase();
  const dayAssignments = getAssignmentsForPerson(nameKey, task.day, allPeople ?? [], clinics);

  const taskRange = (task.end != null && task.end !== 'close')
    ? { start: task.start, end: task.end }
    : null;

  const blocking = dayAssignments.filter(a => {
    if (a.isObs) return true; // OBS = day-level block
    if (!taskRange) return false;
    return rangesOverlap(taskRange, slotEffectiveRange(a.slotType, a.clinic));
  });

  if (blocking.length > 0) {
    const b = blocking[0];
    if (b.isObs) return 'Assigned To OBS This Day';
    const br = slotEffectiveRange(b.slotType, b.clinic);
    const label = b.clinic.provider || b.clinic.location;
    return `Overlaps ${label} ${minutesToTime(br.start)}–${minutesToTime(br.end)}`;
  }

  return null;
}

// ─── Task Slot Popover ────────────────────────────────────────────────────────
// Follows SlotPopover pattern: Suggested / All Staff / Ineligible sections.
function TaskSlotPopover({ task, currentPersonId, onAssign, onRemove, onClose, triggerRef }) {
  const { data, absences, weekMonday } = useApp();
  const { popoverStyle, contentRef } = usePortalPopover(triggerRef, onClose);

  useEffect(() => {
    const handler = (e) => {
      if (contentRef.current?.contains(e.target)) return;
      onClose();
    };
    const keyH = (e) => { if (e.key === 'Escape') onClose(); };
    const t = setTimeout(() => {
      document.addEventListener('mousedown', handler);
      document.addEventListener('touchstart', handler, { passive: true });
      document.addEventListener('keydown', keyH);
    }, 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('touchstart', handler);
      document.removeEventListener('keydown', keyH);
    };
  }, [onClose]); // eslint-disable-line react-hooks/exhaustive-deps

  const gradeOrder = { A: 0, B: 1, C: 2, T: 3 };
  const currentPerson = currentPersonId ? data.people.find(p => p.id === currentPersonId) : null;

  // Classify all people
  const classified = data.people.map(person => {
    const reason = taskIneligibleReason(person, task, data.clinics, data.people, absences, weekMonday);
    return { person, eligible: !reason, reason };
  });

  // Sort eligible: grade A→B→C→T→ungraded, PRN always below all non-PRN
  const eligible = classified
    .filter(c => c.eligible)
    .sort((a, b) => {
      const aPrn = a.person.employmentType === 'PRN' ? 10 : 0;
      const bPrn = b.person.employmentType === 'PRN' ? 10 : 0;
      return ((gradeOrder[a.person.grade] ?? 3) + aPrn) - ((gradeOrder[b.person.grade] ?? 3) + bPrn);
    });

  const ineligible = classified.filter(c => !c.eligible);

  const suggestions = !currentPersonId ? eligible.slice(0, 3) : [];
  const rest = !currentPersonId ? eligible.slice(3) : eligible;

  return createPortal(
    <div ref={contentRef} className="popover" style={popoverStyle} onClick={e => e.stopPropagation()}>
      {currentPerson && (
        <>
          <div className="popover-section-label">Assigned</div>
          <div className="popover-item current-person">
            <div className="dot" style={{ background: currentPerson.color }} />
            <span style={{ flex: 1 }}>{currentPerson.name}</span>
            <button
              className="btn btn-icon popover-remove"
              style={{ minHeight: 'unset', padding: '2px 4px', gap: 0 }}
              onClick={e => { e.stopPropagation(); onRemove(); }}
              title="Remove"
            >
              <Trash2 size={13} />
            </button>
          </div>
          <div className="popover-divider" />
          <div className="popover-section-label">Staff</div>
          {eligible.map(({ person }) => (
            <TaskPersonRow key={person.id} person={person} isCurrent={person.id === currentPersonId} onAssign={onAssign} />
          ))}
          {ineligible.length > 0 && (
            <>
              <div className="popover-divider" />
              <div className="popover-section-label">Ineligible</div>
              {ineligible.map(({ person, reason }) => (
                <TaskPersonRow key={person.id} person={person} isCurrent={false} dimmed reason={reason} onAssign={onAssign} />
              ))}
            </>
          )}
        </>
      )}

      {!currentPerson && (
        <>
          {suggestions.length > 0 && (
            <>
              <div className="popover-section-label" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <Zap size={10} /> Suggested
              </div>
              {suggestions.map(({ person }) => (
                <TaskPersonRow key={person.id} person={person} isCurrent={false} suggested onAssign={onAssign} />
              ))}
              {(rest.length > 0 || ineligible.length > 0) && <div className="popover-divider" />}
            </>
          )}
          {rest.length > 0 && (
            <>
              <div className="popover-section-label">All Staff</div>
              {rest.map(({ person }) => (
                <TaskPersonRow key={person.id} person={person} isCurrent={false} onAssign={onAssign} />
              ))}
            </>
          )}
          {ineligible.length > 0 && (
            <>
              <div className="popover-divider" />
              <div className="popover-section-label">Ineligible</div>
              {ineligible.map(({ person, reason }) => (
                <TaskPersonRow key={person.id} person={person} isCurrent={false} dimmed reason={reason} onAssign={onAssign} />
              ))}
            </>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}

function TaskPersonRow({ person, isCurrent, dimmed, suggested, reason, onAssign }) {
  return (
    <div
      className={`popover-item${isCurrent ? ' current-person' : ''}${suggested ? ' suggested-item' : ''}`}
      style={{ opacity: dimmed ? 0.5 : 1, cursor: dimmed ? 'default' : 'pointer' }}
      onClick={() => !dimmed && onAssign(person.id)}
      title={reason ?? undefined}
    >
      <div className="dot" style={{ background: person.color }} />
      <span style={{ flex: 1 }}>{person.name}</span>
      {person.grade && <span className={`grade-badge ${person.grade}`}>{person.grade}</span>}
      {reason && <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{reason}</span>}
    </div>
  );
}

// ─── Task Slot Row ────────────────────────────────────────────────────────────
function TaskSlotRow({ task, onPersonClick, onEdit }) {
  const { data, isAdmin, assignTask, updateTaskTime, removeTask } = useApp();
  const [showPopover, setShowPopover] = useState(false);
  const [editingTime, setEditingTime] = useState(false);

  const droppableId = `task:${task.id}`;
  const { setNodeRef, isOver } = useDroppable({ id: droppableId });
  const triggerRef = useRef(null);
  const combinedRef = useCallback((el) => { setNodeRef(el); triggerRef.current = el; }, [setNodeRef]);

  const person = task.assignedPersonId
    ? data.people.find(p => p.id === task.assignedPersonId)
    : null;

  const timeDisplay = formatTaskTime(task);

  return (
    <div className="task-slot-wrapper" style={{ position: 'relative' }}>
      {/* Slot row — popover is a SIBLING, not a descendant, to avoid React event bubbling interference */}
      <div
        ref={combinedRef}
        className={`task-slot${isOver && isAdmin && !task._isResearch ? ' drop-target' : ''}`}
        onClick={() => { if (isAdmin && !task._isResearch) setShowPopover(s => !s); }}
        style={{ cursor: (isAdmin && !task._isResearch) ? 'pointer' : 'default' }}
      >
        {/* Row 1: label + actions */}
        <div className="task-slot-row1">
          <div className="task-label">
            {task._isResearch && (
              <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#8b5cf6', marginRight: 5, verticalAlign: 'middle', flexShrink: 0 }} />
            )}
            {task.label}
          </div>
          {isAdmin && !task._isResearch && (
            <div className="task-actions">
              <button
                className="task-edit-btn"
                onClick={e => { e.stopPropagation(); onEdit(); }}
                title="Edit task"
              >
                <Pencil size={11} />
              </button>
              <button
                className="task-remove-btn"
                onClick={e => { e.stopPropagation(); removeTask(task.id); }}
                title="Remove task"
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>
        {/* Row 2: assignee chip */}
        <div className="task-content">
          {person ? (
            <div
              className="person-chip"
              onClick={e => { e.stopPropagation(); onPersonClick(person.id); }}
            >
              <div className="dot" style={{ background: person.color }} />
              <span className="person-chip-name">{person.name}</span>
            </div>
          ) : (
            <div className={`slot-empty${isOver && isAdmin && !task._isResearch ? ' droppable' : ''}`}>
              {isAdmin && !task._isResearch ? 'Assign…' : '—'}
            </div>
          )}
        </div>
      </div>

      {/* Popover lives OUTSIDE .task-slot so its clicks don't bubble to the toggle handler */}
      {showPopover && isAdmin && !task._isResearch && (
        <TaskSlotPopover
          task={task}
          currentPersonId={task.assignedPersonId}
          onAssign={(pid) => { assignTask(task.id, pid); setShowPopover(false); }}
          onRemove={() => { assignTask(task.id, null); setShowPopover(false); }}
          onClose={() => setShowPopover(false)}
          triggerRef={triggerRef}
        />
      )}

      {/* Med Transport: show destination as "→ Location" — no time editing */}
      {task.label === 'Med Transport' && !task._isResearch && (
        <div className="variable-time-row" style={{ paddingLeft: 12, paddingRight: 12 }}>
          {task.locationTag ? (
            <span style={{ fontWeight: 500 }}>→ {task.locationTag}</span>
          ) : isAdmin ? (
            <span style={{ color: 'var(--text-muted)', fontStyle: 'italic' }}>No destination set</span>
          ) : null}
        </div>
      )}

      {/* All other tasks: location tag + time row with optional editing */}
      {task.label !== 'Med Transport' && (isAdmin || timeDisplay || task.locationTag) && !task._isResearch && (
        editingTime ? (
          <TaskTimeEditor
            task={task}
            onSave={(s, e) => { updateTaskTime(task.id, s, e); setEditingTime(false); }}
            onClose={() => setEditingTime(false)}
          />
        ) : (
          <div
            className={`variable-time-row${isAdmin ? ' editable' : ''}`}
            style={{ paddingLeft: 12, paddingRight: 12 }}
            onClick={isAdmin ? (e) => { e.stopPropagation(); setEditingTime(true); } : undefined}
          >
            {task.locationTag && (
              <div className="task-location-tag" style={{ flexShrink: 0 }}>{task.locationTag}</div>
            )}
            {(timeDisplay || isAdmin) && (
              <span>{timeDisplay ?? (isAdmin ? 'Set Time…' : '')}</span>
            )}
            {isAdmin && <Pencil size={9} style={{ opacity: 0.5 }} />}
          </div>
        )
      )}
      {task._isResearch && timeDisplay && (
        <div className="variable-time-row" style={{ paddingLeft: 12, paddingRight: 12 }}>
          <span>{timeDisplay}</span>
        </div>
      )}
    </div>
  );
}

// ─── Add / Edit Task Form ─────────────────────────────────────────────────────
// Fields: Task, Location tag, Time. Staff is assigned via the slot popover after creation.
function AddTaskForm({ day, initialTask = null, onSubmit, onCancel }) {
  const { data } = useApp();

  const presetLabels = BUILTIN_TASK_TYPES;
  const initIsPreset = initialTask ? presetLabels.includes(initialTask.label) : false;

  const [labelMode, setLabelMode] = useState(
    initialTask ? (initIsPreset ? initialTask.label : '__custom') : ''
  );
  const [customLabel, setCustomLabel] = useState(
    initialTask && !initIsPreset ? (initialTask.label ?? '') : ''
  );
  const [locationTag, setLocationTag] = useState(initialTask?.locationTag ?? '');
  const [taskTime, setTaskTime] = useState({
    start:      initialTask?.start ?? null,
    end:        initialTask?.end !== 'close' ? (initialTask?.end ?? null) : null,
    endIsClose: initialTask?.end === 'close',
  });
  const [pickerKey, setPickerKey] = useState(0);

  const isTimeSet = taskTime.start != null || taskTime.end != null || taskTime.endIsClose;
  const clearTime = () => {
    setTaskTime({ start: null, end: null, endIsClose: false });
    setPickerKey(k => k + 1);
  };

  const effectiveLabel = labelMode === '__custom' ? customLabel : labelMode;
  const isMedTransport = effectiveLabel === 'Med Transport';

  const timeError = !isMedTransport && !taskTime.endIsClose &&
    taskTime.start != null && taskTime.end != null &&
    taskTime.end <= taskTime.start;

  const handleSubmit = () => {
    if (!effectiveLabel.trim() || timeError) return;
    if (isMedTransport && !locationTag) return; // destination required for Med Transport
    onSubmit({
      id: initialTask?.id ?? generateId(),
      label: effectiveLabel.trim(),
      day,
      locationTag: locationTag || null,
      assignedPersonId: initialTask?.assignedPersonId ?? null,
      isLocationSpecific: !!locationTag,
      // Med Transport is always timeless — no time conflicts, no hours contribution
      start: isMedTransport ? null : (isTimeSet ? taskTime.start : null),
      end:   isMedTransport ? null : (isTimeSet ? (taskTime.endIsClose ? 'close' : taskTime.end) : null),
    });
  };

  return (
    <div className="accommodation-form" style={{ margin: '6px 12px 8px' }}>
      {/* Task */}
      <div className="form-group">
        <label className="form-label">Task</label>
        <select
          className="form-input"
          style={{ fontSize: 13 }}
          value={labelMode}
          onChange={e => setLabelMode(e.target.value)}
        >
          <option value="">Select Or Type New…</option>
          {presetLabels.map(t => <option key={t} value={t}>{t}</option>)}
          <option value="__custom">+ New Task Type…</option>
        </select>
        {labelMode === '__custom' && (
          <input
            className="form-input"
            style={{ marginTop: 4, fontSize: 13 }}
            placeholder="Task name…"
            value={customLabel}
            onChange={e => setCustomLabel(e.target.value)}
            autoFocus
          />
        )}
      </div>

      {/* Med Transport: destination picker (required) instead of time fields */}
      {isMedTransport ? (
        <div className="form-group">
          <label className="form-label">
            Destination <span style={{ color: 'var(--red, #dc2626)', fontWeight: 400 }}>*</span>
          </label>
          <select
            className="form-input"
            style={{ fontSize: 13 }}
            value={locationTag}
            onChange={e => setLocationTag(e.target.value)}
          >
            <option value="">Select destination…</option>
            {data.locations.map(l => <option key={l}>{l}</option>)}
          </select>
        </div>
      ) : (
        <>
          {/* Location tag — optional for non-Med-Transport tasks */}
          <div className="form-group">
            <label className="form-label">Location Tag (Optional)</label>
            <select
              className="form-input"
              style={{ fontSize: 13 }}
              value={locationTag}
              onChange={e => setLocationTag(e.target.value)}
            >
              <option value="">None</option>
              {data.locations.map(l => <option key={l}>{l}</option>)}
            </select>
          </div>

          {/* Time */}
          <div className="form-group">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
              <label className="form-label" style={{ marginBottom: 0 }}>Time (Optional)</label>
              {isTimeSet && (
                <button
                  type="button"
                  style={{ fontSize: 11, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, padding: 0 }}
                  onClick={clearTime}
                >
                  <X size={10} /> No Time
                </button>
              )}
            </div>
            {!isTimeSet && (
              <div style={{ fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic', paddingBottom: 6 }}>
                All Shift — No Set Time
              </div>
            )}
            <TimeRangePicker
              key={pickerKey}
              defaultStart={taskTime.start}
              defaultEnd={taskTime.end}
              defaultEndIsClose={taskTime.endIsClose}
              onChange={(s, e, eic) => setTaskTime({ start: s, end: e, endIsClose: eic })}
            />
          </div>
        </>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <button
          className="btn btn-primary"
          style={{ minHeight: 32, fontSize: 12 }}
          onClick={handleSubmit}
          disabled={!effectiveLabel.trim() || !!timeError || (isMedTransport && !locationTag)}
        >{initialTask ? 'Save' : 'Add'}</button>
        <button
          className="btn"
          style={{ minHeight: 32, fontSize: 12 }}
          onClick={onCancel}
        >Cancel</button>
      </div>
    </div>
  );
}

// ─── Additional Tasks Panel ───────────────────────────────────────────────────
export default function AdditionalTasks({ onPersonClick }) {
  const { data, isAdmin, removeTask, addTask, updateTask, effectiveAdditionalTasks } = useApp();
  const [addingDay, setAddingDay] = useState(null);
  const [editingTask, setEditingTask] = useState(null);

  const handleAdd = (task) => {
    addTask(task);
    setAddingDay(null);
  };

  const handleUpdate = (task) => {
    updateTask(task.id, task);
    setEditingTask(null);
  };

  return (
    <div data-tour="additional-tasks" style={{ padding: '0 16px 16px', flexShrink: 0 }}>
      <div style={{ minWidth: 1000 }}>
        <div className="tasks-section-header" style={{ marginBottom: 8 }}>Additional Tasks</div>
        <div className="tasks-grid">
          {DAYS.map(day => {
            const dayTasks = (effectiveAdditionalTasks ?? []).filter(t => t.day === day);
            return (
              <div key={day} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {dayTasks.length > 0 && (
                  <div className="task-card">
                    {dayTasks.map(task => (
                      editingTask?.id === task.id ? (
                        <AddTaskForm
                          key={task.id}
                          day={day}
                          initialTask={task}
                          onSubmit={handleUpdate}
                          onCancel={() => setEditingTask(null)}
                        />
                      ) : (
                        <TaskSlotRow
                          key={task.id}
                          task={task}
                          onPersonClick={onPersonClick}
                          onEdit={() => { if (!task._isResearch) { setAddingDay(null); setEditingTask(task); } }}
                        />
                      )
                    ))}
                  </div>
                )}
                {isAdmin && (
                  addingDay === day ? (
                    <AddTaskForm
                      day={day}
                      onSubmit={handleAdd}
                      onCancel={() => setAddingDay(null)}
                    />
                  ) : (
                    <button
                      className="btn"
                      style={{ minHeight: 32, fontSize: 12, width: '100%' }}
                      onClick={() => { setEditingTask(null); setAddingDay(day); }}
                    >
                      <Plus size={13} /> Add Task
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
