import React from 'react';
import { pdf } from '@react-pdf/renderer';
import { describe, it, expect } from 'vitest';
import type { AppStateInputs, TaxWorksheet } from '../types';
import { createTaxWorksheet, evaluateTaxWorksheet } from '../engine/taxWorksheetEngine';
import { buildTaxLedger, type LedgerSection, type TaxLedger } from '../engine/taxWorksheetLedger';
import { TaxWorksheetPDF } from '../components/TaxWorksheetPDF';
import { generateTaxWorksheetPdfBlob } from './taxWorksheetPdf';

const INPUTS = {
  isSingleFiler: false,
  you: { birthDate: '1958-06-15' },
  wife: { birthDate: '1960-06-15' },
  jurisdiction: { currentState: 'FL', targetState: 'FL', relocationYear: null },
} as AppStateInputs;

/** The parts of react-pdf's laid out page tree that these tests read. */
interface LayoutNode {
  type: string;
  box: { top: number; height: number };
  value?: string;
  props: object;
  /** The wrapped lines of a text element, which are what gets drawn. */
  lines: { string: string }[];
  children?: LayoutNode[];
}

/** Lays a ledger out and returns its pages, with each element's position and size. */
async function layoutPages(ledger: TaxLedger): Promise<LayoutNode[]> {
  let layout: LayoutNode | undefined;
  const document = TaxWorksheetPDF({ ledger }) as React.ReactElement;
  await pdf(
    React.cloneElement(document, {
      onRender: (result: { _INTERNAL__LAYOUT__DATA_: LayoutNode }) => (layout = result._INTERNAL__LAYOUT__DATA_),
    })
  ).toBlob();
  return layout?.children ?? [];
}

const findNodes = (node: LayoutNode, matches: (n: LayoutNode) => boolean): LayoutNode[] => [
  ...(matches(node) ? [node] : []),
  ...(node.children ?? []).flatMap((child) => findNodes(child, matches)),
];

const textOf = (node: LayoutNode): string => (node.value ?? '') + (node.children ?? []).map(textOf).join('');

/** Filler paragraphs move what follows down the page, one step at a time, across a page break. */
const filler = (count: number): LedgerSection => ({
  title: 'Filler',
  blocks: Array.from({ length: count }, () => ({ kind: 'text' as const, text: 'filler' })),
});
const FILLER_COUNTS = Array.from({ length: 46 }, (_, count) => count);

describe('generateTaxWorksheetPdfBlob', () => {
  it('renders a worksheet ledger to a PDF file', async () => {
    const worksheet: TaxWorksheet = {
      ...createTaxWorksheet(2026),
      rows: {
        pension: [{ id: 'a', name: 'State pension', actual: 20000, expected: 2000 }],
        taxableInterest: [{ id: 'b', name: 'Bank', actual: 5000, expected: null }],
        propertyTaxes: [{ id: 'c', name: 'County', actual: 9000, expected: null }],
      },
    };
    const ledger = buildTaxLedger(worksheet, evaluateTaxWorksheet(INPUTS, worksheet), 'January 1, 2027');
    const blob = await generateTaxWorksheetPdfBlob(ledger);

    expect(blob.type).toBe('application/pdf');
    const header = new TextDecoder().decode((await blob.arrayBuffer()).slice(0, 5));
    expect(header).toBe('%PDF-');
    expect(blob.size).toBeGreaterThan(2000);
  }, 30000);
});

describe('tax worksheet PDF layout', () => {
  const COLUMNS = 4;
  const MIN_ROW_HEIGHT = 12;

  it('never squashes the rows of a long table, wherever the page break falls', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => [`Source ${i}`, '$1.00', '$1.00', '$2.00']);
    const long: LedgerSection = {
      title: 'Long table',
      blocks: [{ kind: 'table', headers: ['a', 'b', 'c', 'd'], widths: [4, 2, 2, 2], rows }],
    };

    for (const count of FILLER_COUNTS) {
      const pages = await layoutPages({ title: 'T', subtitle: 'S', sections: [filler(count), long] });
      const tableRows = pages.flatMap((page) =>
        findNodes(page, (n) => n.type === 'VIEW' && n.children?.length === COLUMNS && n.children.every((c) => c.type === 'TEXT'))
      );
      expect(tableRows.length).toBeGreaterThanOrEqual(rows.length);
      expect(Math.min(...tableRows.map((row) => row.box.height))).toBeGreaterThan(MIN_ROW_HEIGHT);
    }
  }, 60000);

  it('keeps headings on the same page as the text they introduce', async () => {
    const notes: LedgerSection = {
      title: 'Amounts',
      blocks: [
        { kind: 'text', heading: true, text: 'Notes on sources' },
        { kind: 'text', heading: true, text: 'First source' },
        { kind: 'text', text: 'The note itself' },
      ],
    };

    for (const count of FILLER_COUNTS) {
      const pages = await layoutPages({ title: 'T', subtitle: 'S', sections: [filler(count), notes] });
      const pageOf = (text: string) => pages.findIndex((page) => textOf(page).includes(text));
      expect(pageOf('Notes on sources')).toBe(pageOf('The note itself'));
    }
  }, 60000);

  it('prints the footer at the bottom of every page', async () => {
    const pages = await layoutPages({ title: 'Footer title', subtitle: 'S', sections: [filler(150)] });

    expect(pages.length).toBeGreaterThan(2);
    for (const [index, page] of pages.entries()) {
      // The page number is drawn from laid out lines, which are missing if it is given a line height
      const [pageNumber] = findNodes(page, (n) => n.type === 'TEXT' && 'render' in n.props);
      expect(pageNumber.lines.map((line) => line.string).join('')).toBe(`Page ${index + 1} of ${pages.length}`);

      const footer = findNodes(page, (n) => n.type === 'VIEW' && textOf(n).startsWith('Footer title')).pop();
      expect(footer?.box.top).toBeGreaterThan(page.box.height * 0.9);
      expect((footer?.box.top ?? Infinity) + (footer?.box.height ?? 0)).toBeLessThan(page.box.height);
    }
  }, 30000);
});
