import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';
import { getSlotPersonId, getRenderedSlotEntries, getBoardClinics, slotEffectiveRange, rangesOverlap } from '../data/seed.js';

const TRIAGE_ROLES_KEYS = ['scanning','npCalls','phreesia','triageOverflow','npAttachments','lunch12Lunch','lunch12Coverage','lunch1Lunch','lunch1Coverage'];
const LONG_TO_SHORT = { Monday:'Mon', Tuesday:'Tue', Wednesday:'Wed', Thursday:'Thu', Friday:'Fri' };

/**
 * Detects people assigned to BOTH a triage role AND a clinic slot on the same day.
 * Returns array of { personName, day } (short day, e.g. 'Mon').
 */
export function detectCrossboardConflicts(triageData, clinics, people) {
  if (!triageData || !clinics || !people) return [];
  const boardClinics = getBoardClinics(clinics);
  const conflicts = [];

  // Build a set of clinic-assigned person IDs per short day
  const clinicByDay = {}; // { 'Mon': Set<personId>, ... }
  for (const clinic of boardClinics) {
    if (!clinic.open) continue;
    for (const [, slotVal] of getRenderedSlotEntries(clinic)) {
      const pid = getSlotPersonId(slotVal);
      if (!pid) continue;
      if (!clinicByDay[clinic.day]) clinicByDay[clinic.day] = new Set();
      clinicByDay[clinic.day].add(pid);
    }
  }

  // For each triage person, check if their clinic counterpart is also scheduled that day
  const triagePeople = people.filter(p => p.staffType === 'triage');
  const seen = new Set();

  for (const triagePerson of triagePeople) {
    // Find ALL clinic records for this person (tech + admin — any non-triage)
    const clinicCounterparts = people.filter(p =>
      p.id !== triagePerson.id &&
      p.name.trim().toLowerCase() === triagePerson.name.trim().toLowerCase() &&
      p.staffType !== 'triage'
    );
    if (clinicCounterparts.length === 0) continue;

    for (const [longDay, shortDay] of Object.entries(LONG_TO_SHORT)) {
      const dayData = triageData[longDay] ?? {};
      const hasTriageAssignment = TRIAGE_ROLES_KEYS.some(key =>
        (dayData[key] ?? []).some(n => n.toLowerCase() === triagePerson.name.trim().toLowerCase())
      );
      if (!hasTriageAssignment) continue;
      const dayClinicSet = clinicByDay[shortDay] ?? new Set();
      if (!clinicCounterparts.some(cp => dayClinicSet.has(cp.id))) continue;

      const key = `${triagePerson.name}:${shortDay}`;
      if (seen.has(key)) continue;
      seen.add(key);
      conflicts.push({ personName: triagePerson.name, day: shortDay });
    }
  }
  return conflicts;
}

export function detectConflicts(clinics, people) {
  // Returns array of { personId, personName, day, clinicA, clinicB }
  // Uses time-range overlap (same logic as popover eligibility and solver):
  //   - OBS + anything else same day = conflict regardless of time
  //   - Two non-OBS assignments = conflict only if their effective time ranges overlap
  //   - Two non-OBS assignments that don't overlap (split-day) = NOT a conflict
  const conflicts = [];
  const boardClinics = getBoardClinics(clinics);

  for (const person of people) {
    // Collect { clinic, slotType } per day — need slot to compute effective range
    const byDay = {};
    for (const clinic of boardClinics) {
      if (!clinic.open) continue;
      for (const [slotType, slotVal] of getRenderedSlotEntries(clinic)) {
        if (getSlotPersonId(slotVal) === person.id) {
          if (!byDay[clinic.day]) byDay[clinic.day] = [];
          byDay[clinic.day].push({ clinic, slotType });
        }
      }
    }

    for (const [day, entries] of Object.entries(byDay)) {
      if (entries.length <= 1) continue;

      // All slot types (including OBS) conflict only if their effective time ranges overlap.
      // Split-day assignments with non-overlapping times are legal across all clinic types.
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          const a = entries[i];
          const b = entries[j];
          if (rangesOverlap(slotEffectiveRange(a.slotType, a.clinic), slotEffectiveRange(b.slotType, b.clinic))) {
            conflicts.push({ personId: person.id, personName: person.name, day, clinicA: a.clinic, clinicB: b.clinic });
          }
        }
      }
    }
  }
  return conflicts;
}

export function getConflictPersonDays(clinics, people) {
  // Returns Set of 'personId:day' for fast lookup
  const set = new Set();
  const conflicts = detectConflicts(clinics, people);
  for (const c of conflicts) set.add(`${c.personId}:${c.day}`);
  return set;
}

export default function ConflictBanner() {
  const { data, triageData } = useApp();
  const [dismissed, setDismissed] = useState([]);

  const clinicConflicts = detectConflicts(data.clinics, data.people)
    .filter(c => !dismissed.includes(`${c.personId}:${c.day}:${c.clinicA.id}:${c.clinicB.id}`));

  const crossConflicts = detectCrossboardConflicts(triageData, data.clinics, data.people)
    .filter(c => !dismissed.includes(`cross:${c.personName}:${c.day}`));

  if (clinicConflicts.length === 0 && crossConflicts.length === 0) return null;

  return (
    <div style={{ flexShrink: 0 }}>
      {clinicConflicts.map(c => {
        const key = `${c.personId}:${c.day}:${c.clinicA.id}:${c.clinicB.id}`;
        return (
          <div key={key} className="conflict-banner">
            <AlertTriangle size={15} color="var(--red)" style={{ flexShrink: 0 }} />
            <span className="conflict-banner-text">
              <strong>{c.personName}</strong> Is Double-Booked On {c.day} —{' '}
              {c.clinicA.provider} @ {c.clinicA.location} and {c.clinicB.provider} @ {c.clinicB.location}
            </span>
            <button
              className="btn btn-icon"
              style={{ minHeight: 28, padding: 4, color: 'var(--red)' }}
              onClick={() => setDismissed(d => [...d, key])}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
      {crossConflicts.map(c => {
        const key = `cross:${c.personName}:${c.day}`;
        return (
          <div key={key} className="conflict-banner">
            <AlertTriangle size={15} color="var(--red)" style={{ flexShrink: 0 }} />
            <span className="conflict-banner-text">
              <strong>{c.personName}</strong> Is Scheduled On Both Triage And Clinic Floor On {c.day} — Remove One
            </span>
            <button
              className="btn btn-icon"
              style={{ minHeight: 28, padding: 4, color: 'var(--red)' }}
              onClick={() => setDismissed(d => [...d, key])}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
