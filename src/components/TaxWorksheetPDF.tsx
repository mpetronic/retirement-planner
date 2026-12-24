import React from 'react';
import { Document, Page, Text, View, StyleSheet } from '@react-pdf/renderer';
import { formatLedgerMoney, type LedgerBlock, type LedgerSection, type TaxLedger } from '../engine/taxWorksheetLedger';

const BODY_FONT_SIZE = 8.5;
/** The font size goes with it: react-pdf works a line height out from the size set beside it. */
const BODY_SPACING = { fontSize: BODY_FONT_SIZE, lineHeight: 1.35 };

const styles = StyleSheet.create({
  page: {
    fontFamily: 'Helvetica',
    fontSize: BODY_FONT_SIZE,
    paddingTop: 35,
    paddingHorizontal: 35,
    paddingBottom: 50,
    color: '#1e293b',
    backgroundColor: '#ffffff',
  },
  // The line height is set on the header and sections, not the page: the footer's page number is not
  // printed, and pushes the footer off the page, if it inherits one
  header: { ...BODY_SPACING,borderBottomWidth: 1, borderBottomColor: '#cbd5e1', paddingBottom: 8, marginBottom: 12 },
  title: { fontSize: 17, fontFamily: 'Helvetica-Bold', color: '#0f172a', marginBottom: 4 },
  subtitle: { fontSize: 8, color: '#64748b', marginTop: 4 },
  section: { ...BODY_SPACING, marginBottom: 12 },
  sectionTitle: {
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
    color: '#0284c7',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    paddingBottom: 3,
    marginBottom: 6,
  },
  blockTitle: { fontFamily: 'Helvetica-Bold', color: '#334155', marginTop: 4, marginBottom: 3 },
  text: { color: '#475569', marginBottom: 5 },
  headingText: { fontFamily: 'Helvetica-Bold', color: '#334155', marginTop: 8 },
  tableHeader: {
    flexDirection: 'row',
    backgroundColor: '#e2e8f0',
    paddingVertical: 3,
    paddingHorizontal: 4,
  },
  tableRow: {
    flexDirection: 'row',
    paddingVertical: 2.5,
    paddingHorizontal: 4,
    borderBottomWidth: 0.5,
    borderBottomColor: '#e2e8f0',
  },
  headerCell: { fontFamily: 'Helvetica-Bold', color: '#334155', fontSize: 7.5 },
  cell: { color: '#0f172a' },
  boldCell: { fontFamily: 'Helvetica-Bold', color: '#0f172a' },
  right: { textAlign: 'right' },
  line: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 2,
    paddingHorizontal: 4,
    borderBottomWidth: 0.5,
    borderBottomColor: '#f1f5f9',
  },
  totalLine: { borderTopWidth: 0.75, borderTopColor: '#94a3b8', backgroundColor: '#f8fafc' },
  lineLabel: { color: '#475569', width: '72%' },
  lineAmount: { width: '28%', textAlign: 'right', fontFamily: 'Helvetica' },
  infoText: { color: '#94a3b8', fontFamily: 'Helvetica-Oblique' },
  note: { fontSize: 7.5, color: '#64748b', marginTop: 3, marginBottom: 4 },
  footer: {
    position: 'absolute',
    bottom: 20,
    left: 35,
    right: 35,
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 7.5,
    color: '#94a3b8',
  },
});

/** Rows kept together with the heading above them, so a heading is never left alone at a page bottom. */
const LEAD_ROWS = 2;
/** A block with this many rows or fewer is never split across pages. */
const SMALL_BLOCK_ROWS = 14;

/**
 * One block of a section. The section heading ("lead"), the block title and its first rows are kept on
 * one page; the remaining rows flow onto the next page as needed.
 */
