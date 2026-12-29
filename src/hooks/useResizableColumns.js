import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Hook kéo giãn độ rộng cột bảng (resizable columns) có lưu vào localStorage.
 * - Kéo mép phải tiêu đề cột để tăng/giảm độ rộng.
 * - Nhấp đúp (double-click) vào mép cột để đặt lại độ rộng mặc định cho cột đó.
 */
export function useResizableColumns(storageKey, defaultWidths, minWidths = {}) {
  const [widths, setWidths] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          return { ...defaultWidths, ...parsed };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { ...defaultWidths };
  });

  const [resizingCol, setResizingCol] = useState(null);
  const dragRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(widths));
    } catch {
      // ignore storage errors
    }
  }, [storageKey, widths]);

  const startResize = useCallback(
    (colKey, e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = widths[colKey] ?? defaultWidths[colKey] ?? 140;
      const minW = minWidths[colKey] ?? 52;
      const maxW = 900;

      dragRef.current = { colKey, startX, startWidth, minW, maxW };
      setResizingCol(colKey);

      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const handleMove = (moveEvt) => {
        if (!dragRef.current) return;
        const delta = moveEvt.clientX - dragRef.current.startX;
        const nextW = Math.max(dragRef.current.minW, Math.min(dragRef.current.maxW, dragRef.current.startWidth + delta));
        const key = dragRef.current.colKey;
        setWidths((prev) => (prev[key] === nextW ? prev : { ...prev, [key]: Math.round(nextW) }));
      };

      const handleUp = () => {
        dragRef.current = null;
        setResizingCol(null);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
      };

      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    },
    [widths, defaultWidths, minWidths]
  );

  const resetColumn = useCallback(
    (colKey) => {
      setWidths((prev) => ({ ...prev, [colKey]: defaultWidths[colKey] }));
    },
    [defaultWidths]
  );

  const resetAll = useCallback(() => {
    setWidths({ ...defaultWidths });
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
  }, [defaultWidths, storageKey]);

  const isCustomized = useMemo(
    () => Object.keys(defaultWidths).some((k) => widths[k] !== defaultWidths[k]),
    [widths, defaultWidths]
  );

  const totalWidth = useMemo(
    () => Object.keys(defaultWidths).reduce((sum, k) => sum + (widths[k] ?? defaultWidths[k]), 0),
    [widths, defaultWidths]
  );

  return {
    widths,
    totalWidth,
    resizingCol,
    isCustomized,
    startResize,
    resetColumn,
    resetAll,
  };
}
