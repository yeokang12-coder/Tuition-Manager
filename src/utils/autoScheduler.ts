import { DayAvailability, ScheduleRequirement, TimetableSlot } from '../types';

export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 周一 -> 周日

export const DAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  0: '周日',
};

export const DAY_FULL_LABELS: Record<number, string> = {
  1: '星期一',
  2: '星期二',
  3: '星期三',
  4: '星期四',
  5: '星期五',
  6: '星期六',
  0: '星期日',
};

export const SLOT_COLORS = [
  '#4f46e5', // indigo
  '#0284c7', // sky
  '#059669', // emerald
  '#d97706', // amber
  '#e11d48', // rose
  '#7c3aed', // violet
  '#0891b2', // cyan
  '#ea580c', // orange
];

export const DEFAULT_AVAILABILITY: DayAvailability[] = [
  { day_of_week: 1, enabled: true, start_time: '14:00', end_time: '21:00' },
  { day_of_week: 2, enabled: true, start_time: '14:00', end_time: '21:00' },
  { day_of_week: 3, enabled: true, start_time: '14:00', end_time: '21:00' },
  { day_of_week: 4, enabled: true, start_time: '14:00', end_time: '21:00' },
  { day_of_week: 5, enabled: true, start_time: '14:00', end_time: '21:00' },
  { day_of_week: 6, enabled: true, start_time: '09:00', end_time: '15:00' },
  { day_of_week: 0, enabled: false, start_time: '09:00', end_time: '15:00' },
];