const Block: React.FC<{ block: LedgerBlock; lead?: React.ReactNode }> = ({ block, lead }) => {
  if (block.kind === 'text') {
    return (
      <View wrap={false}>
        {lead}
        <Text style={block.heading ? [styles.text, styles.headingText] : styles.text}>{block.text}</Text>
      </View>
    );
  }

  if (block.kind === 'lines') {
    const { explanation } = block;
    const renderLine = (line: (typeof explanation.lines)[number], index: number) => (
      <View key={`${line.label}-${index}`} style={line.total ? [styles.line, styles.totalLine] : styles.line} wrap={false}>
        <Text style={[styles.lineLabel, line.total ? styles.boldCell : {}, line.info ? styles.infoText : {}]}>
          {line.label}
        </Text>
        <Text style={[styles.lineAmount, line.total ? styles.boldCell : {}, line.info ? styles.infoText : {}]}>
          {formatLedgerMoney(line.amount)}
        </Text>
      </View>
    );
    // Explanations are short, so each is kept whole together with the heading above it
    return (
      <View style={{ marginBottom: 6 }} wrap={false}>
        {lead}
        <Text style={styles.blockTitle}>{explanation.title}</Text>
        {explanation.lines.map(renderLine)}
        {explanation.note && <Text style={styles.note}>{explanation.note}</Text>}
      </View>
    );
  }

  const bold = new Set(block.boldRows ?? []);
  const renderRow = (row: string[], rowIndex: number) => (
    <View key={rowIndex} style={styles.tableRow} wrap={false}>
      {row.map((cell, column) => (
        <Text
          key={column}
          style={[
            bold.has(rowIndex) ? styles.boldCell : styles.cell,
            column > 0 ? styles.right : {},
            { flex: block.widths[column] },
          ]}
        >
          {cell}
        </Text>
      ))}
    </View>
  );
  const header = (
    <>
      {block.title && <Text style={styles.blockTitle}>{block.title}</Text>}
      <View style={styles.tableHeader}>
        {block.headers.map((headerText, column) => (
          <Text
            key={`${headerText}-${column}`}
            style={[styles.headerCell, column > 0 ? styles.right : {}, { flex: block.widths[column] }]}
          >
            {headerText}
          </Text>
        ))}
      </View>
    </>
  );

  if (block.rows.length <= SMALL_BLOCK_ROWS) {
    return (
      <View style={{ marginBottom: 8 }} wrap={false}>
        {lead}
        {header}
        {block.rows.map(renderRow)}
      </View>
    );
  }

  // A long table may split across pages, but never right after its heading
  // The rows are not wrapped in a view of their own: react-pdf squashes them flat when such a view
  // starts too near the bottom of a page to hold its first part.
  return (
    <>
      <View wrap={false}>
        {lead}
        {header}
        {block.rows.slice(0, LEAD_ROWS).map(renderRow)}
      </View>
      {block.rows.slice(LEAD_ROWS).map((row, index) => renderRow(row, index + LEAD_ROWS))}
      <View style={{ height: 8 }} />
    </>
  );
};

/**
 * The blocks of a section. The section title and any headings are handed to the block that follows them,
 * so that none of them can be left alone at the bottom of a page.
 */
const renderSection = (section: LedgerSection) => {
  const elements: React.ReactNode[] = [];
  let lead: React.ReactNode[] = [
    <Text key="title" style={styles.sectionTitle}>
      {section.title}
    </Text>,
  ];
  section.blocks.forEach((block, index) => {
    if (block.kind === 'text' && block.heading && index < section.blocks.length - 1) {
      lead.push(
        <Text key={index} style={[styles.text, styles.headingText]}>
          {block.text}
        </Text>
      );
      return;
    }
    elements.push(<Block key={index} block={block} lead={lead.length > 0 ? lead : undefined} />);
    lead = [];
  });
  return elements;
};

export const TaxWorksheetPDF: React.FC<{ ledger: TaxLedger }> = ({ ledger }) => (
  <Document title={ledger.title}>
    <Page size="LETTER" style={styles.page}>
      <View style={styles.header}>
        <Text style={styles.title}>{ledger.title}</Text>
        <Text style={styles.subtitle}>{ledger.subtitle}</Text>
      </View>
      {ledger.sections.map((section) => (
        <View key={section.title} style={styles.section}>
          {renderSection(section)}
        </View>
      ))}
      <View style={styles.footer} fixed>
        <Text>{ledger.title}</Text>
        <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
      </View>
    </Page>
  </Document>
);
