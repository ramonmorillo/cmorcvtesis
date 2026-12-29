import * as XLSX from 'xlsx';

import { supabase } from '../lib/supabase';
import { buildSavFile } from '../utils/spssWriter';
import { buildZip, type ZipEntry } from '../utils/zipWriter';
import { buildExportTables, buildSpsSyntax, VALUE_CODES, variableLabel, type ExportTable, type RawExportData } from './exportRows';

type ExportOutcome = {
  success: boolean;
  errorMessage: string | null;
  generatedFiles: string[];
};

type QueryError = { code?: string; message: string };
type QueryResult = { data: unknown[] | null; error: QueryError | null };

export const EXPORT_PAGE_SIZE = 500;

/** Lee una consulta por páginas hasta recibir una vacía. El orden de la consulta debe ser estable. */
export async function fetchAllRows(
  fetchPage: (from: number, to: number) => PromiseLike<QueryResult>,
): Promise<{ data: Array<Record<string, unknown>>; error: QueryError | null }> {
  const rows: Array<Record<string, unknown>> = [];
  for (;;) {
    const { data, error } = await fetchPage(rows.length, rows.length + EXPORT_PAGE_SIZE - 1);
    if (error) return { data: [], error };
    if (!data || data.length === 0) return { data: rows, error: null };
    rows.push(...(data as Array<Record<string, unknown>>));
  }
}

type TableSource = { table: string; select?: string; key?: string; optional?: boolean };

// Se leen todas las columnas: así `cobertura_columnas.csv` detecta las que se añadan en el futuro.
const TABLE_SOURCES: Required<{ [K in keyof RawExportData]: TableSource }> = {
  patients: { table: 'patients' },
  visits: { table: 'visits' },
  cmoScores: { table: 'cmo_scores' },
  interventions: { table: 'interventions' },
  assessments: { table: 'clinical_assessments' },
  questionnaires: { table: 'questionnaire_responses' },
  processRecords: { table: 'visit_process_records' },
  medications: {
    table: 'patient_medications',
    select: '*,medication_catalog:medication_catalog_id(display_name,active_ingredient,atc_code,strength,form,route,source,source_code)',
  },
  medicationEvents: { table: 'visit_medication_events' },
  costItems: { table: 'visit_cost_items', optional: true },
  planItems: { table: 'visit_plan_items', optional: true },
  documents: { table: 'visit_documents', optional: true },
  medicationCatalog: { table: 'medication_catalog', optional: true },
  drugConcepts: { table: 'med_catalog_concepts', optional: true },
  drugProducts: { table: 'med_catalog_products', optional: true },
  costCatalog: { table: 'cost_catalog_items', optional: true },
  coordinationEvents: { table: 'coordination_events', optional: true },
  feasibilityMetrics: { table: 'feasibility_metrics', optional: true },
  medicationRecords: { table: 'medication_records', optional: true },
  reportedOutcomes: { table: 'patient_reported_outcomes', optional: true },
  customFields: { table: 'visit_custom_fields', optional: true },
  cmoConfig: { table: 'cmo_config', optional: true },
  importReceipts: { table: 'medication_import_receipts', key: 'operation_id', optional: true },
};

/** PostgREST PGRST205 / Postgres 42P01. */
const isMissingTable = (error: QueryError) => error.code === 'PGRST205' || error.code === '42P01';

async function readExportData(client: NonNullable<typeof supabase>): Promise<RawExportData> {
  const entries = await Promise.all(
    Object.entries(TABLE_SOURCES).map(async ([name, { table, select = '*', key = 'id', optional }]: [string, TableSource]) => {
      const { data, error } = await fetchAllRows((from, to) =>
        client.from(table).select(select).order('created_at', { ascending: true }).order(key, { ascending: true }).range(from, to),
      );
      if (error && optional && isMissingTable(error)) return [name, null];
      if (error) throw new Error(`No se ha descargado nada. Error al leer la tabla ${table}: ${error.message}`);
      return [name, data];
    }),
  );
  return Object.fromEntries(entries) as RawExportData;
}

function toCsvValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  const stringValue = String(value);
  if (/[,\n";]/.test(stringValue)) {
    return `"${stringValue.replace(/"/g, '""')}"`;
  }
  return stringValue;
}

function toCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const headerLine = headers.join(',');
  const bodyLines = rows.map((row) => headers.map((header) => toCsvValue(row[header])).join(','));
  return [headerLine, ...bodyLines].join('\n');
}

/** Límite de caracteres por celda en Excel; el CSV conserva el texto completo. */
const XLSX_CELL_LIMIT = 32767;

function buildXlsx(sheets: ExportTable[]): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const { sheetName, columns, rows } of sheets) {
    const cells = rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, XLSX_CELL_LIMIT) : value])),
    );
    const ws = XLSX.utils.json_to_sheet(cells, { header: columns });
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayLike<number>;
  return new Uint8Array(raw);
}

const SPS_FILES: Array<[string, string]> = [
  ['dataset_maestro.csv', 'Dataset maestro IRIS'],
  ['medicacion_por_visita.csv', 'Medicacion relacional por visita'],
];

const SAV_FILES: Array<[string, string]> = [
  ['dataset_maestro.csv', 'Dataset Maestro IRIS'],
  ['medicacion_por_visita.csv', 'Medicacion por Visita IRIS'],
  ['pacientes.csv', 'Pacientes IRIS'],
  ['visitas.csv', 'Visitas IRIS'],
  ['cuestionarios_items.csv', 'Items de cuestionarios IRIS'],
  ['proceso_por_visita.csv', 'Proceso por visita IRIS'],
];

/** Todos los archivos que van dentro del ZIP. */
export function buildExportFiles(raw: RawExportData): ZipEntry[] {
  const tables = buildExportTables(raw);
  const table = (fileName: string) => tables.find((item) => item.fileName === fileName) as ExportTable;
  const encoder = new TextEncoder();
  const textFile = (name: string, content: string): ZipEntry => ({ name, data: encoder.encode(`\uFEFF${content}`) });

  return [
    ...tables.map((item) => textFile(item.fileName, toCsv(item.columns, item.rows))),
    ...SPS_FILES.map(([fileName, name]) => textFile(fileName.replace('.csv', '.sps'), buildSpsSyntax(table(fileName), name))),
    { name: 'investigacion_iris.xlsx', data: buildXlsx(tables) },
    ...SAV_FILES.map(([fileName, name]) => {
      const { columns, rows } = table(fileName);
      const labels = Object.fromEntries(columns.map((column) => [column, variableLabel(fileName, column)]));
      return { name: fileName.replace('.csv', '.sav'), data: buildSavFile(columns, labels, VALUE_CODES, rows, name) };
    }),
  ];
}

function downloadBinaryFile(fileName: string, data: Uint8Array, mime = 'application/octet-stream') {
  const binary = Uint8Array.from(data);
  const blob = new Blob([binary], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', fileName);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function exportThesisDataCsvBundle(): Promise<ExportOutcome> {
  if (!supabase) {
    return { success: false, errorMessage: 'Supabase no está configurado. No se puede exportar.', generatedFiles: [] };
  }

  try {
    const files = buildExportFiles(await readExportData(supabase));
    const today = new Date();
    const stamp = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
    downloadBinaryFile(`IRIS_exportacion_${stamp}.zip`, buildZip(files, today), 'application/zip');
    return { success: true, errorMessage: null, generatedFiles: files.map((file) => file.name) };
  } catch (error) {
    return { success: false, errorMessage: error instanceof Error ? error.message : 'No se pudo generar la exportación.', generatedFiles: [] };
  }
}
