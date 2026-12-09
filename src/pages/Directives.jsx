import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  Landmark, BookOpen, FileUp, BellRing, FileBarChart2, Building2, AlertTriangle,
  Copy, HelpCircle, AlertCircle, Clock, FileSearch, UserX,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { deleteDirectiveTask } from '../services/directiveService';
import { getTodayVnStr } from '../lib/directiveConstants';
import { buildZaloBriefingText } from '../utils/exportDirectiveDocx';
import {
  useDirectiveAgencies,
  useDirectiveDocuments,
  useDirectiveProposals,
  useDirectiveReminders,
  useDirectiveTasks,
  useOfficeProfiles,
} from '../hooks/useDirectives';
import DirectiveLedgerTab from '../components/Directives/DirectiveLedgerTab';
import DirectiveDocumentsTab from '../components/Directives/DirectiveDocumentsTab';
import DirectiveRemindersTab from '../components/Directives/DirectiveRemindersTab';
import DirectiveReportsTab from '../components/Directives/DirectiveReportsTab';
import DirectiveAgenciesTab from '../components/Directives/DirectiveAgenciesTab';
import DirectiveTaskModal from '../components/Directives/DirectiveTaskModal';
import DirectiveDetailDrawer from '../components/Directives/DirectiveDetailDrawer';
import AssignSpecialistModal from '../components/Directives/AssignSpecialistModal';

