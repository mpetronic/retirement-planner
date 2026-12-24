import { TaxWorksheet } from '../../../types';
import { RemoteRecord, RevisionConflictError } from '../sync/syncRecord';

interface CloudWorksheetRecord {
  taxYear: number;
  worksheet: TaxWorksheet;
  revision: number;
  updatedAt?: string;
  updatedBy?: string;
}

function toRemote(record: CloudWorksheetRecord): RemoteRecord<TaxWorksheet> {
  return {
    content: record.worksheet,
    revision: record.revision,
    updatedAt: record.updatedAt,
    updatedBy: record.updatedBy,
    hasData: true,
  };
}

export async function fetchRemoteTaxWorksheets(
  endpoint: string,
  headers: HeadersInit
): Promise<Map<number, RemoteRecord<TaxWorksheet>>> {
  const response = await fetch(`${endpoint}/api/tax-worksheets`, { method: 'GET', headers });
  if (!response.ok) {
    throw new Error(`Failed to fetch tax worksheets (status ${response.status})`);
  }
  const data = (await response.json()) as { worksheets?: CloudWorksheetRecord[] };
  return new Map((data.worksheets ?? []).map((r) => [r.taxYear, toRemote(r)]));
}

export async function saveRemoteTaxWorksheet(
  endpoint: string,
  headers: HeadersInit,
  worksheet: TaxWorksheet,
  baseRevision: number,
  keepalive = false
): Promise<number> {
  const response = await fetch(`${endpoint}/api/tax-worksheets/${worksheet.taxYear}`, {
    method: 'PUT',
    headers,
    keepalive,
    body: JSON.stringify({ worksheet, baseRevision }),
  });
  if (response.status === 409) {
    const data = (await response.json()) as { record?: CloudWorksheetRecord | null };
    throw new RevisionConflictError(data.record ? toRemote(data.record) : null);
  }
  if (!response.ok) {
    throw new Error(`Failed to save the ${worksheet.taxYear} tax worksheet (status ${response.status})`);
  }
  const data = (await response.json()) as { record?: CloudWorksheetRecord };
  return data.record?.revision ?? baseRevision + 1;
}
