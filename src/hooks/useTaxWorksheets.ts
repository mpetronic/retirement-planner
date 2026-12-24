import { useCallback, useEffect, useState } from 'react';
import { PlanSyncService } from '../shared/storage/PlanSyncService';
import {
  migrateLegacyTaxWorksheets,
  readTaxWorksheets,
  writeTaxWorksheet,
  TaxWorksheetsByYear,
  TAX_WORKSHEETS_EVENT,
} from '../shared/storage/taxWorksheets/store';
import { createTaxWorksheet } from '../engine/taxWorksheetEngine';
import { AppStateInputs, TaxWorksheet } from '../types';

type UpdateWorksheet = (taxYear: number, change: (current: TaxWorksheet) => TaxWorksheet) => void;

/**
 * The tax worksheets by year. Real worksheets are stored on their own; the demo sandbox keeps its
 * sample ones inside the in-memory plan.
 */
export function useTaxWorksheets(
  isDemoMode: boolean,
  inputs: AppStateInputs,
  onInputsChange: (updater: (prev: AppStateInputs) => AppStateInputs) => void
): [TaxWorksheetsByYear, UpdateWorksheet] {
  const [stored, setStored] = useState<TaxWorksheetsByYear>(() => {
    if (isDemoMode) return {};
    migrateLegacyTaxWorksheets();
    return readTaxWorksheets();
  });

  useEffect(() => {
    if (isDemoMode) return;
    const reload = () => setStored(readTaxWorksheets());
    reload();
    window.addEventListener(TAX_WORKSHEETS_EVENT, reload);
    // Changes made in another tab
    window.addEventListener('storage', reload);
    return () => {
      window.removeEventListener(TAX_WORKSHEETS_EVENT, reload);
      window.removeEventListener('storage', reload);
    };
  }, [isDemoMode]);

  const update = useCallback<UpdateWorksheet>(
    (taxYear, change) => {
      if (isDemoMode) {
        onInputsChange((prev) => ({
          ...prev,
          taxWorksheets: {
            ...prev.taxWorksheets,
            [taxYear]: change(prev.taxWorksheets?.[taxYear] ?? createTaxWorksheet(taxYear)),
          },
        }));
        return;
      }
      // Written immediately, not from a React state updater, so it survives the page closing
      writeTaxWorksheet(change(readTaxWorksheets()[taxYear] ?? createTaxWorksheet(taxYear)));
      PlanSyncService.scheduleAutoSave();
    },
    [isDemoMode, onInputsChange]
  );

  return [isDemoMode ? inputs.taxWorksheets ?? {} : stored, update];
}
