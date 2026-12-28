import { useState } from 'react';
import { useDirectiveTasks } from '../../hooks/useDirectives';
import DirectiveLedgerTab from './DirectiveLedgerTab';
import { Btn } from './DirectiveUi';

function FullLedger(props) {
  const [filters, setFilters] = useState({ keyword: '', quickFilter: 'all' });
  const query = useDirectiveTasks(filters);
  return (
    <DirectiveLedgerTab {...props} tasks={query.data || []} isLoading={query.isLoading} filters={filters} onFiltersChange={setFilters} />
  );
}

/** Bảng đầy đủ các cột, xuất Excel: chỉ tải khi cần */
export default function DirectiveFullLedger(props) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3">
      <Btn aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Đóng bảng đầy đủ' : 'Xem bảng đầy đủ, xuất Excel'}</Btn>
      {open && <FullLedger {...props} />}
    </div>
  );
}
