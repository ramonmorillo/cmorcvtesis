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

type TableSource = { table: string; select: string; optional?: boolean };

const TABLE_SOURCES: Record<keyof RawExportData, TableSource> = {
  patients: {
    table: 'patients',
    select: 'id,study_code,inclusion_date,age_at_inclusion,sex,created_at,screening_date,pharmacy_site,consent_signed,inclusion_ok,exclusion_reason,recruitment_status,cardiovascular_disease_established,hypertension,dyslipidemia,diabetes,chronic_kidney_disease,obesity,notes',
  },
  visits: {
    table: 'visits',
    select: 'id,patient_id,visit_type,visit_number,visit_date,scheduled_date,created_at,visit_status,extraordinary_reason,notes',
  },
  cmoScores: { table: 'cmo_scores', select: 'visit_id,score,priority,calculated_priority,priority_override_reason,factors' },
  interventions: {
    table: 'interventions',
    select: 'id,visit_id,intervention_type,intervention_domain,priority_level,delivered,linked_to_cmo_level,outcome,notes,created_at',
  },
  assessments: {
    table: 'clinical_assessments',
    select: 'visit_id,education_level,pregnancy_postpartum,biological_sex,race_ethnicity_risk,hypertension_present,cv_pathology_present,comorbidities_present,recent_cvd_12m,hospital_er_use_12m,physical_activity_pattern,social_support_absent,psychosocial_stress,chronic_med_count,recent_regimen_change,regimen_complexity_present,adherence_problem,systolic_bp,diastolic_bp,heart_rate,weight_kg,height_cm,bmi,waist_cm,ldl_mg_dl,hdl_mg_dl,non_hdl_mg_dl,fasting_glucose_mg_dl,hba1c_pct,score2_value,framingham_value,cv_risk_level,smoker_status,diet_score,adverse_events_count,high_risk_medication_present,alcohol_use,physical_activity_level,safety_incidents,created_at,updated_at',
  },
  questionnaires: { table: 'questionnaire_responses', select: 'visit_id,questionnaire_code,responses,created_at,updated_at' },
  processRecords: {
    table: 'visit_process_records',
    select: 'visit_id,total_session_minutes,additional_admin_minutes,stratification_performed,stratification_level,stratification_completed_correctly,intervention_registered,intervention_count,recommendation_to_professional,recommendation_status,patient_continues_program,dropout_reason,operational_incidents,equipment_cost,additional_material_cost,other_costs,created_at,updated_at',
  },
  medications: {
    table: 'patient_medications',
    select: 'id,patient_id,medication_catalog_id,catalog_concept_id,catalog_product_id,selection_source,selected_label_snapshot,dose_text,frequency_text,route_text,indication,start_date,end_date,is_active,notes,created_at,updated_at,medication_catalog:medication_catalog_id(display_name,active_ingredient,atc_code,strength,form,route,source,source_code)',
  },
  medicationEvents: { table: 'visit_medication_events', select: 'visit_id,patient_medication_id,event_type,old_value,new_value,created_at' },
  costItems: {
    table: 'visit_cost_items',
    select: 'visit_id,patient_id,concept_label_snapshot,quantity,unit_price_applied,price_source,price_applied_at,notes,created_at',
    optional: true,
  },
  planItems: {
    table: 'visit_plan_items',
    select: 'patient_id,origin_visit_id,kind,label,catalog_code,status,completed_visit_id,completed_at,outcome_note,dropped_reason,created_at',
    optional: true,
  },
  documents: { table: 'visit_documents', select: 'visit_id,document_type,mime_type,file_size,notes,created_at', optional: true },
};

/** PostgREST PGRST205 / Postgres 42P01. */
const isMissingTable = (error: QueryError) => error.code === 'PGRST205' || error.code === '42P01';

async function readExportData(client: NonNullable<typeof supabase>): Promise<RawExportData> {
  const entries = await Promise.all(
    Object.entries(TABLE_SOURCES).map(async ([key, { table, select, optional }]) => {
      const { data, error } = await fetchAllRows((from, to) =>
        client.from(table).select(select).order('created_at', { ascending: true }).order('id', { ascending: true }).range(from, to),
      );
      if (error && optional && isMissingTable(error)) return [key, null];
      if (error) throw new Error(`No se ha descargado nada. Error al leer la tabla ${table}: ${error.message}`);
      return [key, data];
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
