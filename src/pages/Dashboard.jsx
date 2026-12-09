import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RotateCcw, Filter, Pin, Hourglass, Rocket, CheckSquare, AlertCircle, AlertTriangle, Smartphone, Flag, PieChart, Clock, BarChart3, Landmark, FileSearch, FileUp, UserX, MessageSquareWarning, ArrowRight } from 'lucide-react';
import { PieChart as RechartsPie, Pie, Cell, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useDashboardStats } from '../hooks/useDashboardStats';
import { useDirectiveDashboardStats } from '../hooks/useDirectives';
import { useTasks } from '../hooks/useTasks';
import { useNotifications } from '../hooks/useNotifications';
import { useAuth } from '../context/AuthContext';
import MyDayWidget from '../components/Dashboard/MyDayWidget';
import RiskTasksWidget from '../components/Dashboard/RiskTasksWidget';
import WeatherWidget from '../components/Dashboard/WeatherWidget';
import { getUserAvatar } from '../utils/avatarHelper';

function getDirectivePeriodDates(preset) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (preset === 'month') {
    return {
      startDate: `${y}-${String(m).padStart(2, '0')}-01`,
      endDate: new Date(y, m, 0).toISOString().slice(0, 10),
    };
  }
  if (preset === 'quarter') {
    const q = Math.ceil(m / 3);
    return {
      startDate: `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`,
      endDate: new Date(y, q * 3, 0).toISOString().slice(0, 10),
    };
  }
  if (preset === 'year') {
    return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
  }
  return { startDate: '', endDate: '' };
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const [dirPeriodPreset, setDirPeriodPreset] = useState('all');
  const [dirStartDate, setDirStartDate] = useState('');
  const [dirEndDate, setDirEndDate] = useState('');

  const { data: statsData, isLoading: isStatsLoading, refetch: refetchStats } = useDashboardStats(profile?.id, profile?.role);
  const { data: dirStats, refetch: refetchDirStats } = useDirectiveDashboardStats({
    startDate: dirStartDate || null,
    endDate: dirEndDate || null,
    enabled: Boolean(profile?.id),
  });
  
  const { data: tasksData } = useTasks({ 
    filters: {}, 
    sortConfig: {}, 
    currentPage: 1, 
    pathname: '/all-tasks', // Dashboard luôn đồng bộ với "Tất cả nhiệm vụ" (đã được lọc theo quyền)
    profileId: profile?.id,
    role: profile?.role
  });

  const { notifications } = useNotifications({ filter: 'unread', limit: 5 });

  const stats   = statsData?.stats   ?? { total: 0, notStarted: 0, inProgress: 0, completed: 0, overdue: 0, dueSoon: 0, pendingEval: 0, pendingFinal: 0, finalized: 0, completionRate: '0', onTimeRate: '0' };
  const pieData = statsData?.pieData ?? [{ name: 'Trống', value: 1, color: '#e2e8f0' }];
  const barData = statsData?.barData ?? [{ name: 'Trống', value: 0 }];

  const tasks = tasksData?.tasks ?? [];

  const handleRefresh = () => {
    refetchStats();
    refetchDirStats();
  };

  const handleDirPeriodPreset = (preset) => {
    setDirPeriodPreset(preset);
    if (preset === 'custom') return;
    const { startDate, endDate } = getDirectivePeriodDates(preset);
    setDirStartDate(startDate);
    setDirEndDate(endDate);
  };

  const smartAlerts = [
    { label: 'Cần xử lý hôm nay', value: dirStats?.dueToday ?? 0, color: 'text-rose-600 bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900', icon: Clock, to: '/directives?filter=due_today' },
    { label: 'Sắp đến hạn (≤2 ngày)', value: dirStats?.dueSoon2d ?? 0, color: 'text-amber-700 bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900', icon: AlertTriangle, to: '/directives?filter=due_soon' },
    { label: 'Nhiệm vụ quá hạn', value: dirStats?.overdue ?? 0, color: 'text-red-700 bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900', icon: AlertCircle, to: '/directives?filter=overdue' },
    { label: 'Chờ kiểm tra kết quả', value: dirStats?.pendingReview ?? 0, color: 'text-violet-700 bg-violet-50 dark:bg-violet-950/30 border-violet-200 dark:border-violet-900', icon: FileSearch, to: '/directives?filter=pending_review' },
    { label: 'Văn bản mới chờ phân tích', value: dirStats?.pendingDocuments ?? 0, color: 'text-indigo-700 bg-indigo-50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-900', icon: FileUp, to: '/directives?tab=documents' },
    { label: 'Chưa giao CV theo dõi', value: dirStats?.unassignedSpecialist ?? 0, color: 'text-sky-700 bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900', icon: UserX, to: '/directives?filter=unassigned' },
    { label: 'Khó khăn cần báo cáo LĐ', value: dirStats?.hasDifficulties ?? 0, color: 'text-orange-700 bg-orange-50 dark:bg-orange-950/30 border-orange-200 dark:border-orange-900', icon: MessageSquareWarning, to: '/directives?filter=difficulties' },
  ];

  const executionCards = [
    { label: 'Tổng số nhiệm vụ', value: stats.total,      desc: 'Tổng số dòng nhiệm vụ trong phạm vi đang xem.', icon: Pin,          iconBg: 'bg-cyan-50',    iconColor: 'text-cyan-500',    filter: '' },
    { label: 'Chưa bắt đầu',     value: stats.notStarted, desc: 'Những việc chưa khởi động.',                    icon: Hourglass,     iconBg: 'bg-slate-50',   iconColor: 'text-slate-500',   filter: 'pending' },
    { label: 'Đang thực hiện',   value: stats.inProgress, desc: 'Nhiệm vụ đang được xử lý.',                     icon: Rocket,        iconBg: 'bg-blue-50',    iconColor: 'text-blue-500',    filter: 'in_progress' },
    { label: 'Quá hạn',          value: stats.overdue,    desc: 'Cần ưu tiên xử lý.',                            icon: AlertCircle,   iconBg: 'bg-red-50',     iconColor: 'text-red-500',     filter: 'overdue' },
    { label: 'Sắp đến hạn',      value: stats.dueSoon,    desc: 'Cần đôn đốc trong ngắn hạn.',                    icon: AlertTriangle, iconBg: 'bg-yellow-50',  iconColor: 'text-yellow-500',  filter: 'due_soon' },
  ];

  const evaluationCards = [
    { label: 'Đã hoàn thành',    value: stats.completed,  desc: 'Đã hoàn thành theo trạng thái.',                icon: CheckSquare,   iconBg: 'bg-green-50',   iconColor: 'text-green-500',   filter: 'completed' },
    { label: 'Chờ tự đánh giá',  value: stats.pendingEval, desc: 'Cán bộ chưa tự chấm điểm.',                     icon: Smartphone,    iconBg: 'bg-amber-50',   iconColor: 'text-amber-500',   filter: 'pending_eval' },
    { label: 'Đang đợi duyệt',   value: stats.pendingFinal,desc: 'Đang chờ lãnh đạo duyệt điểm.',                 icon: Flag,          iconBg: 'bg-purple-50',  iconColor: 'text-purple-500',  filter: 'pending_final' },
    { label: 'Đã chốt kết quả',  value: stats.finalized,   desc: 'Nhiệm vụ đã được chốt kết quả.',                icon: CheckSquare,   iconBg: 'bg-emerald-50', iconColor: 'text-emerald-500', filter: 'finalized' },
    { label: 'Tỷ lệ đúng hạn',   value: stats.onTimeRate + '%', desc: 'Trên số nhiệm vụ đã hoàn thành.',         icon: Clock,         iconBg: 'bg-sky-50',     iconColor: 'text-sky-500',     filter: '' },
  ];

  const handleCardClick = (filter) => {
    if (filter) navigate(`/all-tasks?filter=${filter}`);
    else navigate('/all-tasks');
  };

  const handleBarClick = (data) => {
    if (data && data.name) {
      navigate(`/all-tasks?filter=area_${data.name}`);
    }
  };

  return (
    <div className="space-y-4 px-4 sm:px-0">
      {/* Welcome Header - Optimized for Viewer/Admin (Compact Version) */}
      <div className="bg-gradient-to-r from-blue-700 to-indigo-800 rounded-[24px] p-4 md:p-6 text-white shadow-lg relative overflow-hidden mb-4 flex flex-col md:flex-row items-center gap-4 md:gap-8">
        <div className="absolute top-0 right-0 w-48 h-48 bg-white/10 rounded-full -mr-24 -mt-24 blur-3xl"></div>
        
        {/* Profile Avatar in Header (Smaller) */}
        <div className="relative shrink-0">
          <div className="w-16 h-16 md:w-20 md:h-20 rounded-full border-2 border-white/20 p-1 bg-white/10 backdrop-blur-md overflow-hidden shadow-xl">
              <img
                src={getUserAvatar(profile)}
                alt="Avatar"
                className="w-full h-full object-cover rounded-full"
                onError={(e) => {
                  // Nếu ảnh lỗi, rơi về ui-avatars sinh từ tên
                  e.target.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(profile?.full_name || 'User')}&background=fff&color=1d4ed8&size=256`;
                }}
              />
          </div>
        </div>

        <div className="relative z-10 text-center md:text-left flex-1">
          <h1 className="text-xl md:text-2xl font-black mb-1">
            {profile?.role === 'viewer' 
              ? `Xin chào! đồng chí ${profile?.full_name}`
              : `Xin chào, ${profile?.full_name}!`}
          </h1>
          
          <div className="flex flex-col md:flex-row md:items-center gap-1 md:gap-4">
            {profile?.position && (
              <p className="text-yellow-300 text-[11px] md:text-[13px] font-black uppercase tracking-wide drop-shadow-md">
                {profile.position}
              </p>
            )}
            <p className="text-blue-100 text-[11px] md:text-[13px] font-medium opacity-80 leading-tight">
              {profile?.role === 'viewer'
                ? 'Báo cáo tổng hợp tiến độ mới nhất.'
                : 'Hệ thống quản trị nhiệm vụ đã sẵn sàng.'}
            </p>
          </div>
        </div>

        {/* Widget thời tiết xã Trà Bồng - góc phải */}
        <WeatherWidget />
      </div>

      {/* Cảnh báo Rủi ro */}
      <RiskTasksWidget tasks={tasks} profile={profile} />

      {/* Chỉ báo Realtime đang hoạt động */}
      <div className="flex gap-2 items-center mb-1">
        <button onClick={handleRefresh} className="flex-1 md:flex-none justify-center bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded-xl flex items-center gap-2 text-[12px] md:text-[14px] font-bold transition-colors shadow-sm">
          <RotateCcw size={14} strokeWidth={3} className={isStatsLoading ? 'animate-spin' : ''} />
          <span>Làm mới</span>
        </button>
        
        <div className="flex-[1.5] md:flex-none bg-green-50 dark:bg-green-500/10 border border-green-100 dark:border-green-500/20 px-3 py-2 rounded-xl flex items-center gap-2 overflow-hidden shadow-sm">
          <div className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse shrink-0" />
          <span className="text-green-700 dark:text-green-400 text-[11px] md:text-[13px] font-bold truncate">Đồng bộ Realtime</span>
        </div>
      </div>

      {/* Cụm I: Quản lý Thực hiện (Khu vực A: Nhiệm vụ nội bộ Văn phòng) */}
      <div className="mt-8 mb-4">
        <div className="flex items-center gap-3 mb-4">
          <div className="h-6 w-1.5 bg-blue-600 rounded-full"></div>
          <h2 className="text-[15px] md:text-[17px] font-black text-slate-800 dark:text-slate-100 uppercase tracking-wider">
            A. Nhiệm vụ nội bộ Văn phòng — I. Quản lý Thực hiện
          </h2>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-5 gap-2.5 md:gap-4">
          {executionCards.map((card, idx) => (
            <div 
              key={idx} 
              onClick={() => handleCardClick(card.filter)}
              className="group bg-white dark:bg-[#0f172a] p-3.5 md:p-5 rounded-[22px] border border-slate-200 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-blue-400 dark:hover:border-blue-500 transition-all cursor-pointer relative overflow-hidden"
            >
              <div className={`w-9 h-9 md:w-12 md:h-12 ${card.iconBg} dark:bg-slate-800/50 rounded-xl md:rounded-2xl flex items-center justify-center mb-2 md:mb-4 group-hover:scale-110 transition-transform`}>
                <card.icon size={18} className={card.iconColor} />
              </div>
              <div className="flex items-baseline gap-1">
                 <h4 className="text-xl md:text-3xl font-black text-slate-800 dark:text-white leading-tight">{card.value}</h4>
                 <span className="text-[10px] md:text-[12px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-tight">Việc</span>
              </div>
              <p className="text-[12px] md:text-[14px] font-black text-slate-600 dark:text-slate-300 mt-0.5 truncate">{card.label}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Cụm II: Quy trình Đánh giá */}
      <div className="mt-10 mb-4">
        <div className="flex items-center gap-3 mb-4">
          <div className="h-6 w-1.5 bg-emerald-600 rounded-full"></div>
          <h2 className="text-[15px] md:text-[17px] font-black text-slate-800 dark:text-slate-100 uppercase tracking-wider">II. Quy trình Đánh giá</h2>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-5 gap-2.5 md:gap-4">
          {evaluationCards.map((card, idx) => (
            <div 
              key={idx} 
              onClick={() => handleCardClick(card.filter)}
              className="group bg-white dark:bg-[#0f172a] p-3.5 md:p-5 rounded-[22px] border border-slate-100 dark:border-slate-800 shadow-sm hover:shadow-md hover:border-blue-200 dark:hover:border-blue-800 transition-all cursor-pointer overflow-hidden"
            >
              <div className={`w-9 h-9 md:w-12 md:h-12 ${card.iconBg} dark:bg-slate-800/50 rounded-xl md:rounded-2xl flex items-center justify-center mb-2 md:mb-4 group-hover:scale-110 transition-transform`}>
                <card.icon size={18} className={card.iconColor} />
              </div>
              <h4 className="text-xl md:text-2xl font-black text-slate-800 dark:text-white leading-tight">{card.value}</h4>
              <p className="text-[12px] md:text-[14px] font-black text-slate-600 dark:text-slate-300 mt-0.5 truncate">{card.label}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Biểu đồ */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-6">
        <div className="bg-white dark:bg-[#0f172a] p-5 md:p-8 rounded-[32px] border border-slate-100 dark:border-slate-800 shadow-sm">
          <div className="flex items-center gap-3 mb-6 md:mb-8">
            <div className="w-10 h-10 rounded-2xl bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center">
              <PieChart size={20} className="text-blue-600" />
            </div>
            <h3 className="text-[16px] md:text-[18px] font-black text-slate-800 dark:text-slate-100 uppercase tracking-tight">Tỷ lệ Trạng thái</h3>
          </div>
          <div className="h-[250px] md:h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <RechartsPie>
                <Pie
                  data={pieData}
                  cx="50%"
                  cy="50%"
                  innerRadius={window.innerWidth < 768 ? 60 : 80}
                  outerRadius={window.innerWidth < 768 ? 90 : 120}
                  paddingAngle={8}
                  dataKey="value"
                  stroke="none"
                  onClick={(data) => handleCardClick(data.filter)}
                  className="cursor-pointer"
                >
                  {pieData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip 
                  contentStyle={{ 
                    borderRadius: '16px', 
                    border: 'none', 
                    boxShadow: '0 10px 25px -5px rgba(0,0,0,0.1)',
                    fontSize: '13px',
                    fontWeight: '700'
                  }} 
                />
              </RechartsPie>
            </ResponsiveContainer>
          </div>
          <div className="grid grid-cols-2 gap-3 mt-6">
            {pieData.map((item, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }} />
                <span className="text-[12px] md:text-[13px] font-bold text-slate-600 dark:text-slate-400 truncate">{item.name}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white dark:bg-[#0f172a] p-5 md:p-8 rounded-[32px] border border-slate-100 dark:border-slate-800 shadow-sm">
          <div className="flex items-center gap-3 mb-6 md:mb-8">
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-900/30 flex items-center justify-center">
              <BarChart3 size={20} className="text-indigo-600" />
            </div>
            <h3 className="text-[16px] md:text-[18px] font-black text-slate-800 dark:text-slate-100 uppercase tracking-tight">Nhiệm vụ theo Phân loại</h3>
          </div>
          <div className="h-[300px] md:h-[350px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={barData} margin={{ top: 20, right: 30, left: 0, bottom: 60 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis 
                  dataKey="name" 
                  angle={-45} 
                  textAnchor="end" 
                  interval={0} 
                  height={80} 
                  tick={{ fontSize: 11, fontWeight: 700, fill: '#94a3b8' }} 
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis 
                   tick={{ fontSize: 11, fontWeight: 700, fill: '#94a3b8' }} 
                   axisLine={false}
                   tickLine={false}
                />
                <Tooltip 
                  cursor={{ fill: '#f8fafc' }}
                  contentStyle={{ 
                    borderRadius: '16px', 
                    border: 'none', 
                    boxShadow: '0 10px 25px -5px rgba(0,0,0,0.1)',
                    fontSize: '12px',
                    fontWeight: '700'
                  }} 
                />
                <Bar 
                  dataKey="value" 
                  fill="#6366f1" 
                  radius={[8, 8, 0, 0]} 
                  barSize={window.innerWidth < 768 ? 20 : 35} 
                  onClick={handleBarClick}
                  className="cursor-pointer"
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* KHU VỰC B: TÌNH HÌNH THỰC HIỆN NHIỆM VỤ CHỈ ĐẠO CỦA ĐẢNG ỦY (Mục 12) */}
      {/* Thống kê độc lập hoàn toàn với nhiệm vụ nội bộ — KHÔNG cộng trùng lặp */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <div className="mt-10 pt-6 border-t-2 border-slate-200/80 dark:border-slate-800 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-7 w-1.5 bg-[#b91c1c] rounded-full"></div>
            <div>
              <h2 className="text-[16px] md:text-[18px] font-black text-slate-800 dark:text-slate-100 uppercase tracking-wider flex items-center gap-2">
                <Landmark size={18} className="text-[#b91c1c]" />
                B. Tình hình thực hiện nhiệm vụ chỉ đạo của Đảng ủy
              </h2>
              <p className="text-[11px] text-slate-500 font-medium">
                Thống kê riêng theo cơ quan, đơn vị & chủ thể giao nhiệm vụ (tách bạch nhiệm vụ nội bộ Văn phòng).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-white dark:bg-[#0f172a] p-1 rounded-xl border border-slate-200 dark:border-slate-800">
              {[
                { id: 'all', label: 'Tất cả' },
                { id: 'month', label: 'Tháng' },
                { id: 'quarter', label: 'Quý' },
                { id: 'year', label: 'Năm' },
                { id: 'custom', label: 'Tùy chọn' },
              ].map((p) => (
                <button
                  key={p.id}
                  onClick={() => handleDirPeriodPreset(p.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                    dirPeriodPreset === p.id
                      ? 'bg-[#b91c1c] text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {dirPeriodPreset === 'custom' && (
              <div className="flex items-center gap-1 text-[11px]">
                <input
                  type="date"
                  value={dirStartDate}
                  onChange={(e) => setDirStartDate(e.target.value)}
                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <span>→</span>
                <input
                  type="date"
                  value={dirEndDate}
                  onChange={(e) => setDirEndDate(e.target.value)}
                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            )}
            <button
              onClick={() => navigate('/directives')}
              className="px-3.5 py-2 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[12px] font-bold flex items-center gap-1.5 shadow-sm"
            >
              Mở sổ theo dõi <ArrowRight size={14} />
            </button>
          </div>
        </div>

        {/* Bảng cảnh báo thông minh 7 chỉ báo (click mở thẳng danh sách lọc) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
          {smartAlerts.map((al, idx) => {
            const Icon = al.icon;
            return (
              <button
                key={idx}
                onClick={() => navigate(al.to)}
                className={`p-3.5 rounded-2xl border text-left transition-all hover:shadow-md hover:-translate-y-0.5 ${al.color}`}
              >
                <div className="flex items-center justify-between mb-2">
                  <Icon size={17} />
                  <span className="text-xl font-black">{al.value}</span>
                </div>
                <p className="text-[11px] font-extrabold leading-tight">{al.label}</p>
              </button>
            );
          })}
        </div>

        {/* Thẻ tổng quan nhiệm vụ chỉ đạo */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div onClick={() => navigate('/directives')} className="cursor-pointer bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-red-400 transition-all shadow-sm">
            <p className="text-[11px] font-bold uppercase text-slate-400">Tổng nhiệm vụ chỉ đạo</p>
            <p className="text-2xl font-black text-slate-800 dark:text-white mt-1">{dirStats?.total ?? 0}</p>
          </div>
          <div onClick={() => navigate('/directives')} className="cursor-pointer bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-blue-400 transition-all shadow-sm">
            <p className="text-[11px] font-bold uppercase text-slate-400">Đang theo dõi</p>
            <p className="text-2xl font-black text-blue-600 mt-1">{dirStats?.activeTotal ?? 0}</p>
          </div>
          <div onClick={() => navigate('/directives?filter=closed')} className="cursor-pointer bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-emerald-400 transition-all shadow-sm">
            <p className="text-[11px] font-bold uppercase text-slate-400">Hoàn thành / Kết thúc</p>
            <p className="text-2xl font-black text-emerald-600 mt-1">{dirStats?.completedTotal ?? 0}</p>
          </div>
          <div onClick={() => navigate('/directives?tab=reports')} className="cursor-pointer bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-sky-400 transition-all shadow-sm">
            <p className="text-[11px] font-bold uppercase text-slate-400">Tỷ lệ hoàn thành chỉ đạo</p>
            <p className="text-2xl font-black text-sky-600 mt-1">
              {dirStats?.total > 0 ? ((dirStats.completedTotal / dirStats.total) * 100).toFixed(1) : '0'}%
            </p>
          </div>
        </div>

        {/* Thống kê theo Cơ quan, đơn vị & Chủ thể giao nhiệm vụ */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white dark:bg-[#0f172a] p-5 rounded-[24px] border border-slate-200 dark:border-slate-800 shadow-sm">
            <h3 className="text-[14px] font-black text-slate-800 dark:text-white uppercase mb-3">
              Thống kê theo Cơ quan, đơn vị thực hiện
            </h3>
            {(dirStats?.byAgency || []).length === 0 ? (
              <p className="text-[12px] text-slate-400 italic py-6 text-center">Chưa có dữ liệu nhiệm vụ chỉ đạo trong khoảng thời gian chọn.</p>
            ) : (
              <div className="space-y-2.5">
                {dirStats.byAgency.slice(0, 8).map((ag, i) => {
                  const pct = ag.total > 0 ? Math.round((ag.completed / ag.total) * 100) : 0;
                  return (
                    <div key={i} className="space-y-1">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-bold text-slate-700 dark:text-slate-200 truncate pr-2">{ag.name}</span>
                        <span className="shrink-0 font-bold text-slate-500">
                          <strong className="text-emerald-600">{ag.completed}</strong>/{ag.total} HT
                          {ag.overdue > 0 && <span className="text-red-600 ml-1.5">({ag.overdue} quá hạn)</span>}
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-[#b91c1c] rounded-full transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-[#0f172a] p-5 rounded-[24px] border border-slate-200 dark:border-slate-800 shadow-sm">
            <h3 className="text-[14px] font-black text-slate-800 dark:text-white uppercase mb-3">
              Thống kê theo Chủ thể giao nhiệm vụ
            </h3>
            {(dirStats?.byIssuer || []).length === 0 ? (
              <p className="text-[12px] text-slate-400 italic py-6 text-center">Chưa có dữ liệu chủ thể giao nhiệm vụ.</p>
            ) : (
              <div className="space-y-2.5">
                {dirStats.byIssuer.map((isr, i) => {
                  const pct = isr.total > 0 ? Math.round((isr.completed / isr.total) * 100) : 0;
                  return (
                    <div key={i} className="space-y-1">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-bold text-slate-700 dark:text-slate-200">{isr.name}</span>
                        <span className="font-bold text-slate-500">
                          <strong className="text-blue-600">{isr.completed}</strong>/{isr.total} HT
                          {isr.overdue > 0 && <span className="text-red-600 ml-1.5">({isr.overdue} quá hạn)</span>}
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-indigo-600 rounded-full transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
