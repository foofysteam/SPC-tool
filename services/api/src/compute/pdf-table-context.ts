import type { PdfPageSummary } from '@spc/shared';

const TABLE_CONTEXT_MAX_CHARS = 3000;
const OMITTED = '\n[Additional table rows omitted from this prompt.]';

/** Include whole rows so empty cells and column associations survive in the prompt. */
export function formatPdfTableContext(
  pages: Pick<PdfPageSummary, 'pageNumber' | 'tableExtraction'>[],
): string {
  let context = '';
  for (const { pageNumber, tableExtraction } of pages) {
    if (tableExtraction?.status !== 'complete') continue;
    for (const [index, table] of tableExtraction.tables.entries()) {
      const partial = tableExtraction.truncated ? ' (page excerpts shortened)' : '';
      const header = `${context ? '\n\n' : ''}Page ${pageNumber}, table ${index + 1}${partial}:`;
      for (const [rowIndex, row] of table.rows.entries()) {
        const line = `${rowIndex === 0 ? header : ''}\n${JSON.stringify(row)}`;
        if (context.length + line.length + OMITTED.length > TABLE_CONTEXT_MAX_CHARS) {
          return context + OMITTED;
        }
        context += line;
      }
    }
  }
  return context;
}
