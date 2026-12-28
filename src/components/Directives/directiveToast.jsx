import toast from 'react-hot-toast';

// Mỗi lúc chỉ hiện một thông báo, nút Hoàn tác luôn thuộc về thao tác vừa làm
const TOAST_ID = 'directive-saved';

/** Thông báo đã lưu, kèm nút Hoàn tác khi thao tác có thể trả lại như cũ */
export function savedToast(message, onUndo) {
  if (!onUndo) return toast.success(message, { id: TOAST_ID, duration: 4000 });
  return toast.success(
    (t) => (
      <span className="flex items-center gap-3">
        <span>{message}</span>
        <button
          type="button"
          className="whitespace-nowrap font-bold text-red-700 underline"
          onClick={() => {
            toast.dismiss(t.id);
            onUndo();
          }}
        >
          Hoàn tác
        </button>
      </span>
    ),
    { id: TOAST_ID, duration: 9000 }
  );
}
