import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { AlertTriangle, BookOpen, Copy, FileBarChart2, FileText, HelpCircle, ListChecks, Settings } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canApproveDirectives, canManageDirectives, canUpdateDirectiveTask } from '../lib/permissions';
import { deleteDirectiveTask, pauseDirectiveTask, proposalToDraftTask, stopDirectiveTask, undoDirectiveReview } from '../services/directiveService';
import { getTodayVnStr } from '../lib/directiveConstants';
import { DEFAULT_TRACKING_RULES, getAlert, isPending, isUnknownAgency, isWaitingReview } from '../lib/directiveRules';
import { buildZaloBriefingText } from '../utils/exportDirectiveDocx';
import {
  useDirectiveAgencies,
  useDirectiveChains,
  useDirectiveDocuments,
  useDirectiveProposals,
  useDirectiveReminders,
  useDirectiveTasks,
  useDirectiveUrges,
  useOfficeProfiles,
  useTrackingRules,
} from '../hooks/useDirectives';
import DirectiveTodayTab from '../components/Directives/DirectiveTodayTab';
import DirectiveReviewTab from '../components/Directives/DirectiveReviewTab';
import DirectiveTaskList from '../components/Directives/DirectiveTaskList';
import DirectiveFullLedger from '../components/Directives/DirectiveFullLedger';
import DirectiveSourceTab from '../components/Directives/DirectiveSourceTab';
import DirectivePeriodReport from '../components/Directives/DirectivePeriodReport';
import DirectiveReportsTab from '../components/Directives/DirectiveReportsTab';
import DirectiveSettingsTab from '../components/Directives/DirectiveSettingsTab';
import DirectiveTaskModal from '../components/Directives/DirectiveTaskModal';
import DirectiveDetailDrawer from '../components/Directives/DirectiveDetailDrawer';
import AssignSpecialistModal from '../components/Directives/AssignSpecialistModal';
import CompleteTaskDialog from '../components/Directives/CompleteTaskDialog';
import ProgressDialog from '../components/Directives/ProgressDialog';
import ReasonDialog from '../components/Directives/ReasonDialog';
import UrgeDialog from '../components/Directives/UrgeDialog';
import { Btn, Fold } from '../components/Directives/DirectiveUi';
import { savedToast } from '../components/Directives/directiveToast';
import { SKIP_REASONS, errorText } from '../components/Directives/directiveStyles';

const TABS = [
  { id: 'today', label: 'Việc cần làm', icon: ListChecks },
  { id: 'ledger', label: 'Nhiệm vụ', icon: BookOpen },
  { id: 'documents', label: 'Văn bản', icon: FileText },
  { id: 'reports', label: 'Báo cáo', icon: FileBarChart2 },
];
const GUIDE = [
  ['Đưa văn bản vào', 'Mục Văn bản: bấm Kiểm tra văn bản mới hoặc tải tệp lên, sau đó bấm Phân tích.'],
  ['Duyệt việc', 'Mục Việc cần làm: bấm Bắt đầu duyệt, mỗi việc chọn một trong ba nút.'],
  ['Đôn đốc', 'Việc quá hạn, sắp đến hạn hiện theo từng cơ quan. Bấm Đôn đốc để lấy nội dung gửi.'],
  ['Ghi kết quả, báo cáo', 'Bấm Đã xong khi có văn bản chứng minh. Mục Báo cáo tải tệp Word theo tuần, tháng, quý, năm.'],
];
const NO_TASKS = [];

