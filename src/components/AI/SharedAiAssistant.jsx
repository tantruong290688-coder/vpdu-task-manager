import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import {
  Sparkles, X, Send, Loader2, ExternalLink, RotateCcw, ShieldCheck, Bot,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { askSharedAiAssistant } from '../../services/directiveService';

const QUICK_PROMPTS = [
  'Hôm nay Văn phòng Đảng ủy cần thực hiện những nhiệm vụ gì?',
  'Những kết luận nào của Ban Thường vụ Đảng ủy chưa được thực hiện đầy đủ?',
  'UBND xã còn những nhiệm vụ nào quá hạn?',
  'Chuyên viên nào đang được giao theo dõi các nhiệm vụ quá hạn này?',
  'Những nhiệm vụ nào đã có báo cáo nhưng chưa đủ minh chứng?',
  'Các cơ quan, đơn vị đang gặp khó khăn, vướng mắc gì?',
  'Hãy tổng hợp những nội dung cần báo cáo Thường trực Đảng ủy.',
  'Hãy dự thảo văn bản đôn đốc các nhiệm vụ quá hạn.',
  'Hãy đánh giá kết quả thực hiện kết luận của cuộc họp gần nhất.',
  'Hãy đề xuất nhiệm vụ trọng tâm của Văn phòng trong tuần tới.',
];

export default function SharedAiAssistant() {
  const { profile } = useAuth();
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        'Xin chào! Tôi là **Trợ lý AI dùng chung của Văn phòng Đảng ủy xã Trà Bồng**.\n\nTôi có thể tra cứu đồng thời **Nhiệm vụ nội bộ Văn phòng** và **Nhiệm vụ chỉ đạo của Đảng ủy** trong phạm vi phân quyền của đồng chí (tách bạch số liệu, có liên kết tới từng hồ sơ, văn bản và minh chứng).',
      references: [],
    },
  ]);

  const scrollRef = useRef(null);

  const sendQuestion = async (text) => {
    const q = (text ?? input).trim();
    if (!q || loading) return;

    const nextHistory = [...messages, { role: 'user', content: q }];
    setMessages(nextHistory);
    setInput('');
    setLoading(true);

    setTimeout(() => {
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
    }, 50);

    try {
      const res = await askSharedAiAssistant({
        question: q,
        history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.answer || 'Chưa có phản hồi.',
          references: res.references || [],
          suggestedFollowups: res.suggestedFollowups || [],
        },
      ]);
    } catch (err) {
      toast.error(err.message || 'Lỗi kết nối Trợ lý AI');
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `⚠️ Không thể kết nối Trợ lý AI lúc này: ${err.message}. Đồng chí vẫn có thể tra cứu trực tiếp tại Sổ theo dõi nhiệm vụ chỉ đạo hoặc Danh sách nhiệm vụ nội bộ.`,
          references: [],
        },
      ]);
    } finally {
      setLoading(false);
      setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 100);
    }
  };

  const handleOpenLink = (url) => {
    if (!url) return;
    setIsOpen(false);
    navigate(url);
  };

  if (!profile) return null;

  return (
    <>
      {/* Floating Launcher Button (positioned cleanly above ChatLauncher on bottom-right) */}
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          title="Trợ lý AI Văn phòng Đảng ủy"
          className="fixed bottom-20 right-4 sm:right-6 z-40 flex items-center gap-2 px-3.5 py-2.5 rounded-full bg-gradient-to-r from-[#b91c1c] to-indigo-700 hover:from-[#991b1b] hover:to-indigo-800 text-white shadow-xl hover:shadow-2xl transition-all hover:scale-105 active:scale-95 border border-white/20"
        >
          <Sparkles size={18} />
          <span className="text-[12px] font-black hidden sm:inline">Trợ lý AI VPĐU</span>
        </button>
      )}

      {/* Slide-over Assistant Drawer */}
      {isOpen && (
        <div className="fixed inset-0 z-[75] bg-slate-900/40 backdrop-blur-[2px] flex justify-end" onClick={() => setIsOpen(false)}>
          <div
            className="w-full max-w-xl bg-white dark:bg-[#0f172a] h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-5 py-4 bg-gradient-to-r from-[#b91c1c] to-indigo-800 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center">
                  <Bot size={20} />
                </div>
                <div>
                  <h3 className="text-[15px] font-black">Trợ lý AI Dùng chung VPĐU</h3>
                  <p className="text-[11px] text-red-100 flex items-center gap-1">
                    <ShieldCheck size={12} /> Truy xuất đúng phân quyền • Nội bộ & Chỉ đạo tách bạch
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() =>
                    setMessages([
                      {
                        role: 'assistant',
                        content: 'Đã làm mới phiên hội thoại. Đồng chí cần tra cứu hoặc tham mưu nội dung gì?',
                        references: [],
                      },
                    ])
                  }
                  className="p-2 rounded-xl bg-white/15 hover:bg-white/25"
                  title="Làm mới hội thoại"
                >
                  <RotateCcw size={15} />
                </button>
                <button onClick={() => setIsOpen(false)} className="p-2 rounded-xl bg-white/15 hover:bg-white/25">
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Quick Prompt Chips */}
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900/60 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto shrink-0">
              {QUICK_PROMPTS.map((qp, idx) => (
                <button
                  key={idx}
                  disabled={loading}
                  onClick={() => sendQuestion(qp)}
                  className="px-3 py-1.5 rounded-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-red-400 hover:text-[#b91c1c] text-[11px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap transition-colors"
                >
                  {qp}
                </button>
              ))}
            </div>

            {/* Messages */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
              {messages.map((msg, idx) => (
                <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-3 text-[13px] ${
                      msg.role === 'user'
                        ? 'bg-[#b91c1c] text-white rounded-br-sm font-medium'
                        : 'bg-slate-100 dark:bg-slate-800/80 text-slate-800 dark:text-slate-100 rounded-bl-sm border border-slate-200/70 dark:border-slate-700'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <div className="space-y-3">
                        <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                          <ReactMarkdown>{msg.content}</ReactMarkdown>
                        </div>

                        {/* Clickable References to Tasks / Directives / Documents / Evidences */}
                        {msg.references?.length > 0 && (
                          <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5">
                            <p className="text-[10px] font-black uppercase text-slate-400">Liên kết hồ sơ, văn bản căn cứ:</p>
                            <div className="flex flex-wrap gap-1.5">
                              {msg.references.map((ref, rIdx) => (
                                <button
                                  key={rIdx}
                                  onClick={() => handleOpenLink(ref.url)}
                                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 text-[11px] font-bold flex items-center gap-1 text-left"
                                >
                                  <span>{ref.code ? `[${ref.code}] ` : ''}{ref.label}</span>
                                  <ExternalLink size={11} className="shrink-0" />
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Follow-ups */}
                        {msg.suggestedFollowups?.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {msg.suggestedFollowups.map((f, fIdx) => (
                              <button
                                key={fIdx}
                                onClick={() => sendQuestion(f)}
                                className="px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-semibold hover:bg-indigo-100"
                              >
                                ↳ {f}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {loading && (
                <div className="flex justify-start">
                  <div className="px-4 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-[12px] font-bold flex items-center gap-2">
                    <Loader2 size={15} className="animate-spin text-[#b91c1c]" />
                    Đang truy vấn dữ liệu CSDL theo quyền & tổng hợp...
                  </div>
                </div>
              )}
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendQuestion();
              }}
              className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0f172a] flex items-center gap-2 shrink-0"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Hỏi về nhiệm vụ hôm nay, kết luận BTV, nhiệm vụ quá hạn, dự thảo đôn đốc..."
                className="flex-1 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[13px] focus:outline-none focus:ring-2 focus:ring-red-500/30"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="px-4 py-2.5 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white font-bold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send size={15} />
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
