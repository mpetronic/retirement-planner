/** The cloud save state shown in the header and sidebar. */
export type SyncIndicator = 'saved' | 'saving' | 'unsaved' | 'conflict';

export const SYNC_INDICATOR_STYLES: Record<SyncIndicator, { label: string; badge: string; icon: string; dot: string }> = {
  saved: {
    label: 'Saved',
    badge: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30',
    icon: 'text-emerald-400',
    dot: 'bg-emerald-400',
  },
  saving: {
    label: 'Saving',
    badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    icon: 'text-emerald-300 animate-pulse',
    dot: 'bg-emerald-300 animate-ping',
  },
  unsaved: {
    label: 'Not saved',
    badge: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    icon: 'text-amber-400',
    dot: 'bg-amber-400 animate-pulse',
  },
  conflict: {
    label: 'Conflict',
    badge: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
    icon: 'text-rose-400 animate-pulse',
    dot: 'bg-rose-400 animate-pulse',
  },
};
