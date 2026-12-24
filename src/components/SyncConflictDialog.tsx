import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { SyncConflict } from '../shared/storage/sync/syncRecord';
import { describePlanDifferences, describeWorksheetDifferences } from '../shared/storage/sync/describeDifferences';
import { PLAN_RECORD_ID, PlanContent } from '../shared/storage/PlanSyncService';
import { TaxWorksheet } from '../types';

interface SyncConflictDialogProps {
  conflict: SyncConflict;
  remaining: number;
  onResolve: (id: string, choice: 'local' | 'cloud') => void;
  onLater: () => void;
}

export const SyncConflictDialog: React.FC<SyncConflictDialogProps> = ({ conflict, remaining, onResolve, onLater }) => {
  const isPlan = conflict.id === PLAN_RECORD_ID;
  const local = conflict.local as PlanContent & TaxWorksheet;
  const remote = conflict.remote.content as PlanContent & TaxWorksheet;
  const title = isPlan ? 'your plan' : `the ${local.taxYear} tax worksheet`;
  const differences = isPlan ? describePlanDifferences(local, remote) : describeWorksheetDifferences(local, remote);
  const savedAt = conflict.remote.updatedAt ? new Date(conflict.remote.updatedAt).toLocaleString() : null;

  const downloadBoth = () => {
    const blob = new Blob([JSON.stringify({ thisBrowser: local, cloud: remote }, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sync_conflict_${conflict.id.replace(':', '_')}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 p-4">
      <div
        role="alertdialog"
        aria-label={`Two versions of ${title}`}
        className="w-full max-w-lg max-h-[85vh] flex flex-col bg-slate-900 border border-amber-500/40 rounded-2xl shadow-2xl"
      >
        <div className="p-4 border-b border-slate-800 space-y-1">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            Two versions of {title}
          </h2>
          <p className="text-xs text-slate-400">
            This browser has changes that differ from the cloud copy
            {conflict.remote.updatedBy ? `, saved by ${conflict.remote.updatedBy}` : ''}
            {savedAt ? ` on ${savedAt}` : ''}. Choose which to keep. Nothing is uploaded until you do.
          </p>
        </div>
        <ul className="p-4 space-y-2 overflow-y-auto text-xs text-slate-300">
          {differences.map((d) => (
            <li key={d.key}>
              <span className="font-semibold">{d.label}</span>
              {d.local !== undefined && (
                <span className="block text-slate-400">
                  This browser: {d.local}. Cloud: {d.remote}.
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className="p-4 border-t border-slate-800 flex flex-wrap items-center gap-2 text-xs font-semibold">
          <button
            type="button"
            onClick={() => onResolve(conflict.id, 'local')}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"
          >
            Keep this browser's version
          </button>
          <button
            type="button"
            onClick={() => onResolve(conflict.id, 'cloud')}
            className="px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-600 text-white cursor-pointer"
          >
            Use cloud version
          </button>
          <button type="button" onClick={onLater} className="px-3 py-1.5 text-slate-400 hover:text-slate-200 cursor-pointer">
            Decide later
          </button>
          <button type="button" onClick={downloadBoth} className="ml-auto text-slate-400 hover:text-slate-200 underline cursor-pointer">
            Download both
          </button>
          {remaining > 1 && <span className="w-full text-slate-500">{remaining - 1} more to review after this one.</span>}
        </div>
      </div>
    </div>
  );
};