export default function Directives() {
  const { profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const today = getTodayVnStr();

  const urlFilter = searchParams.get('filter') || '';
  const activeTab = searchParams.get('tab') || (urlFilter ? 'ledger' : 'today');
  const openTaskId = searchParams.get('open') || null;

  const [extraFilters, setExtraFilters] = useState({ keyword: '', agency: '' });
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [assigningTask, setAssigningTask] = useState(null);
  const [deletingTaskId, setDeletingTaskId] = useState(null);
  const [showGuide, setShowGuide] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const tasksQuery = useDirectiveTasks();
  const agenciesQuery = useDirectiveAgencies();
  const documentsQuery = useDirectiveDocuments();
  const proposalsQuery = useDirectiveProposals('pending');
  const remindersQuery = useDirectiveReminders();
  const profilesQuery = useOfficeProfiles();
  const rulesQuery = useTrackingRules();
  const chainsQuery = useDirectiveChains();
  const urgesQuery = useDirectiveUrges();

  const tasks = tasksQuery.data || NO_TASKS;
  const agencies = agenciesQuery.data || [];
  const activeAgencies = agencies.filter((a) => a.is_active !== false);
  const profiles = profilesQuery.data || [];
  const documents = documentsQuery.data || [];
  const proposals = proposalsQuery.data || [];
  const rules = rulesQuery.data || DEFAULT_TRACKING_RULES;
  const schemaError = tasksQuery.error;

  const canManage = canManageDirectives(profile);
  const canReview = canManage || canApproveDirectives(profile);
  const canCreate = profile?.role !== 'viewer' && profile?.role !== 'agency';

  const pendingTasks = tasks.filter(isPending);
  const draftTasks = canReview
    ? proposals
        .filter((p) => p.proposal_type === 'create_task')
        .map((p) => ({ ...proposalToDraftTask(p, activeAgencies), id: `proposal-${p.id}`, proposal: p }))
    : [];
  const todayCount =
    tasks.filter((t) => isWaitingReview(t) || getAlert(t, today, rules).level > 0).length +
    (canReview ? pendingTasks.length + draftTasks.length : 0);

  const refresh = () => {
    for (const key of ['tasks', 'documents', 'proposals', 'reminders', 'urges', 'agencies', 'dashboard-stats']) {
      queryClient.invalidateQueries({ queryKey: [`directive-${key}`] });
    }
    setRefreshKey((n) => n + 1);
  };

  const navigate = (params) => {
    setSearchParams(params, { replace: true });
    window.scrollTo(0, 0);
  };
  const openDetail = (id) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('open', id);
    else next.delete('open');
    setSearchParams(next, { replace: true });
  };
  const openList = (filter = '', agency = '') => {
    setExtraFilters({ keyword: '', agency });
    navigate({ tab: 'ledger', ...(filter ? { filter } : {}) });
  };
  const changeFilters = ({ quickFilter, ...rest }) => {
    setExtraFilters(rest);
    if (quickFilter !== urlFilter) setSearchParams({ tab: 'ledger', ...(quickFilter ? { filter: quickFilter } : {}) }, { replace: true });
  };

  const editTask = (t) => {
    setEditingTask(t);
    setIsTaskModalOpen(true);
  };
  const finish = (message) => {
    setDialog(null);
    savedToast(message);
    refresh();
  };
  const runNow = async (action, message) => {
    try {
      await action();
      finish(message);
    } catch (err) {
      toast.error(errorText(err));
    }
  };

  const actions = {
    open: openDetail,
    list: openList,
    review: () => navigate({ tab: 'review' }),
    documents: () => navigate({ tab: 'documents' }),
    progress: (task) => setDialog({ type: 'progress', task }),
    complete: (task) => setDialog({ type: 'complete', task }),
    urge: (agency, group) => setDialog({ type: 'urge', agency, tasks: group }),
    canUrge: (t) => getAlert(t, today, rules).level > 0 && !isUnknownAgency(t.lead_agency_name) && canUpdateDirectiveTask(profile, t),
    pause: (task) => setDialog({ type: 'pause', task }),
    stop: (task) => setDialog({ type: 'stop', task }),
    resume: (task) => runNow(() => pauseDirectiveTask({ task, paused: false, profile }), 'Đã tiếp tục theo dõi.'),
    restore: (task) => runNow(() => undoDirectiveReview(task), 'Đã đưa vào danh sách chờ duyệt.'),
    reviewTask: (task) => navigate({ tab: 'review', task: task.id }),
  };

  const handleDeleteTask = async (task) => {
    const ok = window.confirm(
      `Bạn có chắc muốn xóa nhiệm vụ chỉ đạo [${task.task_code}]?\n"${task.title}"\n\nLưu ý: Báo cáo, minh chứng riêng và lịch nhắc việc của nhiệm vụ này sẽ bị xóa theo. Nhiệm vụ nội bộ liên kết (nếu có) vẫn được giữ nguyên.`
    );
    if (!ok) return;

    setDeletingTaskId(task.id);
    try {
      await deleteDirectiveTask({ task, profile });
      if (openTaskId === task.id) openDetail(null);
      toast.success(`Đã xóa nhiệm vụ chỉ đạo [${task.task_code}]`);
      refresh();
    } catch (err) {
      toast.error(err.message || 'Không thể xóa nhiệm vụ chỉ đạo (yêu cầu quyền Lãnh đạo VP/quản trị phân hệ)');
    } finally {
      setDeletingTaskId(null);
    }
  };

  const copyBriefing = async () => {
    try {
      await navigator.clipboard.writeText(buildZaloBriefingText(tasks, rules));
      toast.success('Đã sao chép bản tin. Mở nhóm Zalo và dán vào.');
    } catch {
      toast.error('Trình duyệt không cho sao chép. Hãy thử lại.');
    }
  };

  const inSettings = ['settings', 'agencies', 'reminders'].includes(activeTab);

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-3 pb-28 sm:px-0">
      <div>
        <h1 className="sr-only">Theo dõi nhiệm vụ chỉ đạo</h1>
        <div className="flex flex-wrap justify-end gap-1">
          <Btn kind="quiet" onClick={copyBriefing}><Copy size={16} /> Chép bản tin Zalo</Btn>
          <Btn kind="quiet" aria-expanded={showGuide} onClick={() => setShowGuide((v) => !v)}><HelpCircle size={16} /> Hướng dẫn</Btn>
          <Btn kind="quiet" aria-current={inSettings ? 'page' : undefined} onClick={() => navigate({ tab: 'settings' })}><Settings size={16} /> Cài đặt</Btn>
        </div>
      </div>

      {showGuide && (
        <ol className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0f172a] sm:grid-cols-2 lg:grid-cols-4">
          {GUIDE.map(([title, text], i) => (
            <li key={title} className="text-[14px]">
              <p className="font-extrabold text-slate-800 dark:text-white">{i + 1}. {title}</p>
              <p className="mt-0.5 text-slate-600 dark:text-slate-300">{text}</p>
            </li>
          ))}
        </ol>
      )}

      <nav className="grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 dark:border-slate-800 dark:bg-[#0f172a] sm:grid-cols-4" aria-label="Các mục theo dõi nhiệm vụ">
        {TABS.map(({ id, label, icon }) => {
          const Icon = icon;
          const active = activeTab === id || (id === 'today' && activeTab === 'review');
          return (
            <button
              key={id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => (id === 'ledger' ? openList() : navigate(id === 'today' ? {} : { tab: id }))}
              className={`flex min-h-[46px] items-center justify-center gap-2 rounded-xl px-3 text-[15px] font-extrabold ${
                active ? 'bg-[#b91c1c] text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Icon size={17} className="shrink-0" />
              {label}
              {id === 'today' && todayCount > 0 && (
                <span className={`rounded-full px-2 py-0.5 text-[13px] ${active ? 'bg-white/25' : 'bg-red-100 text-red-800'}`}>{todayCount}</span>
              )}
            </button>
          );
        })}
      </nav>

      {schemaError && (
        <div className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-[14px] text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-black">Chưa đọc được dữ liệu theo dõi nhiệm vụ</p>
            <p className="mt-0.5">
              Kiểm tra kết nối mạng rồi tải lại trang. Nếu vẫn lỗi, người quản trị kiểm tra cấu trúc cơ sở dữ liệu (migration 051 và 053). Chi tiết: {schemaError.message}
            </p>
          </div>
        </div>
      )}

      {activeTab === 'today' &&
        (tasksQuery.isLoading ? (
          <p className="p-8 text-center text-[15px] text-slate-500">Đang tải dữ liệu theo dõi...</p>
        ) : (
          !schemaError && <DirectiveTodayTab tasks={tasks} draftTasks={draftTasks} urges={urgesQuery.data || {}} rules={rules} actions={actions} />
        ))}

      {activeTab === 'review' && canReview && !tasksQuery.isLoading && !agenciesQuery.isLoading && !proposalsQuery.isLoading && (
        <DirectiveReviewTab
          initialTaskId={searchParams.get('task') || ''}
          pendingTasks={pendingTasks}
          draftTasks={draftTasks}
          agencies={agencies}
          profiles={profiles}
          documents={documents}
          rules={rules}
          onChanged={refresh}
          onEdit={editTask}
          onBack={() => navigate({})}
        />
      )}

      {activeTab === 'ledger' && (
        <DirectiveTaskList
          tasks={tasks}
          isLoading={tasksQuery.isLoading}
          rules={rules}
          filters={{ ...extraFilters, quickFilter: urlFilter }}
          onFiltersChange={changeFilters}
          canCreate={canCreate}
          onCreate={() => editTask(null)}
          onOpen={openDetail}
          onReview={canReview && pendingTasks.length + draftTasks.length > 0 ? actions.review : null}
        >
          <DirectiveFullLedger
            agencies={agencies}
            profiles={profiles}
            onOpenDetail={openDetail}
            onCreateNew={() => editTask(null)}
            onAssignSpecialist={setAssigningTask}
            onDeleteTask={handleDeleteTask}
            deletingTaskId={deletingTaskId}
            onRefresh={refresh}
          />
        </DirectiveTaskList>
      )}

      {activeTab === 'documents' && (
        <DirectiveSourceTab
          documents={documents}
          proposals={proposals}
          tasks={tasks}
          chains={chainsQuery.data || []}
          isLoading={documentsQuery.isLoading}
          onChanged={refresh}
          onOpenTask={openDetail}
          onReview={actions.review}
        />
      )}

      {activeTab === 'reports' && (
        <>
          <DirectivePeriodReport tasks={tasks} rules={rules} />
          <Fold title="Mẫu báo cáo khác: hằng ngày, theo cơ quan, theo chuyên viên">
            <DirectiveReportsTab onOpenTask={openDetail} />
          </Fold>
        </>
      )}

      {inSettings && (
        <DirectiveSettingsTab
          rules={rules}
          rulesReady={!rulesQuery.isLoading}
          agencies={agencies}
          profiles={profiles}
          reminders={remindersQuery.data || []}
          onChanged={refresh}
          onOpenTask={openDetail}
          showReminders={activeTab === 'reminders'}
        />
      )}

      <DirectiveDetailDrawer
        taskId={openTaskId}
        onClose={() => openDetail(null)}
        profiles={profiles}
        onEditTask={editTask}
        onChanged={refresh}
        actions={actions}
        rules={rules}
        refreshKey={refreshKey}
      />

      <DirectiveTaskModal
        isOpen={isTaskModalOpen}
        onClose={() => setIsTaskModalOpen(false)}
        initialTask={editingTask}
        agencies={agencies}
        profiles={profiles}
        documents={documents}
        onSaved={refresh}
      />

      <AssignSpecialistModal
        isOpen={Boolean(assigningTask)}
        onClose={() => setAssigningTask(null)}
        directiveTask={assigningTask}
        profiles={profiles}
        onAssigned={refresh}
      />

      {dialog?.type === 'progress' && (
        <ProgressDialog task={dialog.task} rules={rules} onClose={() => setDialog(null)} onDone={finish} onComplete={() => actions.complete(dialog.task)} />
      )}
      {dialog?.type === 'complete' && (
        <CompleteTaskDialog task={dialog.task} agencies={activeAgencies} onClose={() => setDialog(null)} onDone={finish} />
      )}
      {dialog?.type === 'urge' && (
        <UrgeDialog agency={dialog.agency} tasks={dialog.tasks} rules={rules} onClose={() => setDialog(null)} onDone={finish} />
      )}
      {dialog?.type === 'pause' && (
        <ReasonDialog
          title="Tạm dừng theo dõi"
          subject={dialog.task.title}
          suggestions={['Chờ cấp trên hướng dẫn', 'Chờ ý kiến Thường trực']}
          confirmLabel="Tạm dừng"
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await pauseDirectiveTask({ task: dialog.task, paused: true, reason, profile });
            finish('Đã tạm dừng.');
          }}
        />
      )}
      {dialog?.type === 'stop' && (
        <ReasonDialog
          title="Dừng theo dõi"
          subject={dialog.task.title}
          suggestions={SKIP_REASONS}
          confirmLabel="Dừng theo dõi"
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await stopDirectiveTask({ task: dialog.task, reason, profile });
            finish('Đã dừng theo dõi.');
          }}
          onComplete={() => actions.complete(dialog.task)}
        />
      )}
    </div>
  );
}