export default function Directives() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const activeTab = searchParams.get('tab') || 'ledger';
  const urlFilter = searchParams.get('filter') || '';
  const openTaskId = searchParams.get('open') || null;

  const [extraFilters, setExtraFilters] = useState({ keyword: '' });
  const filters = { ...extraFilters, quickFilter: urlFilter };
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [assigningTask, setAssigningTask] = useState(null);
  const [deletingTaskId, setDeletingTaskId] = useState(null);
  const [showGuide, setShowGuide] = useState(false);

  const handleFiltersChange = (nextFilters) => {
    const { quickFilter, ...rest } = nextFilters;
    setExtraFilters(rest);
    if (quickFilter !== urlFilter) {
      const next = new URLSearchParams(searchParams);
      if (quickFilter) next.set('filter', quickFilter);
      else next.delete('filter');
      setSearchParams(next, { replace: true });
    }
  };

  const tasksQuery = useDirectiveTasks(filters);
  const allTasksQuery = useDirectiveTasks({});
  const agenciesQuery = useDirectiveAgencies();
  const documentsQuery = useDirectiveDocuments();
  const proposalsQuery = useDirectiveProposals('pending');
  const remindersQuery = useDirectiveReminders();
  const profilesQuery = useOfficeProfiles();

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['directive-tasks'] });
    queryClient.invalidateQueries({ queryKey: ['directive-documents'] });
    queryClient.invalidateQueries({ queryKey: ['directive-proposals'] });
    queryClient.invalidateQueries({ queryKey: ['directive-reminders'] });
    queryClient.invalidateQueries({ queryKey: ['directive-agencies'] });
    queryClient.invalidateQueries({ queryKey: ['directive-dashboard-stats'] });
  };

  const handleTabChange = (tabId) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tabId);
    setSearchParams(next, { replace: true });
  };

  const handleOpenDetail = (id) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('open', id);
    else next.delete('open');
    setSearchParams(next, { replace: true });
  };

  const handleDeleteTask = async (task) => {
    const ok = window.confirm(
      `Bạn có chắc muốn xóa nhiệm vụ chỉ đạo [${task.task_code}]?\n"${task.title}"\n\nLưu ý: Báo cáo, minh chứng riêng và lịch nhắc việc của nhiệm vụ này sẽ bị xóa theo. Nhiệm vụ nội bộ liên kết (nếu có) vẫn được giữ nguyên.`
    );
    if (!ok) return;

    setDeletingTaskId(task.id);
    try {
      await deleteDirectiveTask({ task, profile });
      if (openTaskId === task.id) handleOpenDetail(null);
      toast.success(`Đã xóa nhiệm vụ chỉ đạo [${task.task_code}]`);
      invalidateAll();
    } catch (err) {
      toast.error(err.message || 'Không thể xóa nhiệm vụ chỉ đạo (yêu cầu quyền Lãnh đạo VP/quản trị phân hệ)');
    } finally {
      setDeletingTaskId(null);
    }
  };

  const pendingProposalsCount = (proposalsQuery.data || []).length;
  const manualUrgeCount = (remindersQuery.data || []).filter((r) => r.needs_manual_office_urge && r.status === 'queued_for_office').length;
  const schemaError = tasksQuery.error;

  const allTasksList = allTasksQuery.data || [];
  const todayVn = getTodayVnStr();
  const [ty, tm, td] = todayVn.split('-').map(Number);
  const in2DaysVn = new Date(Date.UTC(ty, tm - 1, td + 2)).toISOString().slice(0, 10);
  const isOpenTask = (t) =>
    !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);

  const urgentCounts = {
    overdue: allTasksList.filter((t) => isOpenTask(t) && t.due_date && t.due_date < todayVn).length,
    dueSoon: allTasksList.filter((t) => isOpenTask(t) && t.due_date && t.due_date >= todayVn && t.due_date <= in2DaysVn).length,
    pendingReview: allTasksList.filter((t) => !t.tracking_closed && t.business_status === 'reported_pending_review').length,
    unassigned: allTasksList.filter((t) => isOpenTask(t) && !t.monitor_specialist_id).length,
  };

  const handleCopyZaloBriefing = async () => {
    const text = buildZaloBriefingText(allTasksList);
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Đã sao chép bản tin ngắn — bạn có thể dán thẳng vào nhóm Zalo Thường trực / cơ quan!');
    } catch {
      toast.error('Không thể tự động sao chép, vui lòng thử lại.');
    }
  };

  const handleJumpQuickFilter = (filterKey) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'ledger');
    if (filterKey) next.set('filter', filterKey);
    else next.delete('filter');
    setSearchParams(next, { replace: true });
  };

  const tabs = [
    { id: 'ledger', label: 'Sổ theo dõi nhiệm vụ chỉ đạo', icon: BookOpen, badge: (tasksQuery.data || []).length },
    { id: 'documents', label: 'Nguồn văn bản & AI bóc tách', icon: FileUp, badge: pendingProposalsCount, badgeHighlight: pendingProposalsCount > 0 },
    { id: 'reminders', label: 'Đôn đốc & Nhắc việc', icon: BellRing, badge: manualUrgeCount, badgeHighlight: manualUrgeCount > 0 },
    { id: 'reports', label: 'Báo cáo điều hành', icon: FileBarChart2 },
    { id: 'agencies', label: 'Cơ quan & Cấu hình', icon: Building2 },
  ];

  return (
    <div className="space-y-4 px-3 sm:px-0 pb-28">
      {/* Banner */}
      <div className="bg-gradient-to-r from-[#b91c1c] via-[#991b1b] to-[#7f1d1d] rounded-[24px] p-5 md:p-6 text-white shadow-lg relative overflow-hidden">
        <div className="absolute -right-12 -top-12 w-48 h-48 rounded-full bg-white/10 blur-2xl pointer-events-none" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-white/15 backdrop-blur-sm flex items-center justify-center shrink-0">
              <Landmark size={24} />
            </div>
            <div>
              <h1 className="text-[18px] md:text-[22px] font-black tracking-tight">
                Theo dõi nhiệm vụ chỉ đạo của Đảng ủy
              </h1>
              <p className="text-[12px] md:text-[13px] text-red-100/90 mt-0.5 max-w-2xl">
                Tham mưu, theo dõi, đôn đốc, kiểm tra kết luận, nghị quyết, văn bản chỉ đạo của Đảng ủy, Ban Thường vụ, Thường trực Đảng ủy xã Trà Bồng.
              </p>
            </div>
          </div>

          {/* Nút thao tác nhanh cho Lãnh đạo & người không rành CNTT */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyZaloBriefing}
              className="px-3.5 py-2 rounded-xl bg-white text-[#b91c1c] hover:bg-red-50 text-[12px] font-black flex items-center gap-1.5 shadow-sm transition-colors"
            >
              <Copy size={14} /> Chép bản tin gửi Zalo
            </button>
            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[12px] font-bold flex items-center gap-1.5 transition-colors"
            >
              <HelpCircle size={14} /> {showGuide ? 'Ẩn hướng dẫn' : 'Hướng dẫn 4 bước'}
            </button>
          </div>
        </div>
      </div>

      {/* Hướng dẫn 4 bước siêu dễ hiểu cho cán bộ mới / không rành CNTT */}
      {showGuide && (
        <div className="bg-blue-50/80 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-[12px]">
          {[
            { step: 'Bước 1', title: 'Nạp văn bản đầu vào', desc: 'Vào tab "Nguồn văn bản", bấm "Đồng bộ Google Drive" hoặc tải tệp PDF/Word lên.' },
            { step: 'Bước 2', title: 'Xác nhận đề xuất AI', desc: 'Bấm "Xác nhận phi mật & AI phân tích", kiểm tra trích dẫn (sửa nhanh nếu cần) rồi bấm "Xác nhận áp dụng".' },
            { step: 'Bước 3', title: 'Giao chuyên viên theo dõi', desc: 'Tại Sổ theo dõi, bấm "+ Giao chuyên viên" để tạo việc nội bộ theo dõi, đôn đốc cho chuyên viên VP.' },
            { step: 'Bước 4', title: 'Kiểm tra báo cáo & Chốt', desc: 'Mở hồ sơ → tải báo cáo PDF/Word lên cho AI đối chiếu → Lãnh đạo kiểm tra và bấm "Xác nhận hoàn thành".' },
          ].map((g, i) => (
            <div key={i} className="bg-white dark:bg-[#0f172a] p-3 rounded-xl border border-blue-100 dark:border-slate-800">
              <span className="inline-block px-2 py-0.5 rounded-md bg-blue-600 text-white text-[10px] font-black mb-1">{g.step}</span>
              <p className="font-extrabold text-slate-800 dark:text-white">{g.title}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">{g.desc}</p>
            </div>
          ))}
        </div>
      )}

      {/* Thanh Việc cần xử lý ngay hôm nay (1 chạm lọc thẳng Sổ theo dõi) */}
      {!schemaError && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {[
            { label: 'Nhiệm vụ quá hạn', val: urgentCounts.overdue, icon: AlertCircle, filter: 'overdue', cls: 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300' },
            { label: 'Hạn hôm nay & ≤2 ngày', val: urgentCounts.dueSoon, icon: Clock, filter: 'due_soon', cls: 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300' },
            { label: 'Báo cáo chờ kiểm tra', val: urgentCounts.pendingReview, icon: FileSearch, filter: 'pending_review', cls: 'bg-violet-50 dark:bg-violet-950/30 border-violet-200 dark:border-violet-900 text-violet-700 dark:text-violet-300' },
            { label: 'Chưa giao CV theo dõi', val: urgentCounts.unassigned, icon: UserX, filter: 'unassigned', cls: 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900 text-sky-700 dark:text-sky-300' },
          ].map((c, idx) => {
            const Icon = c.icon;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => handleJumpQuickFilter(c.filter)}
                className={`px-4 py-3 rounded-2xl border flex items-center justify-between gap-2 text-left transition-all hover:shadow-md active:scale-[0.99] ${c.cls}`}
              >
                <div className="min-w-0">
                  <p className="text-[11px] font-extrabold truncate">{c.label}</p>
                  <p className="text-[10px] opacity-75">Bấm để xem danh sách</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Icon size={17} />
                  <span className="text-2xl font-black">{c.val}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Cảnh báo nếu chưa chạy Migration 051 */}
      {schemaError && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 flex items-start gap-3 text-[13px]">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" />
          <div>
            <p className="font-black">Phân hệ cần thực thi SQL Migration 051 trên Supabase</p>
            <p className="text-[12px] mt-0.5">
              Vui lòng sao lưu cơ sở dữ liệu và chạy tệp <code>supabase/migrations/051_directive_tracking_module.sql</code> trong Supabase SQL Editor. Chi tiết lỗi: {schemaError.message}
            </p>
          </div>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="bg-white dark:bg-[#0f172a] p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-[12px] sm:text-[13px] font-extrabold whitespace-nowrap transition-all ${
                active
                  ? 'bg-[#b91c1c] text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon size={16} />
              <span>{tab.label}</span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                    active
                      ? 'bg-white/25 text-white'
                      : tab.badgeHighlight
                      ? 'bg-amber-500 text-white'
                      : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === 'ledger' && (
        <DirectiveLedgerTab
          tasks={tasksQuery.data || []}
          isLoading={tasksQuery.isLoading}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          agencies={agenciesQuery.data || []}
          profiles={profilesQuery.data || []}
          onOpenDetail={handleOpenDetail}
          onCreateNew={() => {
            setEditingTask(null);
            setIsTaskModalOpen(true);
          }}
          onAssignSpecialist={(t) => setAssigningTask(t)}
          onDeleteTask={handleDeleteTask}
          deletingTaskId={deletingTaskId}
          onRefresh={invalidateAll}
        />
      )}

      {activeTab === 'documents' && (
        <DirectiveDocumentsTab
          documents={documentsQuery.data || []}
          proposals={proposalsQuery.data || []}
          tasks={allTasksList}
          isLoading={documentsQuery.isLoading}
          onChanged={invalidateAll}
          onOpenTask={handleOpenDetail}
        />
      )}

      {activeTab === 'reminders' && (
        <DirectiveRemindersTab
          reminders={remindersQuery.data || []}
          onOpenTask={handleOpenDetail}
          onChanged={invalidateAll}
        />
      )}

      {activeTab === 'reports' && (
        <DirectiveReportsTab onOpenTask={handleOpenDetail} />
      )}

      {activeTab === 'agencies' && (
        <DirectiveAgenciesTab
          agencies={agenciesQuery.data || []}
          profiles={profilesQuery.data || []}
          onChanged={invalidateAll}
        />
      )}

      {/* Modals & Drawer */}
      <DirectiveTaskModal
        isOpen={isTaskModalOpen}
        onClose={() => setIsTaskModalOpen(false)}
        initialTask={editingTask}
        agencies={agenciesQuery.data || []}
        profiles={profilesQuery.data || []}
        documents={documentsQuery.data || []}
        onSaved={invalidateAll}
      />

      <DirectiveDetailDrawer
        taskId={openTaskId}
        onClose={() => handleOpenDetail(null)}
        profiles={profilesQuery.data || []}
        onEditTask={(t) => {
          setEditingTask(t);
          setIsTaskModalOpen(true);
        }}
        onChanged={invalidateAll}
      />

      <AssignSpecialistModal
        isOpen={Boolean(assigningTask)}
        onClose={() => setAssigningTask(null)}
        directiveTask={assigningTask}
        profiles={profilesQuery.data || []}
        onAssigned={invalidateAll}
      />
    </div>
  );
}
