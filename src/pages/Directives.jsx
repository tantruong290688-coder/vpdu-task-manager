import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  Landmark, ClipboardList, FolderOpen, FileBarChart2, Settings,
  AlertTriangle, RefreshCw, Loader2, Plus, X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canManageDirectives } from '../lib/permissions';
import { deleteDirectiveTask, syncGdriveDocuments } from '../services/directiveService';
import {
  useDirectiveAgencies,
  useDirectiveDocuments,
  useDirectiveProposals,
  useDirectiveTasks,
  useOfficeProfiles,
} from '../hooks/useDirectives';
import DirectiveLedgerTab from '../components/Directives/DirectiveLedgerTab';
import DirectiveDocumentsTab from '../components/Directives/DirectiveDocumentsTab';
import DirectiveReportsTab from '../components/Directives/DirectiveReportsTab';
import DirectiveAgenciesTab from '../components/Directives/DirectiveAgenciesTab';
import DirectiveTaskModal from '../components/Directives/DirectiveTaskModal';
import DirectiveDetailDrawer from '../components/Directives/DirectiveDetailDrawer';
import AssignSpecialistModal from '../components/Directives/AssignSpecialistModal';

export default function Directives() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const rawTab = searchParams.get('tab') || 'ledger';
  // Tương thích ngược URL cũ: reminders -> ledger, agencies -> mở cài đặt
  const activeTab = rawTab === 'documents' || rawTab === 'reports' ? rawTab : 'ledger';
  const urlFilter = searchParams.get('filter') || '';
  const openTaskId = searchParams.get('open') || null;

  const [extraFilters, setExtraFilters] = useState({ keyword: '' });
  const filters = { ...extraFilters, quickFilter: urlFilter };
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [assigningTask, setAssigningTask] = useState(null);
  const [deletingTaskId, setDeletingTaskId] = useState(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [showSettings, setShowSettings] = useState(rawTab === 'agencies');
  const [syncingDrive, setSyncingDrive] = useState(false);

  const canManage = canManageDirectives(profile);
  const canCreate = profile?.role !== 'viewer' && profile?.role !== 'agency';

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

  const handleSyncDriveNow = async () => {
    setSyncingDrive(true);
    try {
      const res = await syncGdriveDocuments();
      if (!res.configured) {
        toast(res.message, { icon: '⚙️', duration: 5000 });
        setShowSettings(true);
      } else {
        toast.success(res.message, { duration: 7000 });
        invalidateAll();
        if (res.proposalsPending > 0) handleTabChange('documents');
      }
    } catch (err) {
      toast.error(err.message || 'Không thể đồng bộ Google Drive');
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleDeleteTask = async (task) => {
    const ok = window.confirm(
      `Xóa nhiệm vụ [${task.task_code}]?\n"${task.title}"\n\nBáo cáo và minh chứng riêng của nhiệm vụ này sẽ bị xóa theo.`
    );
    if (!ok) return;

    setDeletingTaskId(task.id);
    try {
      await deleteDirectiveTask({ task, profile });
      if (openTaskId === task.id) handleOpenDetail(null);
      toast.success(`Đã xóa [${task.task_code}]`);
      invalidateAll();
    } catch (err) {
      toast.error(err.message || 'Không thể xóa nhiệm vụ này.');
    } finally {
      setDeletingTaskId(null);
    }
  };

  const handleBulkDeleteTasks = async (selectedTasks = []) => {
    if (!selectedTasks.length) return false;
    const sample = selectedTasks
      .slice(0, 5)
      .map((t) => `• [${t.task_code}] ${t.title}`)
      .join('\n');
    const more = selectedTasks.length > 5 ? `\n... và ${selectedTasks.length - 5} nhiệm vụ khác` : '';
    const ok = window.confirm(
      `Bạn có chắc muốn xóa ${selectedTasks.length} nhiệm vụ đã chọn?\n\n${sample}${more}\n\nBáo cáo và minh chứng riêng của các nhiệm vụ này sẽ bị xóa theo.`
    );
    if (!ok) return false;

    setBulkDeleting(true);
    let deleted = 0;
    let failed = 0;
    try {
      for (const task of selectedTasks) {
        try {
          await deleteDirectiveTask({ task, profile });
          if (openTaskId === task.id) handleOpenDetail(null);
          deleted++;
        } catch {
          failed++;
        }
      }
      if (deleted > 0) {
        toast.success(`Đã xóa ${deleted}/${selectedTasks.length} nhiệm vụ${failed ? ` (${failed} lỗi)` : ''}`);
        invalidateAll();
      } else {
        toast.error('Không thể xóa các nhiệm vụ đã chọn.');
      }
      return deleted > 0;
    } finally {
      setBulkDeleting(false);
    }
  };

  const pendingProposalsCount = (proposalsQuery.data || []).length;
  const schemaError = tasksQuery.error;
  const allTasksList = allTasksQuery.data || [];
  // Mặc định không hiện việc đã dừng theo dõi; xem lại ở nút lọc "Dừng theo dõi" hoặc khi tìm kiếm
  const ledgerTasks =
    urlFilter || extraFilters.keyword?.trim()
      ? tasksQuery.data || []
      : (tasksQuery.data || []).filter((t) => !['cancelled', 'replaced'].includes(t.business_status));

  const tabs = [
    { id: 'ledger', label: 'Theo dõi & Đôn đốc', icon: ClipboardList },
    {
      id: 'documents',
      label: 'Thư mục văn bản',
      icon: FolderOpen,
      badge: pendingProposalsCount,
      badgeHighlight: pendingProposalsCount > 0,
    },
    { id: 'reports', label: 'Tổng hợp báo cáo', icon: FileBarChart2 },
  ];

  return (
    <div className="space-y-4 px-3 sm:px-0 pb-32">
      {/* Header tối giản — sắc nét, dễ đọc */}
      <div className="bg-gradient-to-r from-[#b91c1c] to-[#991b1b] rounded-2xl px-5 py-4 sm:px-6 sm:py-5 text-white shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3.5">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Landmark size={22} />
            </div>
            <div className="min-w-0">
              <h1 className="text-[19px] sm:text-[21px] font-bold tracking-tight leading-snug">
                Theo dõi tham mưu kế hoạch, nhiệm vụ BTV Đảng ủy
              </h1>
              <p className="text-[13px] text-red-50/90 mt-0.5 leading-relaxed">
                Cơ quan nào tham mưu Ban Thường vụ ban hành văn bản thực hiện nghị quyết, chỉ đạo của cấp trên; thời hạn; đã ban hành hay chưa.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canManage && (
              <button
                type="button"
                onClick={handleSyncDriveNow}
                disabled={syncingDrive}
                className="px-4 py-2.5 rounded-xl bg-white text-[#b91c1c] hover:bg-red-50 text-[13px] font-semibold flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                {syncingDrive ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                {syncingDrive ? 'Đang đồng bộ...' : 'Đồng bộ Drive'}
              </button>
            )}
            {canCreate && (
              <button
                type="button"
                onClick={() => {
                  setEditingTask(null);
                  setIsTaskModalOpen(true);
                }}
                className="px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[13px] font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Plus size={15} /> Thêm nhiệm vụ
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              title="Cài đặt thư mục Google Drive & Cơ quan tham mưu"
              className="px-3.5 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[13px] font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Settings size={15} /> <span className="hidden sm:inline">Cài đặt</span>
            </button>
          </div>
        </div>
      </div>

      {/* Cảnh báo nếu chưa chạy Migration 051 */}
      {schemaError && (
        <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 flex items-start gap-3 text-[13px]">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Chưa khởi tạo bảng dữ liệu (Migration 051)</p>
            <p className="text-[12px] mt-0.5">{schemaError.message}</p>
          </div>
        </div>
      )}

      {/* 3 Tab chính gọn gàng */}
      <div className="bg-white dark:bg-[#0f172a] p-1.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm inline-flex items-center gap-1 max-w-full overflow-x-auto">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-[13.5px] font-semibold whitespace-nowrap transition-all ${
                active
                  ? 'bg-[#b91c1c] text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon size={16} />
              <span>{tab.label}</span>
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
                    active ? 'bg-white/25 text-white' : 'bg-amber-500 text-white'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Nội dung Tab */}
      {activeTab === 'ledger' && (
        <DirectiveLedgerTab
          tasks={ledgerTasks}
          allTasks={allTasksList}
          isLoading={tasksQuery.isLoading}
          filters={filters}
          onFiltersChange={handleFiltersChange}
          agencies={agenciesQuery.data || []}
          onOpenDetail={handleOpenDetail}
          onDeleteTask={handleDeleteTask}
          onBulkDeleteTasks={handleBulkDeleteTasks}
          deletingTaskId={deletingTaskId}
          bulkDeleting={bulkDeleting}
          onRefresh={invalidateAll}
          defaultUrgeMode={rawTab === 'reminders'}
        />
      )}

      {activeTab === 'documents' && (
        <DirectiveDocumentsTab
          documents={documentsQuery.data || []}
          proposals={proposalsQuery.data || []}
          tasks={allTasksList}
          agencies={agenciesQuery.data || []}
          isLoading={documentsQuery.isLoading}
          onChanged={invalidateAll}
          onOpenTask={handleOpenDetail}
          onOpenSettings={() => setShowSettings(true)}
        />
      )}

      {activeTab === 'reports' && (
        <DirectiveReportsTab
          documents={documentsQuery.data || []}
          onOpenTask={handleOpenDetail}
        />
      )}

      {/* Modal Cài đặt Drive, Lịch quét & Danh mục Cơ quan */}
      {showSettings && (
        <div
          className="fixed inset-0 z-[80] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          onClick={() => setShowSettings(false)}
        >
          <div
            className="bg-slate-50 dark:bg-[#0b1120] w-full max-w-4xl max-h-[90vh] rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-white dark:bg-[#0f172a] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="text-[15.5px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
                <Settings size={17} className="text-[#b91c1c]" /> Cài đặt thư mục Google Drive &amp; Cơ quan tham mưu
              </h2>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-4 sm:p-5 overflow-y-auto">
              <DirectiveAgenciesTab
                agencies={agenciesQuery.data || []}
                profiles={profilesQuery.data || []}
                onChanged={invalidateAll}
              />
            </div>
          </div>
        </div>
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
