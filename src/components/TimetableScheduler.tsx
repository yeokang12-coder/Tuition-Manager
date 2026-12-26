import React, { useState, useEffect, useMemo, useRef } from 'react';
import { toPng, toBlob } from 'html-to-image';
import {
  CalendarClock,
  Sparkles,
  Plus,
  Trash2,
  Download,
  Copy,
  Check,
  Lock,
  Unlock,
  Users,
  User,
  Clock,
  AlertTriangle,
  Save,
  RefreshCw,
  Edit2,
  X,
  ArrowRight,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Student,
  TutorProfile,
  DayAvailability,
  ScheduleRequirement,
  TimetableSlot,
} from '../types';
import { api } from '../api/client';
import {
  DAY_ORDER,
  DAY_LABELS,
  DAY_FULL_LABELS,
  SLOT_COLORS,
  DEFAULT_AVAILABILITY,
  timeToMinutes,
  minutesToTime,
  makeRequestId,
  runAutoSchedule,
  checkSlotConflict,
  syncTimetableWithStudents,
  UnscheduledItem,
} from '../utils/autoScheduler';

interface TimetableSchedulerProps {
  students: Student[];
  tutorProfile: TutorProfile;
  onRefreshStudents: () => void;
}

type SubView = 'setup' | 'teacher' | 'student';

const PERIOD_LABELS: Record<ScheduleRequirement['preferred_period'], string> = {
  any: '不限时段',
  morning: '上午 (12:00前)',
  afternoon: '下午 (12:00-18:00)',
  evening: '晚上 (17:00后)',
};

const DURATION_OPTIONS = [0.5, 1, 1.5, 2, 2.5, 3];