export function timeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function minutesToTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function makeSlotId(): string {
  return `slot_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface ConflictCheckResult {
  hasConflict: boolean;
  reason?: string;
}

/**
 * Checks whether placing a candidate slot conflicts with existing slots
 * (both teacher overlap with buffer and student overlap).
 */
export function checkSlotConflict(
  candidate: {
    id?: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    student_ids: number[];
  },
  existingSlots: TimetableSlot[],
  bufferMinutes: number
): ConflictCheckResult {
  const cStart = timeToMinutes(candidate.start_time);
  const cEnd = timeToMinutes(candidate.end_time);

  if (cEnd <= cStart) {
    return { hasConflict: true, reason: '结束时间必须晚于开始时间' };
  }

  for (const s of existingSlots) {
    if (candidate.id && s.id === candidate.id) continue;
    if (s.day_of_week !== candidate.day_of_week) continue;

    const sStart = timeToMinutes(s.start_time);
    const sEnd = timeToMinutes(s.end_time);

    // Teacher overlap (with buffer between sessions)
    const overlapsWithBuffer = cStart < sEnd + bufferMinutes && cEnd + bufferMinutes > sStart;
    if (overlapsWithBuffer) {
      const strictOverlap = cStart < sEnd && cEnd > sStart;
      if (strictOverlap) {
        return {
          hasConflict: true,
          reason: `时间与【${s.title} (${s.start_time}-${s.end_time})】冲突`,
        };
      }
      return {
        hasConflict: true,
        reason: `与【${s.title} (${s.start_time}-${s.end_time})】间隔不足 ${bufferMinutes} 分钟`,
      };
    }
  }

  return { hasConflict: false };
}

function matchesPeriod(startMin: number, endMin: number, period: ScheduleRequirement['preferred_period']): boolean {
  if (period === 'any') return true;
  if (period === 'morning') return startMin < 12 * 60 && endMin <= 13 * 60;
  if (period === 'afternoon') return startMin >= 12 * 60 && startMin < 18 * 60;
  if (period === 'evening') return startMin >= 17 * 60;
  return true;
}

export interface UnscheduledItem {
  request_id: string;
  title: string;
  subject: string;
  kind: 'one_on_one' | 'group';
  missing_count: number;
  reason: string;
}

export interface AutoScheduleResult {
  slots: TimetableSlot[];
  unscheduled: UnscheduledItem[];
}

/**
 * Smart greedy scheduler with constraint ordering and balanced day spacing.
 * Preserves all locked slots and schedules remaining sessions inside teacher availability.
 */
export function runAutoSchedule(
  availability: DayAvailability[],
  requests: ScheduleRequirement[],
  existingSlots: TimetableSlot[],
  bufferMinutes: number
): AutoScheduleResult {
  const lockedSlots = existingSlots.filter(s => s.locked);
  const placedSlots: TimetableSlot[] = [...lockedSlots];
  const unscheduled: UnscheduledItem[] = [];

  const availMap = new Map<number, DayAvailability>();
  for (const a of availability) {
    availMap.set(a.day_of_week, a);
  }

  // Count how many sessions of each request are already locked
  const lockedCountByReq = new Map<string, number>();
  for (const s of lockedSlots) {
    lockedCountByReq.set(s.request_id, (lockedCountByReq.get(s.request_id) || 0) + 1);
  }

  // Sort requests: most constrained first
  const sortedRequests = [...requests].sort((a, b) => {
    // 1. Group classes first (more students = harder)
    if (a.kind !== b.kind) return a.kind === 'group' ? -1 : 1;
    // 2. Fewer preferred days first
    const aDays = a.preferred_days.length > 0 ? a.preferred_days.length : 7;
    const bDays = b.preferred_days.length > 0 ? b.preferred_days.length : 7;
    if (aDays !== bDays) return aDays - bDays;
    // 3. Specific period preference first
    const aSpec = a.preferred_period !== 'any' ? 0 : 1;
    const bSpec = b.preferred_period !== 'any' ? 0 : 1;
    if (aSpec !== bSpec) return aSpec - bSpec;
    // 4. Longer duration first
    if (a.duration_hours !== b.duration_hours) return b.duration_hours - a.duration_hours;
    // 5. More sessions per week first
    return b.sessions_per_week - a.sessions_per_week;
  });

  // Track minutes scheduled per day to balance teacher workload
  const dayMinutesUsed = new Map<number, number>();
  for (const d of DAY_ORDER) dayMinutesUsed.set(d, 0);
  for (const s of placedSlots) {
    dayMinutesUsed.set(
      s.day_of_week,
      (dayMinutesUsed.get(s.day_of_week) || 0) + Math.round(s.duration_hours * 60)
    );
  }

  const getDayIndex = (d: number) => DAY_ORDER.indexOf(d);

  for (const req of sortedRequests) {
    const alreadyLocked = lockedCountByReq.get(req.id) || 0;
    const needed = Math.max(0, req.sessions_per_week - alreadyLocked);
    if (needed === 0) continue;

    const durationMin = Math.round(req.duration_hours * 60);
    const preferredSet = new Set(req.preferred_days);
    let placedForReq = 0;

    for (let i = 0; i < needed; i++) {
      // Days already used by this same request (to spread across different days)
      const reqDays = placedSlots
        .filter(s => s.request_id === req.id)
        .map(s => s.day_of_week);
      const reqDayIndices = reqDays.map(getDayIndex);

      // Days already used by any student in this request (to avoid overloading one student on one day)
      const studentDayCount = new Map<number, number>();
      for (const s of placedSlots) {
        if (s.student_ids.some(id => req.student_ids.includes(id))) {
          studentDayCount.set(s.day_of_week, (studentDayCount.get(s.day_of_week) || 0) + 1);
        }
      }

      let bestCandidate: {
        day: number;
        startMin: number;
        endMin: number;
        score: number;
      } | null = null;

      for (const day of DAY_ORDER) {
        const avail = availMap.get(day);
        if (!avail || !avail.enabled) continue;

        const winStart = timeToMinutes(avail.start_time);
        const winEnd = timeToMinutes(avail.end_time);
        if (winEnd - winStart < durationMin) continue;

        const isPreferredDay = preferredSet.size === 0 || preferredSet.has(day);
        const dayIdx = getDayIndex(day);

        // Compute day spacing score
        const alreadySameReqDay = reqDays.includes(day);
        let minGap = 7;
        for (const rIdx of reqDayIndices) {
          const dist = Math.abs(dayIdx - rIdx);
          if (dist < minGap) minGap = dist;
        }

        const dayLoad = dayMinutesUsed.get(day) || 0;
        const stSameDay = studentDayCount.get(day) || 0;

        // Scan start times in 30-minute increments
        for (let startMin = winStart; startMin + durationMin <= winEnd; startMin += 30) {
          const endMin = startMin + durationMin;

          const conflict = checkSlotConflict(
            {
              day_of_week: day,
              start_time: minutesToTime(startMin),
              end_time: minutesToTime(endMin),
              student_ids: req.student_ids,
            },
            placedSlots,
            bufferMinutes
          );
          if (conflict.hasConflict) continue;

          // Score: lower is better
          let score = 0;

          // Strongly prefer preferred days
          if (!isPreferredDay) score += 10000;

          // Strongly prefer different days for multiple sessions of same request
          if (alreadySameReqDay) score += 5000;

          // Encourage spacing between sessions (prefer gap >= 2 days)
          if (reqDayIndices.length > 0 && !alreadySameReqDay) {
            if (minGap === 1) score += 400; // adjacent day penalty
            else if (minGap >= 2) score -= 50; // nice gap bonus
          }

          // Prefer matching time-of-day preference
          if (!matchesPeriod(startMin, endMin, req.preferred_period)) {
            score += 2000;
          }

          // Slightly avoid stacking multiple classes for the same student on one day
          score += stSameDay * 180;

          // Balance workload across teacher's days
          score += dayLoad * 0.6;

          // Gentle preference for clean packing / earlier available times within the day
          score += (startMin - winStart) * 0.05;

          if (!bestCandidate || score < bestCandidate.score) {
            bestCandidate = { day, startMin, endMin, score };
          }
        }
      }

      if (bestCandidate) {
        const newSlot: TimetableSlot = {
          id: makeSlotId(),
          request_id: req.id,
          kind: req.kind,
          title: req.title,
          subject: req.subject,
          student_ids: [...req.student_ids],
          day_of_week: bestCandidate.day,
          start_time: minutesToTime(bestCandidate.startMin),
          end_time: minutesToTime(bestCandidate.endMin),
          duration_hours: req.duration_hours,
          color: req.color,
          locked: false,
        };
        placedSlots.push(newSlot);
        dayMinutesUsed.set(
          bestCandidate.day,
          (dayMinutesUsed.get(bestCandidate.day) || 0) + durationMin
        );
        placedForReq++;
      } else {
        break;
      }
    }

    if (placedForReq < needed) {
      unscheduled.push({
        request_id: req.id,
        title: req.title,
        subject: req.subject,
        kind: req.kind,
        missing_count: needed - placedForReq,
        reason: '可用时段已满或受课间缓冲限制',
      });
    }
  }

  return {
    slots: placedSlots.sort((a, b) => {
      const da = DAY_ORDER.indexOf(a.day_of_week);
      const db = DAY_ORDER.indexOf(b.day_of_week);
      if (da !== db) return da - db;
      return timeToMinutes(a.start_time) - timeToMinutes(b.start_time);
    }),
    unscheduled,
  };
}