export const TimetableScheduler: React.FC<TimetableSchedulerProps> = ({
  students,
  tutorProfile,
  onRefreshStudents,
}) => {
  const [subView, setSubView] = useState<SubView>('teacher');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  // Core config state
  const [availability, setAvailability] = useState<DayAvailability[]>(DEFAULT_AVAILABILITY);
  const [bufferMinutes, setBufferMinutes] = useState<number>(0);
  const [requests, setRequests] = useState<ScheduleRequirement[]>([]);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [unscheduled, setUnscheduled] = useState<UnscheduledItem[]>([]);

  // Student view state
  const [selectedStudentId, setSelectedStudentId] = useState<number | ''>('');
  const [studentNote, setStudentNote] = useState<string>('如需调课请提前 24 小时联系老师。');
  const [showGroupBadge, setShowGroupBadge] = useState<boolean>(true);
  const [showTeacherContact, setShowTeacherContact] = useState<boolean>(true);

  // Export state
  const teacherGridRef = useRef<HTMLDivElement>(null);
  const studentGridRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);

  // Add/Edit request modal
  const [isReqModalOpen, setIsReqModalOpen] = useState(false);
  const [editingReqId, setEditingReqId] = useState<string | null>(null);
  const [reqKind, setReqKind] = useState<'one_on_one' | 'group'>('one_on_one');
  const [reqTitle, setReqTitle] = useState('');
  const [reqSubject, setReqSubject] = useState('数学');
  const [reqStudentIds, setReqStudentIds] = useState<number[]>([]);
  const [reqSessionsPerWeek, setReqSessionsPerWeek] = useState<number>(1);
  const [reqDuration, setReqDuration] = useState<number>(1.5);
  const [reqPreferredDays, setReqPreferredDays] = useState<number[]>([]);
  const [reqPreferredPeriod, setReqPreferredPeriod] = useState<ScheduleRequirement['preferred_period']>('any');
  const [reqColor, setReqColor] = useState<string>(SLOT_COLORS[0]);

  // Edit slot modal
  const [editingSlot, setEditingSlot] = useState<TimetableSlot | null>(null);
  const [slotDay, setSlotDay] = useState<number>(1);
  const [slotStart, setSlotStart] = useState<string>('14:00');
  const [slotEnd, setSlotEnd] = useState<string>('15:30');
  const [slotLocked, setSlotLocked] = useState<boolean>(false);

  const studentMap = useMemo(() => new Map(students.map(s => [s.id, s])), [students]);

  const showToast = (msg: string) => {
    setSaveToast(msg);
    setTimeout(() => setSaveToast(null), 2800);
  };

  const studentsSyncKey = useMemo(
    () =>
      students
        .map(s => {
          const ws = (s.weekly_schedules || [])
            .map(w => `${w.day_of_week}-${w.start_time}-${w.end_time}-${w.subject}`)
            .sort()
            .join(',');
          return `${s.id}:${s.name}:${s.subjects}:${ws}`;
        })
        .join('|'),
    [students]
  );

  // Load saved config from Firestore and auto-sync with Student Management
  useEffect(() => {
    const loadConfig = async () => {
      try {
        setLoading(true);
        const cfg = await api.getTimetableConfig();
        const baseAvail =
          cfg?.availability && cfg.availability.length === 7
            ? cfg.availability
            : DEFAULT_AVAILABILITY;
        const baseBuffer = cfg?.buffer_minutes || 0;
        const baseReqs = cfg?.requests || [];
        const baseSlots = cfg?.slots || [];

        const synced = syncTimetableWithStudents(students, baseReqs, baseSlots, false);

        setAvailability(baseAvail);
        setBufferMinutes(baseBuffer);
        setRequests(synced.requests);
        setSlots(synced.slots);

        if (synced.changed && students.length > 0) {
          await api.saveTimetableConfig({
            availability: baseAvail,
            buffer_minutes: baseBuffer,
            requests: synced.requests,
            slots: synced.slots,
          });
          if (synced.updatedStudents > 0) {
            showToast(
              `已自动更新 ${synced.updatedStudents} 位学生的固定上课时间`
            );
          } else if (synced.importedSlots > 0) {
            showToast(
              `已自动同步 ${synced.addedStudents} 位学生及 ${synced.importedSlots} 节固定上课时间`
            );
          } else if (synced.addedStudents > 0) {
            showToast(`已自动同步 ${synced.addedStudents} 位新学生到排课需求`);
          }
        }
      } catch (err) {
        console.error('Error loading timetable config:', err);
      } finally {
        setLoading(false);
      }
    };
    loadConfig();
  }, [studentsSyncKey]);

  // Default selected student
  useEffect(() => {
    if (!selectedStudentId && students.length > 0) {
      setSelectedStudentId(students[0].id);
    }
  }, [students, selectedStudentId]);

  const handleSave = async (
    override?: Partial<{
      availability: DayAvailability[];
      bufferMinutes: number;
      requests: ScheduleRequirement[];
      slots: TimetableSlot[];
    }>
  ) => {
    try {
      setSaving(true);
      const saved = await api.saveTimetableConfig({
        availability: override?.availability ?? availability,
        buffer_minutes: override?.bufferMinutes ?? bufferMinutes,
        requests: override?.requests ?? requests,
        slots: override?.slots ?? slots,
      });
      if (saved._savedLocallyOnly) {
        showToast('已保存到本机（云端权限已过期，请更新 Firestore 规则）');
      } else {
        showToast('已保存排课数据');
      }
    } catch (err: any) {
      alert(`保存失败: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // Force pull latest students & fixed weekly_schedules from Student Management
  const handleImportFromStudents = async () => {
    if (students.length === 0) {
      alert('当前没有学生，请先在「学生管理」中添加学生。');
      return;
    }

    const confirmed = window.confirm(
      '将从「学生管理」重新同步所有学生资料和每周固定上课时间（一对一课程将更新为学生档案里的最新时间，多人小班课保留不变）。\n\n确定继续吗？'
    );
    if (!confirmed) return;

    const synced = syncTimetableWithStudents(students, requests, slots, true);
    setRequests(synced.requests);
    setSlots(synced.slots);
    await handleSave({ requests: synced.requests, slots: synced.slots });
    showToast(
      `已同步 ${students.length} 位学生，导入 ${synced.importedSlots} 节固定上课时间（已锁定）`
    );
  };

  // Run smart auto-schedule
  const handleAutoSchedule = async () => {
    if (requests.length === 0) {
      alert('请先添加课程需求（或点击「从现有学生导入」）。');
      setSubView('setup');
      return;
    }
    const enabledDays = availability.filter(a => a.enabled);
    if (enabledDays.length === 0) {
      alert('请至少开启一天的可用排课时间。');
      setSubView('setup');
      return;
    }

    const result = runAutoSchedule(availability, requests, slots, bufferMinutes);
    setSlots(result.slots);
    setUnscheduled(result.unscheduled);
    setSubView('teacher');
    await handleSave({ slots: result.slots });
    if (result.unscheduled.length === 0) {
      showToast(`自动排课完成，共安排 ${result.slots.length} 节课`);
    } else {
      showToast(`已排 ${result.slots.length} 节，有 ${result.unscheduled.length} 项未能排满`);
    }
  };

  // Sync generated timetable back to students' weekly_schedules
  const handleSyncToStudents = async () => {
    if (slots.length === 0) {
      alert('请先生成课表后再同步。');
      return;
    }
    const confirmed = window.confirm(
      '确定要将当前排课结果同步到对应学生的「每周固定上课时间」吗？\n\n这将更新参与排课学生的固定周课表，方便在「课表与打卡」中一键生成整月课程。'
    );
    if (!confirmed) return;

    try {
      setSyncing(true);
      const slotsByStudent = new Map<number, TimetableSlot[]>();
      for (const slot of slots) {
        for (const sid of slot.student_ids) {
          if (!slotsByStudent.has(sid)) slotsByStudent.set(sid, []);
          slotsByStudent.get(sid)!.push(slot);
        }
      }

      let updatedCount = 0;
      for (const [sid, stSlots] of slotsByStudent.entries()) {
        const st = studentMap.get(sid);
        if (!st) continue;
        const weeklySchedules = stSlots.map(s => ({
          day_of_week: s.day_of_week,
          start_time: s.start_time,
          end_time: s.end_time,
          duration_hours: s.duration_hours,
          subject: s.kind === 'group' ? `${s.subject} (${s.title})` : s.subject,
          rate: st.default_rate,
        }));
        await api.updateStudent(sid, { weekly_schedules: weeklySchedules });
        updatedCount++;
      }

      onRefreshStudents();
      showToast(`已成功同步 ${updatedCount} 位学生的固定上课时间`);
    } catch (err: any) {
      alert(`同步失败: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  };

  // Availability editing helpers
  const updateDayAvail = (day: number, patch: Partial<DayAvailability>) => {
    setAvailability(prev =>
      prev.map(a => (a.day_of_week === day ? { ...a, ...patch } : a))
    );
  };

  const resetDefaultAvailability = () => {
    setAvailability(DEFAULT_AVAILABILITY);
    showToast('已恢复默认时段（周一至五 14:00-21:00，周六 09:00-15:00）');
  };

  // Request modal helpers
  const openAddReqModal = (kind: 'one_on_one' | 'group' = 'one_on_one') => {
    setEditingReqId(null);
    setReqKind(kind);
    setReqTitle('');
    setReqSubject('数学');
    setReqStudentIds(kind === 'one_on_one' && students[0] ? [students[0].id] : []);
    setReqSessionsPerWeek(1);
    setReqDuration(1.5);
    setReqPreferredDays([]);
    setReqPreferredPeriod('any');
    setReqColor(SLOT_COLORS[requests.length % SLOT_COLORS.length]);
    setIsReqModalOpen(true);
  };

  const openEditReqModal = (req: ScheduleRequirement) => {
    setEditingReqId(req.id);
    setReqKind(req.kind);
    setReqTitle(req.title);
    setReqSubject(req.subject);
    setReqStudentIds([...req.student_ids]);
    setReqSessionsPerWeek(req.sessions_per_week);
    setReqDuration(req.duration_hours);
    setReqPreferredDays([...req.preferred_days]);
    setReqPreferredPeriod(req.preferred_period);
    setReqColor(req.color);
    setIsReqModalOpen(true);
  };

  const toggleReqStudent = (sid: number) => {
    if (reqKind === 'one_on_one') {
      setReqStudentIds([sid]);
      const st = studentMap.get(sid);
      if (st) setReqTitle(st.name);
    } else {
      setReqStudentIds(prev =>
        prev.includes(sid) ? prev.filter(id => id !== sid) : [...prev, sid]
      );
    }
  };

  const toggleReqDay = (day: number) => {
    setReqPreferredDays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
    );
  };

  const handleSaveReq = (e: React.FormEvent) => {
    e.preventDefault();
    if (reqStudentIds.length === 0) {
      alert('请至少选择一位学生');
      return;
    }
    const finalTitle =
      reqKind === 'one_on_one'
        ? studentMap.get(reqStudentIds[0])?.name || reqTitle.trim() || '学生'
        : reqTitle.trim() || `${reqSubject.trim() || '补习'}小班`;

    const payload: ScheduleRequirement = {
      id: editingReqId || makeRequestId(),
      kind: reqKind,
      title: finalTitle,
      subject: reqSubject.trim() || '补习',
      student_ids: reqStudentIds,
      sessions_per_week: Math.max(1, Math.min(6, Number(reqSessionsPerWeek) || 1)),
      duration_hours: Number(reqDuration) || 1.5,
      preferred_days: reqPreferredDays,
      preferred_period: reqPreferredPeriod,
      color: reqColor,
    };

    const next = editingReqId
      ? requests.map(r => (r.id === editingReqId ? payload : r))
      : [...requests, payload];
    setRequests(next);
    setIsReqModalOpen(false);
    showToast(editingReqId ? '已更新课程需求' : '已添加课程需求');
  };

  const handleDeleteReq = (id: string) => {
    setRequests(prev => prev.filter(r => r.id !== id));
    setSlots(prev => prev.filter(s => s.request_id !== id));
  };

  // Slot edit modal
  const openSlotEdit = (slot: TimetableSlot) => {
    setEditingSlot(slot);
    setSlotDay(slot.day_of_week);
    setSlotStart(slot.start_time);
    setSlotEnd(slot.end_time);
    setSlotLocked(!!slot.locked);
  };

  const slotEditConflict = useMemo(() => {
    if (!editingSlot) return { hasConflict: false };
    return checkSlotConflict(
      {
        id: editingSlot.id,
        day_of_week: slotDay,
        start_time: slotStart,
        end_time: slotEnd,
        student_ids: editingSlot.student_ids,
      },
      slots,
      bufferMinutes
    );
  }, [editingSlot, slotDay, slotStart, slotEnd, slots, bufferMinutes]);

  const syncSingleStudentFromSlots = async (studentId: number, allSlots: TimetableSlot[]) => {
    const st = studentMap.get(studentId);
    if (!st) return;
    const stSlots = allSlots.filter(
      s => s.kind === 'one_on_one' && s.student_ids.includes(studentId)
    );
    const weeklySchedules = stSlots.map(s => ({
      day_of_week: s.day_of_week,
      start_time: s.start_time,
      end_time: s.end_time,
      duration_hours: s.duration_hours,
      subject: s.subject,
      rate: st.default_rate,
    }));
    try {
      await api.updateStudent(studentId, { weekly_schedules: weeklySchedules });
      onRefreshStudents();
    } catch (err) {
      console.warn('Failed to auto-sync slot change back to student:', err);
    }
  };

  const handleSaveSlotEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSlot) return;
    if (slotEditConflict.hasConflict) {
      alert(`无法保存：${slotEditConflict.reason}`);
      return;
    }
    const dur = Math.round(((timeToMinutes(slotEnd) - timeToMinutes(slotStart)) / 60) * 100) / 100;
    const next = slots.map(s =>
      s.id === editingSlot.id
        ? {
            ...s,
            day_of_week: slotDay,
            start_time: slotStart,
            end_time: slotEnd,
            duration_hours: dur,
            locked: slotLocked,
          }
        : s
    );
    setSlots(next);
    setEditingSlot(null);
    await handleSave({ slots: next });
    if (editingSlot.kind === 'one_on_one' && editingSlot.student_ids[0]) {
      await syncSingleStudentFromSlots(editingSlot.student_ids[0], next);
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    const target = slots.find(s => s.id === slotId);
    const next = slots.filter(s => s.id !== slotId);
    setSlots(next);
    setEditingSlot(null);
    await handleSave({ slots: next });
    if (target?.kind === 'one_on_one' && target.student_ids[0]) {
      await syncSingleStudentFromSlots(target.student_ids[0], next);
    }
  };

  // Export PNG / Copy Image
  const handleDownloadPng = async (ref: React.RefObject<HTMLDivElement | null>, filename: string) => {
    if (!ref.current) return;
    try {
      setExporting(true);
      const dataUrl = await toPng(ref.current, {
        cacheBust: true,
        pixelRatio: 2.5,
        backgroundColor: '#ffffff',
      });
      const link = document.createElement('a');
      link.download = filename;
      link.href = dataUrl;
      link.click();
      showToast('已下载高清课表图片');
    } catch (err: any) {
      alert(`导出失败: ${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  const handleCopyPng = async (ref: React.RefObject<HTMLDivElement | null>) => {
    if (!ref.current) return;
    try {
      setExporting(true);
      const blob = await toBlob(ref.current, {
        cacheBust: true,
        pixelRatio: 2.5,
        backgroundColor: '#ffffff',
      });
      if (!blob) throw new Error('生成图片失败');
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob }),
      ]);
      setCopiedImg(true);
      showToast('图片已复制，可直接粘贴到 WhatsApp 发送！');
      setTimeout(() => setCopiedImg(false), 2500);
    } catch (err: any) {
      alert(`复制失败（请尝试使用「下载 PNG」）：${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  // Derived timetable geometry
  const availMap = useMemo(
    () => new Map(availability.map(a => [a.day_of_week, a])),
    [availability]
  );

  const totalWeeklyHours = useMemo(
    () => Math.round(slots.reduce((sum, s) => sum + s.duration_hours, 0) * 10) / 10,
    [slots]
  );

  const studentSlots = useMemo(() => {
    if (!selectedStudentId) return [];
    return slots.filter(s => s.student_ids.includes(Number(selectedStudentId)));
  }, [slots, selectedStudentId]);

  const studentWeeklyHours = useMemo(
    () => Math.round(studentSlots.reduce((sum, s) => sum + s.duration_hours, 0) * 10) / 10,
    [studentSlots]
  );

  const selectedStudent = selectedStudentId ? studentMap.get(Number(selectedStudentId)) : undefined;

  // Compute grid hour bounds dynamically
  const getGridBounds = (targetSlots: TimetableSlot[]) => {
    let minM = 9 * 60;
    let maxM = 21 * 60;
    const enabled = availability.filter(a => a.enabled);
    if (enabled.length > 0) {
      minM = Math.min(...enabled.map(a => timeToMinutes(a.start_time)));
      maxM = Math.max(...enabled.map(a => timeToMinutes(a.end_time)));
    }
    if (targetSlots.length > 0) {
      minM = Math.min(minM, ...targetSlots.map(s => timeToMinutes(s.start_time)));
      maxM = Math.max(maxM, ...targetSlots.map(s => timeToMinutes(s.end_time)));
    }
    // Snap to full hours
    const startHour = Math.max(0, Math.floor(minM / 60));
    const endHour = Math.min(24, Math.ceil(maxM / 60));
    return {
      startHour,
      endHour: Math.max(startHour + 1, endHour),
    };
  };

  // Reusable Weekly School-Style Timetable Grid Renderer
  const renderWeeklyGrid = (
    displaySlots: TimetableSlot[],
    mode: 'teacher' | 'student'
  ) => {
    const { startHour, endHour } = getGridBounds(displaySlots);
    const totalHours = endHour - startHour;
    const hourHeight = 56; // px per hour
    const totalHeight = totalHours * hourHeight;
    const startMinBase = startHour * 60;
    const hours = Array.from({ length: totalHours }, (_, i) => startHour + i);

    return (
      <div className="min-w-[780px] w-full">
        {/* Day Header */}
        <div className="grid grid-cols-[64px_repeat(7,1fr)] border-b border-slate-200 bg-slate-50/80">
          <div className="py-2.5 px-2 text-center text-[11px] font-semibold text-slate-400 border-r border-slate-200">
            时间
          </div>
          {DAY_ORDER.map(day => {
            const avail = availMap.get(day);
            const isOff = !avail?.enabled;
            const daySlotsCount = displaySlots.filter(s => s.day_of_week === day).length;
            return (
              <div
                key={day}
                className={`py-2 px-1 text-center border-r last:border-r-0 border-slate-200 ${
                  isOff && mode === 'teacher' ? 'bg-slate-100/80 text-slate-400' : 'text-slate-800'
                }`}
              >
                <div className="text-xs sm:text-sm font-bold">{DAY_LABELS[day]}</div>
                <div className="text-[10px] text-slate-400 mt-0.5 leading-tight">
                  {mode === 'teacher' ? (
                    isOff ? (
                      '休息'
                    ) : (
                      `${avail!.start_time}-${avail!.end_time}`
                    )
                  ) : daySlotsCount > 0 ? (
                    <span className="text-indigo-600 font-medium">{daySlotsCount} 节课</span>
                  ) : (
                    '-'
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Grid Body */}
        <div
          className="grid grid-cols-[64px_repeat(7,1fr)] relative bg-white"
          style={{ height: totalHeight }}
        >
          {/* Left Time Column */}
          <div className="relative border-r border-slate-200 bg-slate-50/40">
            {hours.map((h, idx) => (
              <div
                key={h}
                className="absolute left-0 right-0 text-right pr-2 text-[11px] font-medium text-slate-400 -translate-y-2"
                style={{ top: idx * hourHeight + (idx === 0 ? 10 : 0) }}
              >
                {`${String(h).padStart(2, '0')}:00`}
              </div>
            ))}
          </div>

          {/* 7 Day Columns */}
          {DAY_ORDER.map(day => {
            const avail = availMap.get(day);
            const daySlots = displaySlots.filter(s => s.day_of_week === day);

            // Compute unavailable shade blocks for teacher view
            const availStartMin = avail?.enabled ? timeToMinutes(avail.start_time) : 0;
            const availEndMin = avail?.enabled ? timeToMinutes(avail.end_time) : 0;
            const topShadePx =
              mode === 'teacher' && avail?.enabled
                ? Math.max(0, ((availStartMin - startMinBase) / 60) * hourHeight)
                : 0;
            const bottomShadeTopPx =
              mode === 'teacher' && avail?.enabled
                ? Math.min(totalHeight, ((availEndMin - startMinBase) / 60) * hourHeight)
                : totalHeight;

            return (
              <div
                key={day}
                className="relative border-r last:border-r-0 border-slate-200"
              >
                {/* Hour grid lines */}
                {hours.map((h, idx) => (
                  <div
                    key={h}
                    className="absolute left-0 right-0 border-t border-slate-100 pointer-events-none"
                    style={{ top: idx * hourHeight }}
                  />
                ))}
                {/* Half-hour subtle lines */}
                {hours.map((h, idx) => (
                  <div
                    key={`${h}-half`}
                    className="absolute left-0 right-0 border-t border-dashed border-slate-100/80 pointer-events-none"
                    style={{ top: idx * hourHeight + hourHeight / 2 }}
                  />
                ))}

                {/* Teacher View: shaded unavailable hours */}
                {mode === 'teacher' && !avail?.enabled && (
                  <div
                    className="absolute inset-0 bg-slate-100/70 pointer-events-none flex items-center justify-center"
                    style={{
                      backgroundImage:
                        'repeating-linear-gradient(45deg, transparent, transparent 8px, rgba(148,163,184,0.08) 8px, rgba(148,163,184,0.08) 16px)',
                    }}
                  >
                    <span className="text-xs font-medium text-slate-300 tracking-widest rotate-[-12deg]">
                      休息日
                    </span>
                  </div>
                )}
                {mode === 'teacher' && avail?.enabled && topShadePx > 0 && (
                  <div
                    className="absolute left-0 right-0 top-0 bg-slate-100/75 pointer-events-none"
                    style={{ height: topShadePx }}
                  />
                )}
                {mode === 'teacher' && avail?.enabled && bottomShadeTopPx < totalHeight && (
                  <div
                    className="absolute left-0 right-0 bottom-0 bg-slate-100/75 pointer-events-none"
                    style={{ top: bottomShadeTopPx }}
                  />
                )}

                {/* Scheduled Slots */}
                {daySlots.map(slot => {
                  const sMin = timeToMinutes(slot.start_time);
                  const eMin = timeToMinutes(slot.end_time);
                  const top = ((sMin - startMinBase) / 60) * hourHeight + 1;
                  const height = Math.max(28, ((eMin - sMin) / 60) * hourHeight - 2);
                  const memberNames = slot.student_ids
                    .map(id => studentMap.get(id)?.name || '')
                    .filter(Boolean);

                  return (
                    <div
                      key={slot.id}
                      onClick={() => mode === 'teacher' && openSlotEdit(slot)}
                      style={{
                        top,
                        height,
                        backgroundColor: `${slot.color}18`,
                        borderLeftColor: slot.color,
                        borderColor: `${slot.color}40`,
                      }}
                      className={`absolute left-1 right-1 rounded-lg border border-l-[3.5px] px-1.5 py-1 overflow-hidden flex flex-col justify-between transition-all ${
                        mode === 'teacher'
                          ? 'cursor-pointer hover:shadow-md hover:z-20'
                          : 'shadow-sm'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-1">
                          <span
                            className="text-[11px] font-bold leading-tight truncate"
                            style={{ color: slot.color }}
                          >
                            {slot.subject}
                          </span>
                          {mode === 'teacher' && slot.locked && (
                            <Lock className="w-3 h-3 shrink-0 text-amber-600" />
                          )}
                          {mode === 'student' && showGroupBadge && slot.kind === 'group' && (
                            <span
                              className="text-[9px] px-1 rounded font-semibold shrink-0"
                              style={{
                                backgroundColor: `${slot.color}22`,
                                color: slot.color,
                              }}
                            >
                              小班
                            </span>
                          )}
                        </div>

                        <div className="text-[10px] font-semibold text-slate-800 leading-tight truncate mt-0.5">
                          {mode === 'teacher'
                            ? slot.title
                            : slot.kind === 'group'
                              ? slot.title
                              : slot.subject}
                        </div>

                        {/* In teacher view for group class, show student names */}
                        {mode === 'teacher' && slot.kind === 'group' && height >= 56 && (
                          <div className="text-[9px] text-slate-500 truncate mt-0.5">
                            {memberNames.length > 0 ? memberNames.join('、') : `${slot.student_ids.length}人`}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <span className="text-[9.5px] font-medium text-slate-500 leading-none whitespace-nowrap">
                          {slot.start_time}-{slot.end_time}
                        </span>
                        {mode === 'teacher' && slot.kind === 'group' && (
                          <span
                            className="text-[9px] px-1 rounded font-semibold leading-tight"
                            style={{
                              backgroundColor: `${slot.color}22`,
                              color: slot.color,
                            }}
                          >
                            小班·{slot.student_ids.length}人
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-slate-400">
        <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mb-3" />
        <p className="text-sm font-medium">正在读取排课配置...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-20 lg:pb-6">
      {/* Toast Notification */}
      {saveToast && (
        <div className="fixed bottom-20 lg:bottom-6 right-4 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium flex items-center gap-2 animate-fade-in">
          <Check className="w-4 h-4 text-emerald-400" />
          <span>{saveToast}</span>
        </div>
      )}

      {/* Top Header & Actions */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-500 text-white flex items-center justify-center shadow-md shadow-indigo-100 shrink-0">
              <CalendarClock className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-900">
                智能排课与专属课表
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                支持一对一与多人小班自动排课 • 生成老师总表与学生独立单人课表
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold border border-indigo-100">
                  已排 {slots.length} 节
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold border border-emerald-100">
                  每周总计 {totalWeeklyHours} 小时
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium">
                  课程需求 {requests.length} 项
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleAutoSchedule}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-md shadow-indigo-100 transition-all"
            >
              <Sparkles className="w-4 h-4" />
              <span>一键智能排课</span>
            </button>
            <button
              onClick={() => handleSave()}
              disabled={saving}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-sm font-medium transition-all disabled:opacity-50"
            >
              <Save className="w-4 h-4 text-slate-500" />
              <span>{saving ? '保存中...' : '保存'}</span>
            </button>
            <button
              onClick={handleSyncToStudents}
              disabled={syncing || slots.length === 0}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-violet-50 hover:bg-violet-100 border border-violet-200 text-violet-700 text-sm font-semibold transition-all disabled:opacity-50"
              title="将排好的固定时间同步至各学生档案"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>同步到学生档案</span>
            </button>
          </div>
        </div>

        {/* Sub View Tabs */}
        <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl mt-4 w-fit border border-slate-200/70">
          <button
            onClick={() => setSubView('teacher')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all ${
              subView === 'teacher'
                ? 'bg-white text-indigo-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CalendarClock className="w-4 h-4" />
            <span>我的专属时间表</span>
          </button>
          <button
            onClick={() => setSubView('student')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all ${
              subView === 'student'
                ? 'bg-white text-indigo-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <User className="w-4 h-4" />
            <span>学生独立时间表</span>
          </button>
          <button
            onClick={() => setSubView('setup')}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all ${
              subView === 'setup'
                ? 'bg-white text-indigo-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>排课设置与需求</span>
            {requests.length > 0 && (
              <span className="ml-0.5 text-[10px] px-1.5 py-0.2 rounded-full bg-indigo-100 text-indigo-700">
                {requests.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Unscheduled Warning Banner */}
      {unscheduled.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="flex-1 text-sm">
            <div className="font-bold text-amber-900">
              有 {unscheduled.length} 项课程未能全部排入，请调整可用时段或减少每周波次：
            </div>
            <ul className="mt-1.5 space-y-1 text-amber-800 text-xs">
              {unscheduled.map(item => (
                <li key={item.request_id}>
                  • <strong>{item.title}</strong>（{item.subject}，{item.kind === 'group' ? '小班' : '一对一'}）缺少{' '}
                  <strong>{item.missing_count}</strong> 节 — {item.reason}
                </li>
              ))}
            </ul>
          </div>
          <button
            onClick={() => setUnscheduled([])}
            className="text-amber-500 hover:text-amber-700 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ============ SUB-VIEW 1: SETUP (Availability & Requests) ============ */}
      {subView === 'setup' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Teacher Availability */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm h-fit">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600" />
                  <span>老师可用排课时间</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  系统只会在开启的时段内自动安排课程
                </p>
              </div>
              <button
                onClick={resetDefaultAvailability}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-800"
              >
                恢复默认
              </button>
            </div>

            <div className="space-y-2">
              {DAY_ORDER.map(day => {
                const avail = availMap.get(day) || {
                  day_of_week: day,
                  enabled: false,
                  start_time: '14:00',
                  end_time: '21:00',
                };
                return (
                  <div
                    key={day}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border transition-all ${
                      avail.enabled
                        ? 'bg-indigo-50/40 border-indigo-100'
                        : 'bg-slate-50 border-slate-200 opacity-75'
                    }`}
                  >
                    <label className="flex items-center gap-2 cursor-pointer shrink-0 w-20">
                      <input
                        type="checkbox"
                        checked={avail.enabled}
                        onChange={e => updateDayAvail(day, { enabled: e.target.checked })}
                        className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300"
                      />
                      <span className="text-sm font-semibold text-slate-800">
                        {DAY_LABELS[day]}
                      </span>
                    </label>

                    {avail.enabled ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="time"
                          value={avail.start_time}
                          onChange={e => updateDayAvail(day, { start_time: e.target.value })}
                          className="px-2 py-1 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                        <span className="text-xs text-slate-400">至</span>
                        <input
                          type="time"
                          value={avail.end_time}
                          onChange={e => updateDayAvail(day, { end_time: e.target.value })}
                          className="px-2 py-1 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 font-medium">休息不排课</span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Buffer Time */}
            <div className="mt-4 pt-4 border-t border-slate-100">
              <label className="block text-xs font-semibold text-slate-700 mb-2">
                课间缓冲 / 休息时间（两节课之间最小间隔）
              </label>
              <div className="grid grid-cols-4 gap-2">
                {[0, 10, 15, 30].map(min => (
                  <button
                    key={min}
                    type="button"
                    onClick={() => setBufferMinutes(min)}
                    className={`py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                      bufferMinutes === min
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {min === 0 ? '无间隔' : `${min} 分钟`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right: Class Requirements */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Users className="w-4 h-4 text-indigo-600" />
                  <span>课程排课需求（一对一 &amp; 小班）</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  设定每位学生或小班每周上几次课、每次多久及偏好时段
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleImportFromStudents}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all"
                >
                  从学生档案同步
                </button>
                <button
                  onClick={() => openAddReqModal('one_on_one')}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-all"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>一对一</span>
                </button>
                <button
                  onClick={() => openAddReqModal('group')}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold transition-all"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>多人小班</span>
                </button>
              </div>
            </div>

            {requests.length === 0 ? (
              <div className="border-2 border-dashed border-slate-200 rounded-2xl py-14 px-4 text-center">
                <Users className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-600">还没有添加任何排课需求</p>
                <p className="text-xs text-slate-400 mt-1">
                  可以点击「从现有学生导入」，或手动添加一对一 / 多人小班课程。
                </p>
                <button
                  onClick={handleImportFromStudents}
                  className="mt-4 px-4 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <span>立即从学生名单导入</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {requests.map(req => {
                  const memberNames = req.student_ids
                    .map(id => studentMap.get(id)?.name)
                    .filter(Boolean);
                  const placedCount = slots.filter(s => s.request_id === req.id).length;

                  return (
                    <div
                      key={req.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 hover:border-indigo-200 bg-white transition-all"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className="w-2.5 h-10 rounded-full shrink-0 mt-0.5"
                          style={{ backgroundColor: req.color }}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-bold text-slate-900 truncate">
                              {req.title}
                            </span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                                req.kind === 'group'
                                  ? 'bg-violet-50 text-violet-700 border border-violet-100'
                                  : 'bg-sky-50 text-sky-700 border border-sky-100'
                              }`}
                            >
                              {req.kind === 'group'
                                ? `多人小班 · ${req.student_ids.length}人`
                                : '一对一'}
                            </span>
                            <span className="text-xs px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                              {req.subject}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-xs text-slate-500">
                            <span>
                              每周 <strong>{req.sessions_per_week}</strong> 次 ×{' '}
                              <strong>{req.duration_hours}h</strong>
                            </span>
                            <span>偏好: {PERIOD_LABELS[req.preferred_period]}</span>
                            {req.preferred_days.length > 0 && (
                              <span>
                                仅 {req.preferred_days.map(d => DAY_LABELS[d]).join('、')}
                              </span>
                            )}
                            <span
                              className={
                                placedCount >= req.sessions_per_week
                                  ? 'text-emerald-600 font-medium'
                                  : 'text-amber-600 font-medium'
                              }
                            >
                              已排 {placedCount}/{req.sessions_per_week}
                            </span>
                          </div>

                          {req.kind === 'group' && memberNames.length > 0 && (
                            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                              学生：{memberNames.join('、')}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => openEditReqModal(req)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50"
                          title="编辑需求"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteReq(req.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                          title="删除需求"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {requests.length > 0 && (
              <div className="mt-4 pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                <p className="text-xs text-slate-500">
                  提示：排课后点击格子可「锁定」某节课，重新排课时已锁定的课不会移动。
                </p>
                <button
                  onClick={handleAutoSchedule}
                  className="shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold shadow-sm"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>生成排课表</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============ SUB-VIEW 2: TEACHER TIMETABLE ============ */}
      {subView === 'teacher' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                我的专属周课表（{tutorProfile.name}）
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                点击任意课程格子可手动调整时间、锁定固定时段或删除
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => handleCopyPng(teacherGridRef)}
                disabled={exporting || slots.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all disabled:opacity-50"
              >
                {copiedImg ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedImg ? '已复制' : '复制图片'}</span>
              </button>
              <button
                onClick={() =>
                  handleDownloadPng(teacherGridRef, `我的专属时间表_${tutorProfile.name}.png`)
                }
                disabled={exporting || slots.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-all disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>下载高清 PNG</span>
              </button>
            </div>
          </div>

          {slots.length === 0 ? (
            <div className="border-2 border-dashed border-slate-200 rounded-2xl py-16 px-4 text-center">
              <CalendarClock className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-700">还没有生成排课表</p>
              <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
                已默认配置好可用时间：周一至周五 14:00–21:00，周六 09:00–15:00。请先前往「排课设置与需求」导入或添加学生课程，再点击「一键智能排课」。
              </p>
              <button
                onClick={() => setSubView('setup')}
                className="mt-4 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold inline-flex items-center gap-1.5 shadow-sm"
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>去设置排课需求</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <div ref={teacherGridRef} className="bg-white">
                {/* Printable Header inside PNG */}
                <div className="px-4 py-3 border-b border-slate-200 bg-gradient-to-r from-indigo-600 to-violet-600 text-white flex items-center justify-between">
                  <div>
                    <div className="text-base font-bold">{tutorProfile.name} · 专属教学时间表</div>
                    <div className="text-[11px] text-indigo-100 mt-0.5">
                      周一至周五与周六排课总览 • 共 {slots.length} 节课 · 每周 {totalWeeklyHours} 小时
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-indigo-100">
                    {tutorProfile.phone && <div>{tutorProfile.phone}</div>}
                    <div>{bufferMinutes > 0 ? `课间间隔 ${bufferMinutes} 分钟` : '无课间强制间隔'}</div>
                  </div>
                </div>
                {renderWeeklyGrid(slots, 'teacher')}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ SUB-VIEW 3: STUDENT INDIVIDUAL TIMETABLE ============ */}
      {subView === 'student' && (
        <div className="space-y-4">
          {/* Controls */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    选择要生成课表的学生
                  </label>
                  <select
                    value={selectedStudentId}
                    onChange={e =>
                      setSelectedStudentId(e.target.value ? Number(e.target.value) : '')
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    {students.length === 0 && <option value="">暂无学生</option>}
                    {students.map(st => {
                      const cnt = slots.filter(s => s.student_ids.includes(st.id)).length;
                      return (
                        <option key={st.id} value={st.id}>
                          {st.name} {st.grade ? `(${st.grade})` : ''} — {cnt} 节课
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    底部温馨提示 / 备注
                  </label>
                  <input
                    type="text"
                    value={studentNote}
                    onChange={e => setStudentNote(e.target.value)}
                    placeholder="如：请准时上课，如需调课请提前通知"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white text-sm text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  onClick={() => handleCopyPng(studentGridRef)}
                  disabled={exporting || !selectedStudent || studentSlots.length === 0}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-all disabled:opacity-50"
                >
                  {copiedImg ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedImg ? '已复制' : '复制发 WhatsApp'}</span>
                </button>
                <button
                  onClick={() =>
                    handleDownloadPng(
                      studentGridRef,
                      `课表_${selectedStudent?.name || '学生'}.png`
                    )
                  }
                  disabled={exporting || !selectedStudent || studentSlots.length === 0}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-all disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载学生课表 PNG</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 mt-3 pt-3 border-t border-slate-100 text-xs text-slate-600">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showGroupBadge}
                  onChange={e => setShowGroupBadge(e.target.checked)}
                  className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>标示「小班」标签</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showTeacherContact}
                  onChange={e => setShowTeacherContact(e.target.checked)}
                  className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <span>显示老师联系方式</span>
              </label>
              <span className="text-slate-400">
                隐私保护：仅显示该生本人的课程，不会出现其他学生姓名或时段
              </span>
            </div>
          </div>

          {/* Student Individual Card Preview */}
          {!selectedStudent ? (
            <div className="bg-white rounded-2xl border border-slate-200 py-14 text-center text-slate-400 text-sm">
              请先在上方选择一位学生
            </div>
          ) : studentSlots.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 py-14 px-4 text-center">
              <User className="w-10 h-10 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700">
                【{selectedStudent.name}】目前还没有已排课程
              </p>
              <p className="text-xs text-slate-400 mt-1">
                请先在「排课设置与需求」中加入该生（一对一或小班），然后点击「一键智能排课」。
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-2 sm:p-4 shadow-sm overflow-x-auto">
              <div
                ref={studentGridRef}
                className="bg-white rounded-xl overflow-hidden border border-slate-200 min-w-[780px]"
              >
                {/* Header */}
                <div className="px-5 py-4 bg-gradient-to-r from-indigo-600 via-indigo-500 to-sky-500 text-white flex items-center justify-between">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-indigo-100 font-semibold">
                      专属补习时间表 · WEEKLY TIMETABLE
                    </div>
                    <div className="text-xl font-bold mt-0.5 flex items-center gap-2">
                      <span>{selectedStudent.name}</span>
                      {selectedStudent.grade && (
                        <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-white/20">
                          {selectedStudent.grade}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold">{tutorProfile.name}</div>
                    {showTeacherContact && tutorProfile.phone && (
                      <div className="text-xs text-indigo-100 mt-0.5">{tutorProfile.phone}</div>
                    )}
                    <div className="text-[11px] text-indigo-100 mt-1">
                      每周 {studentSlots.length} 节课 · 共 {studentWeeklyHours} 小时
                    </div>
                  </div>
                </div>

                {/* Weekly Grid (strictly only this student's classes) */}
                {renderWeeklyGrid(studentSlots, 'student')}

                {/* Compact Summary Footer */}
                <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-700">课程列表：</span>
                    {studentSlots.map(s => (
                      <span
                        key={s.id}
                        className="px-2 py-0.5 rounded-md bg-white border border-slate-200 font-medium"
                      >
                        {DAY_FULL_LABELS[s.day_of_week]} {s.start_time}-{s.end_time} ({s.subject})
                      </span>
                    ))}
                  </div>
                  {studentNote && (
                    <div className="text-slate-500 italic">※ {studentNote}</div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============ MODAL: ADD / EDIT REQUIREMENT ============ */}
      {isReqModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {editingReqId ? '编辑排课需求' : '新增排课需求'}
              </h3>
              <button
                onClick={() => setIsReqModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveReq} className="p-5 space-y-4">
              {/* Kind Toggle */}
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                <button
                  type="button"
                  onClick={() => {
                    setReqKind('one_on_one');
                    if (reqStudentIds.length > 1) setReqStudentIds([reqStudentIds[0]]);
                  }}
                  className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                    reqKind === 'one_on_one'
                      ? 'bg-white text-indigo-600 shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  <User className="w-4 h-4" />
                  <span>一对一课程</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReqKind('group')}
                  className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                    reqKind === 'group'
                      ? 'bg-white text-violet-600 shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  <Users className="w-4 h-4" />
                  <span>多人小班课</span>
                </button>
              </div>

              {/* Group Name */}
              {reqKind === 'group' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    小班名称 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={reqTitle}
                    onChange={e => setReqTitle(e.target.value)}
                    placeholder="例如：Form 3 数学冲刺小班"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    required
                  />
                </div>
              )}

              {/* Subject */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  科目 <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={reqSubject}
                  onChange={e => setReqSubject(e.target.value)}
                  placeholder="例如：数学、高级数学、华文、科学"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  required
                />
              </div>

              {/* Student Picker */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {reqKind === 'one_on_one' ? '选择学生' : '选择小班学生（可多选）'}{' '}
                  <span className="text-rose-500">*</span>
                </label>
                {students.length === 0 ? (
                  <p className="text-xs text-amber-600 bg-amber-50 p-2.5 rounded-lg">
                    请先在「学生管理」中添加学生。
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto p-2 border border-slate-200 rounded-xl bg-slate-50">
                    {students.map(st => {
                      const selected = reqStudentIds.includes(st.id);
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => toggleReqStudent(st.id)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all ${
                            selected
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                          }`}
                        >
                          {st.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Frequency & Duration */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    每周上课次数
                  </label>
                  <select
                    value={reqSessionsPerWeek}
                    onChange={e => setReqSessionsPerWeek(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    {[1, 2, 3, 4, 5].map(n => (
                      <option key={n} value={n}>
                        每周 {n} 次
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    每次时长
                  </label>
                  <select
                    value={reqDuration}
                    onChange={e => setReqDuration(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    {DURATION_OPTIONS.map(d => (
                      <option key={d} value={d}>
                        {d} 小时
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Preferred Period */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  偏好时段
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(['any', 'morning', 'afternoon', 'evening'] as const).map(p => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setReqPreferredPeriod(p)}
                      className={`py-1.5 px-2 rounded-lg text-xs font-semibold border transition-all ${
                        reqPreferredPeriod === p
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {p === 'any'
                        ? '不限'
                        : p === 'morning'
                          ? '上午'
                          : p === 'afternoon'
                            ? '下午'
                            : '晚上'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Preferred Days */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  偏好星期（不选则表示任意可用日）
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {DAY_ORDER.map(day => {
                    const selected = reqPreferredDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleReqDay(day)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all ${
                          selected
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                        }`}
                      >
                        {DAY_LABELS[day]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Color */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  课表卡片颜色
                </label>
                <div className="flex items-center gap-2">
                  {SLOT_COLORS.map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setReqColor(c)}
                      style={{ backgroundColor: c }}
                      className={`w-7 h-7 rounded-full transition-transform ${
                        reqColor === c ? 'ring-2 ring-offset-2 ring-slate-800 scale-110' : 'opacity-80 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsReqModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm"
                >
                  保存需求
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============ MODAL: EDIT SLOT ============ */}
      {editingSlot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <div>
                <h3 className="text-base font-bold text-slate-900">{editingSlot.title}</h3>
                <p className="text-xs text-slate-500">
                  {editingSlot.subject} ·{' '}
                  {editingSlot.kind === 'group'
                    ? `多人小班 (${editingSlot.student_ids.length}人)`
                    : '一对一'}
                </p>
              </div>
              <button
                onClick={() => setEditingSlot(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveSlotEdit} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  星期
                </label>
                <select
                  value={slotDay}
                  onChange={e => setSlotDay(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                >
                  {DAY_ORDER.map(d => (
                    <option key={d} value={d}>
                      {DAY_FULL_LABELS[d]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    开始时间
                  </label>
                  <input
                    type="time"
                    value={slotStart}
                    onChange={e => {
                      const val = e.target.value;
                      setSlotStart(val);
                      const endM = timeToMinutes(val) + Math.round(editingSlot.duration_hours * 60);
                      if (endM <= 24 * 60) setSlotEnd(minutesToTime(endM));
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    结束时间
                  </label>
                  <input
                    type="time"
                    value={slotEnd}
                    onChange={e => setSlotEnd(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {slotEditConflict.hasConflict && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{slotEditConflict.reason}</span>
                </div>
              )}

              <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                <div className="flex items-center gap-2">
                  {slotLocked ? (
                    <Lock className="w-4 h-4 text-amber-600" />
                  ) : (
                    <Unlock className="w-4 h-4 text-slate-400" />
                  )}
                  <div>
                    <div className="text-xs font-bold text-slate-800">锁定此节时间</div>
                    <div className="text-[11px] text-slate-500">
                      重新自动排课时将保留此节不动
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={slotLocked}
                  onChange={e => setSlotLocked(e.target.checked)}
                  className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500"
                />
              </label>

              {editingSlot.kind === 'group' && (
                <div className="text-xs text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <span className="font-semibold text-slate-700">小班学生：</span>
                  {editingSlot.student_ids
                    .map(id => studentMap.get(id)?.name)
                    .filter(Boolean)
                    .join('、') || '暂无'}
                </div>
              )}

              <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => handleDeleteSlot(editingSlot.id)}
                  className="flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>移除</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingSlot(null)}
                    className="px-3.5 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={slotEditConflict.hasConflict}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    保存修改
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
