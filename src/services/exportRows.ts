/**
 * Transformación de las filas de IRIS en las tablas de la exportación.
 * Funciones puras: no consultan Supabase ni descargan nada.
 */
import { getVisitTypeLabel } from '../constants/enums';
import { reconstructMedicationStateAtVisit, type MedicationHistoryEvent } from '../features/medications/visitMedicationHistory';
import { computeLineTotal, getCostStatus, roundMoney, type VisitCostItem } from '../features/visit-costs/costMath';
import { deriveQuestionnaireScores, normalizeQuestionnaireCode, type QuestionnaireType } from './questionnaireDomain';
import { compareVisitRecordsChronologically, type Visit } from './visitService';

type CatalogRelation = {
  display_name: string;
  active_ingredient: string | null;
  atc_code: string | null;
  strength: string | null;
  form: string | null;
  route: string | null;
  source: string | null;
  source_code: string | null;
};

type PatientRow = {
  id: string;
  study_code: string;
  inclusion_date: string | null;
  age_at_inclusion: number | null;
  sex: string | null;
  created_at: string | null;
  screening_date: string | null;
  pharmacy_site: string | null;
  consent_signed: boolean | null;
  inclusion_ok: boolean | null;
  exclusion_reason: string | null;
  recruitment_status: string | null;
  cardiovascular_disease_established: string | null;
  hypertension: string | null;
  dyslipidemia: string | null;
  diabetes: string | null;
  chronic_kidney_disease: string | null;
  obesity: string | null;
  notes: string | null;
};

type VisitRow = {
  id: string;
  patient_id: string;
  visit_type: string | null;
  visit_number: number | null;
  visit_date: string | null;
  scheduled_date: string | null;
  created_at: string | null;
  visit_status: string | null;
  extraordinary_reason: string | null;
  notes: string | null;
};

type ScoreRow = {
  visit_id: string;
  score: number | null;
  priority: number | null;
  calculated_priority: number | null;
  priority_override_reason: string | null;
  factors: unknown;
};

type InterventionRow = {
  id: string;
  visit_id: string;
  intervention_type: string;
  intervention_domain: string | null;
  priority_level: string | null;
  delivered: boolean | null;
  linked_to_cmo_level: number | null;
  outcome: string | null;
  notes: string | null;
  created_at: string | null;
};

type AssessmentRow = {
  visit_id: string;
  education_level: string | null;
  pregnancy_postpartum: string | null;
  biological_sex: string | null;
  race_ethnicity_risk: string | null;
  hypertension_present: string | null;
  cv_pathology_present: string | null;
  comorbidities_present: string | null;
  recent_cvd_12m: string | null;
  hospital_er_use_12m: string | null;
  physical_activity_pattern: string | null;
  social_support_absent: string | null;
  psychosocial_stress: string | null;
  chronic_med_count: number | null;
  recent_regimen_change: string | null;
  regimen_complexity_present: string | null;
  adherence_problem: string | null;
  systolic_bp: number | null;
  diastolic_bp: number | null;
  heart_rate: number | null;
  weight_kg: number | null;
  height_cm: number | null;
  bmi: number | null;
  waist_cm: number | null;
  ldl_mg_dl: number | null;
  hdl_mg_dl: number | null;
  non_hdl_mg_dl: number | null;
  fasting_glucose_mg_dl: number | null;
  hba1c_pct: number | null;
  score2_value: number | null;
  framingham_value: number | null;
  cv_risk_level: string | null;
  smoker_status: string | null;
  diet_score: number | null;
  adverse_events_count: number | null;
  high_risk_medication_present: boolean | null;
  alcohol_use: string | null;
  physical_activity_level: string | null;
  safety_incidents: string | null;
  created_at: string | null;
  updated_at: string | null;
};

type QuestionnaireRow = {
  visit_id: string;
  patient_id: string;
  visit_type: string;
  questionnaire_type: QuestionnaireType;
  responses: Record<string, unknown>;
  total_score: number | null;
  secondary_score: number | null;
  created_at: string | null;
  updated_at: string | null;
};

type PatientMedicationRow = {
  id: string;
  patient_id: string;
  medication_catalog_id: string;
  catalog_concept_id: string | null;
  catalog_product_id: string | null;
  selection_source: string | null;
  selected_label_snapshot: string | null;
  dose_text: string | null;
  frequency_text: string | null;
  route_text: string | null;
  indication: string | null;
  start_date: string | null;
  end_date: string | null;
  is_active: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
  medication_catalog: CatalogRelation | CatalogRelation[] | null;
};

type NormalizedPatientMedicationRow = Omit<PatientMedicationRow, 'medication_catalog'> & {
  medication_catalog: CatalogRelation | null;
};

type RawQuestionnaireRow = {
  visit_id: string;
  questionnaire_code: string | null;
  responses: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
};

type Row = Record<string, unknown>;

/** Filas tal como salen de la base de datos. `null` = tabla opcional inexistente. */
export type RawExportData = {
  patients: Row[];
  visits: Row[];
  cmoScores: Row[];
  interventions: Row[];
  assessments: Row[];
  questionnaires: Row[];
  processRecords: Row[];
  medications: Row[];
  medicationEvents: Row[];
  costItems: Row[] | null;
  planItems: Row[] | null;
  documents: Row[] | null;
  medicationCatalog?: Row[] | null;
  drugConcepts?: Row[] | null;
  drugProducts?: Row[] | null;
  costCatalog?: Row[] | null;
  /** Tablas que hoy la aplicación no rellena: solo generan archivo si tienen filas. */
  coordinationEvents?: Row[] | null;
  feasibilityMetrics?: Row[] | null;
  medicationRecords?: Row[] | null;
  reportedOutcomes?: Row[] | null;
  customFields?: Row[] | null;
  cmoConfig?: Row[] | null;
  importReceipts?: Row[] | null;
};

const OTHER_TABLES = [
  ['coordinationEvents', 'coordination_events'],
  ['feasibilityMetrics', 'feasibility_metrics'],
  ['medicationRecords', 'medication_records'],
  ['reportedOutcomes', 'patient_reported_outcomes'],
  ['customFields', 'visit_custom_fields'],
  ['cmoConfig', 'cmo_config'],
  ['importReceipts', 'medication_import_receipts'],
] as const;

export type ExportValue = string | number;

export type ExportTable = {
  fileName: string;
  sheetName: string;
  columns: string[];
  rows: Array<Record<string, ExportValue>>;
};

function normalizeTextValue(value: string): string {
  return value.replace(/\r?\n|\r/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeDateValue(value: string): string {
  const normalized = normalizeTextValue(value);
  if (!normalized) return '';
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return normalized;
  return parsed.toISOString().slice(0, 10);
}

export function isDateColumn(header: string): boolean {
  return header.endsWith('_date') || header.endsWith('_date_real') || header.startsWith('fecha_');
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function normalizeValueForExport(header: string, value: unknown): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  // Ningún identificador interno sale de la aplicación, ni siquiera escrito dentro de un texto libre.
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(UUID_PATTERN, '');
  return isDateColumn(header) ? normalizeDateValue(text) : normalizeTextValue(text);
}

function buildAnonymousPatientIds(patients: PatientRow[]): Map<string, string> {
  const sorted = [...patients].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id));

  return new Map(sorted.map((patient, index) => [patient.id, `P${String(index + 1).padStart(4, '0')}`]));
}

function getMainPillar(interventions: InterventionRow[]): string {
  if (interventions.length === 0) return '';

  const counts = new Map<string, number>();
  interventions.forEach((intervention) => {
    const pillar = intervention.intervention_domain ?? 'No asignado';
    counts.set(pillar, (counts.get(pillar) ?? 0) + 1);
  });

  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

function getVisitOutcome(interventions: InterventionRow[]): string {
  const values = interventions
    .map((intervention) => intervention.outcome?.trim())
    .filter((value): value is string => Boolean(value));

  if (values.length === 0) return '';

  const counts = new Map<string, number>();
  values.forEach((value) => {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  });

  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

function normalizeAtcGroup(atcCode: string | null | undefined): string | null {
  if (!atcCode) return null;
  const normalized = atcCode.trim().toUpperCase();
  if (!normalized) return null;
  return /^[A-Z]/.test(normalized) ? normalized[0] : null;
}

function normalizeMedicationCatalogRelation(value: CatalogRelation | CatalogRelation[] | null): CatalogRelation | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}
function isBaselineVisitType(visitType: string | null): boolean {
  return visitType === 'baseline';
}

function isFinalVisitType(visitType: string | null): boolean {
  return visitType === 'final' || visitType === 'month_12';
}

function compareVisitDate(a: VisitRow, b: VisitRow): number {
  const tsA = new Date(a.visit_date ?? a.scheduled_date ?? '9999-12-31').getTime();
  const tsB = new Date(b.visit_date ?? b.scheduled_date ?? '9999-12-31').getTime();
  if (tsA !== tsB) return tsA - tsB;
  return (a.created_at ?? '').localeCompare(b.created_at ?? '');
}

function getLatestVisitIdByType(visits: VisitRow[], selector: (visitType: string | null) => boolean): string | null {
  const filtered = [...visits].filter((visit) => selector(visit.visit_type)).sort(compareVisitDate);
  return filtered.length > 0 ? filtered[filtered.length - 1].id : null;
}

const EQ5D_DIMENSIONS = ['mobility', 'selfcare', 'activities', 'pain', 'anxiety'] as const;

const PATIENT_EXTRA_FIELDS = [
  'screening_date', 'pharmacy_site', 'consent_signed', 'inclusion_ok', 'exclusion_reason', 'recruitment_status',
  'cardiovascular_disease_established', 'hypertension', 'dyslipidemia', 'diabetes', 'chronic_kidney_disease', 'obesity',
];

const PROCESS_FIELDS = [
  'total_session_minutes', 'additional_admin_minutes', 'stratification_performed', 'stratification_level',
  'stratification_completed_correctly', 'intervention_registered', 'intervention_count', 'recommendation_to_professional',
  'recommendation_status', 'patient_continues_program', 'dropout_reason', 'operational_incidents', 'equipment_cost',
  'additional_material_cost', 'other_costs',
];

const MEDICATION_CHANGE_FIELDS = ['dose_text', 'frequency_text', 'route_text', 'indication', 'start_date', 'end_date', 'is_active'];
/** Se añadieron después; van al final de eventos_medicacion.csv. */
const MEDICATION_EXTRA_CHANGE_FIELDS = ['notes', 'selection_source', 'medicamento'];
const CONCEPT_FIELDS = ['canonical_name', 'strength_text', 'pharmaceutical_form', 'pharmaceutical_form_simplified', 'route_default', 'is_combination', 'atc_codes', 'source_priority', 'normalization_status'];
const PRODUCT_FIELDS = ['source', 'cima_cn', 'cima_nregistro', 'cima_name', 'labtitular', 'commercialized', 'authorization_status', 'pharmaceutical_form', 'pharmaceutical_form_simplified', 'routes', 'atc_codes', 'vmp', 'vmpp', 'last_synced_at', 'raw_payload'];
const CONCEPT_COLUMNS = CONCEPT_FIELDS.map((field) => `concepto_${field}`);
const PRODUCT_COLUMNS = PRODUCT_FIELDS.map((field) => `producto_${field}`);
const prefixed = (prefix: string, row: Row | undefined, fields: readonly string[]): Row =>
  Object.fromEntries(fields.map((field) => [`${prefix}_${field}`, row?.[field]]));

const range = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

const ITEM_COLUMNS = [
  ...range(12).map((i) => `iexpac_q${i}`),
  ...range(4).map((i) => `morisky_q${i}`),
  ...EQ5D_DIMENSIONS.map((dimension) => `eq5d_${dimension}`),
  'eq5d_vas',
  'eq5d_profile',
  ...range(10).map((i) => `pam10_q${i}`),
];

function pick(source: object | undefined, fields: readonly string[]): Row {
  return Object.fromEntries(fields.map((field) => [field, (source as Row | undefined)?.[field]]));
}

/** 1 si tiene fecha de realización y no está cancelada. */
function visitDone(visit: VisitRow): 0 | 1 {
  return visit.visit_date && visit.visit_status !== 'cancelled' ? 1 : 0;
}

function realVisitDate(visit: VisitRow): string {
  return visitDone(visit) ? visit.visit_date ?? '' : '';
}

/** En PAM-10 el valor 5 significa «No aplica». Solo se cuenta; la puntuación no cambia. */
function countNotApplicable(pam10: QuestionnaireRow | undefined): number | null {
  if (!pam10) return null;
  return range(10).filter((i) => Number(pam10.responses[`q${i}`]) === 5).length;
}

function indexBy<T>(rows: T[], key: (row: T) => string): Map<string, T> {
  return new Map(rows.map((row) => [key(row), row]));
}

function makeTable(fileName: string, sheetName: string, columns: string[], rows: Row[]): ExportTable {
  return {
    fileName,
    sheetName,
    columns,
    rows: rows.map((row) => Object.fromEntries(columns.map((column) => [column, normalizeValueForExport(column, row[column])]))),
  };
}

export const VARIABLE_LABELS: Record<string, string> = {
  puntuacion_id: 'Identificador de puntuación sin visita',
  score: 'Puntuación CMO total',
  priority: 'Nivel CMO final',
  calculated_priority: 'Nivel CMO calculado por el modelo',
  level: 'Nivel en texto',
  factors: 'Factores de la puntuación (JSON)',
  recommendations: 'Recomendaciones (JSON)',
  age_years: 'Edad registrada en la evaluación',
  cmo_level: 'Nivel CMO en texto',
  cmo_notes: 'Notas de la puntuación CMO',
  cmo_recommendations: 'Recomendaciones de la puntuación CMO (JSON)',
  fecha_registro_cmo: 'Fecha de registro de la puntuación (UTC)',
  fecha_modificacion_cmo: 'Fecha de modificación de la puntuación (UTC)',
  intervention_pillar: 'Pilar de la intervención (campo alternativo)',
  pricing_mode: 'Modalidad de precio en el catálogo',
  notes_antes: 'Notas antes del cambio',
  notes_despues: 'Notas después del cambio',
  selection_source_antes: 'Origen de selección antes del cambio',
  selection_source_despues: 'Origen de selección después del cambio',
  medicamento_antes: 'Medicamento antes del cambio',
  medicamento_despues: 'Medicamento después del cambio',
  columna: 'Columna de la base de datos',
  destino: 'Dónde se exporta o por qué se excluye',
  score_iexpac: 'IEXPAC puntuación (0-10)',
  score_morisky: 'Morisky-Green resultado',
  score_eq5d_vas: 'EQ-5D EVA puntuación',
  score_pam10: 'PAM-10 puntuación bruta (incluye los N/A como 5)',
  medication_row_id: 'Identificador de fila de medicacion',
  visit_id: 'Identificador anonimizado de visita',
  patient_id: 'Identificador anonimizado del paciente',
  study_code: 'Codigo de estudio',
  visit_type: 'Tipo de visita',
  visit_date: 'Fecha de visita',
  medication_name: 'Nombre del medicamento',
  active_ingredient: 'Principio activo',
  atc_code: 'Codigo ATC completo',
  atc_group: 'Grupo terapeutico ATC (primer nivel)',
  dose_text: 'Dosis',
  frequency_text: 'Frecuencia de administracion',
  route_text: 'Via de administracion',
  indication: 'Indicacion',
  start_date: 'Fecha de inicio',
  end_date: 'Fecha de fin',
  is_active: 'Medicamento activo en la visita',
  selection_source: 'Fuente de seleccion',
  visit_number: 'Numero de visita',
  edad: 'Edad en el momento de inclusion',
  sexo: 'Sexo',
  score_cmo: 'Puntuacion CMO total',
  nivel_cmo: 'Nivel CMO final (prioridad, incluye ajuste clinico)',
  nivel_cmo_calculado: 'Nivel CMO calculado por el modelo',
  IEXPAC: 'Puntuacion IEXPAC (capacitacion paciente)',
  Morisky: 'Puntuacion Morisky (adherencia)',
  EQ5D_vas: 'EQ5D VAS (calidad de vida)',
  EQ5D_profile: 'Perfil EQ5D',
  education_level: 'Nivel educativo',
  pregnancy_postpartum: 'Embarazo o postparto',
  biological_sex: 'Sexo biologico',
  race_ethnicity_risk: 'Riesgo etnico o racial',
  hypertension_present: 'Hipertension presente',
  cv_pathology_present: 'Patologia cardiovascular presente',
  comorbidities_present: 'Comorbilidades presentes',
  recent_cvd_12m: 'Evento cardiovascular reciente (12 meses)',
  hospital_er_use_12m: 'Urgencias u hospitalizacion (12 meses)',
  physical_activity_pattern: 'Patron de actividad fisica',
  social_support_absent: 'Ausencia de apoyo social',
  psychosocial_stress: 'Estres psicosocial',
  chronic_med_count: 'Numero de medicamentos cronicos',
  recent_regimen_change: 'Cambio reciente de regimen',
  regimen_complexity_present: 'Complejidad del regimen presente',
  adherence_problem: 'Problema de adherencia',
  systolic_bp: 'Presion arterial sistolica (mmHg)',
  diastolic_bp: 'Presion arterial diastolica (mmHg)',
  heart_rate: 'Frecuencia cardiaca (lpm)',
  weight_kg: 'Peso (kg)',
  height_cm: 'Talla (cm)',
  bmi: 'IMC (kg/m2)',
  waist_cm: 'Perimetro de cintura (cm)',
  ldl_mg_dl: 'LDL colesterol (mg/dL)',
  hdl_mg_dl: 'HDL colesterol (mg/dL)',
  non_hdl_mg_dl: 'Colesterol no-HDL (mg/dL)',
  fasting_glucose_mg_dl: 'Glucemia basal (mg/dL)',
  hba1c_pct: 'HbA1c (%)',
  score2_value: 'SCORE2 (%)',
  framingham_value: 'Framingham (%)',
  cv_risk_level: 'Nivel CMO calculado (no es riesgo cardiovascular)',
  smoker_status: 'Estado tabaquico',
  diet_score: 'Puntuacion de dieta',
  adverse_events_count: 'Numero de efectos adversos',
  high_risk_medication_present: 'Medicamento de alto riesgo presente',
  n_intervenciones: 'Numero de intervenciones en la visita',
  pilar_principal: 'Pilar CMO dominante',
  outcome: 'Desenlace de intervencion',
  fecha_inclusion: 'Fecha de inclusion en el estudio',
  active_medications_count: 'Numero de medicamentos activos',
  polypharmacy: 'Indicador de polifarmacia (5 o mas medicamentos)',
  therapeutic_groups_active: 'Grupos terapeuticos ATC activos',
  intervention_id: 'Identificador de intervención',
  intervention_type: 'Tipo de intervención',
  intervention_domain: 'Dominio CMO de la intervención',
  cmo_pillar: 'Pilar CMO',
  priority_level: 'Prioridad de la intervención',
  delivered: 'Intervención realizada',
  linked_to_cmo_level: 'Nivel CMO asociado',
  notes: 'Notas',
  questionnaire_type: 'Cuestionario',
  total_score: 'Puntuación total del cuestionario',
  secondary_score: 'Puntuación secundaria (IEXPAC ítem 12 o EQ-5D EVA)',
  responses_raw: 'Respuestas originales (JSON)',
  scheduled_date: 'Fecha programada',
  visit_status: 'Estado de la visita',
  visita_realizada: 'Visita realizada (con fecha y no cancelada)',
  extraordinary_reason: 'Motivo de la visita extraordinaria',
  fecha_registro: 'Fecha de registro en IRIS (UTC)',
  fecha_modificacion: 'Fecha de última modificación (UTC)',
  IEXPAC_basal: 'IEXPAC basal',
  IEXPAC_final: 'IEXPAC final',
  delta_IEXPAC: 'Cambio IEXPAC (final - basal)',
  Morisky_basal: 'Morisky basal',
  Morisky_final: 'Morisky final',
  EQ5Dvas_basal: 'EQ-5D EVA basal',
  EQ5Dvas_final: 'EQ-5D EVA final',
  delta_EQ5Dvas: 'Cambio EQ-5D EVA (final - basal)',
  inclusion_date: 'Fecha de inclusión',
  age_at_inclusion: 'Edad en la inclusión',
  sex: 'Sexo',
  screening_date: 'Fecha de cribado',
  pharmacy_site: 'Centro de farmacia',
  consent_signed: 'Consentimiento firmado',
  inclusion_ok: 'Cumple criterios de inclusión',
  exclusion_reason: 'Motivo de exclusión',
  recruitment_status: 'Estado de reclutamiento',
  cardiovascular_disease_established: 'Enfermedad cardiovascular establecida',
  hypertension: 'Hipertensión arterial',
  dyslipidemia: 'Dislipemia',
  diabetes: 'Diabetes',
  chronic_kidney_disease: 'Enfermedad renal crónica',
  obesity: 'Obesidad',
  PAM10_basal: 'PAM-10 basal (puntuación bruta)',
  PAM10_final: 'PAM-10 final (puntuación bruta)',
  delta_PAM10: 'Cambio PAM-10 (final - basal)',
  priority_override_reason: 'Motivo del ajuste clínico del nivel CMO',
  alcohol_use: 'Consumo de alcohol',
  physical_activity_level: 'Nivel de actividad física',
  safety_incidents: 'Incidentes de seguridad',
  IEXPAC_q12: 'IEXPAC ítem 12',
  PAM10: 'PAM-10 puntuación bruta (incluye los N/A como 5)',
  PAM10_n_na: 'PAM-10: número de ítems contestados N/A (valor 5)',
  EQ5D_mobility: 'EQ-5D movilidad',
  EQ5D_selfcare: 'EQ-5D autocuidado',
  EQ5D_activities: 'EQ-5D actividades habituales',
  EQ5D_pain: 'EQ-5D dolor o malestar',
  EQ5D_anxiety: 'EQ-5D ansiedad o depresión',
  total_session_minutes: 'Duración de la sesión (minutos)',
  additional_admin_minutes: 'Tiempo administrativo adicional (minutos)',
  recommendation_to_professional: 'Recomendación a otro profesional',
  recommendation_status: 'Estado de la recomendación',
  patient_continues_program: 'El paciente continúa en el programa',
  coste_conocido_total: 'Coste conocido total de la visita (EUR)',
  n_costes_pendientes: 'Partidas de coste sin precio',
  visit_date_real: 'Fecha real de la visita (vacía si no realizada)',
  medication_id: 'Identificador anonimizado de medicamento del paciente',
  concepto: 'Concepto de coste',
  cantidad: 'Cantidad',
  precio_unitario_aplicado: 'Precio unitario aplicado (EUR)',
  coste_total: 'Coste total de la partida (EUR)',
  estado_coste: 'Estado del coste',
  origen_precio: 'Origen del precio',
  fecha_valoracion: 'Fecha de valoración',
  observaciones: 'Observaciones',
  eq5d_mobility: 'EQ-5D movilidad',
  eq5d_selfcare: 'EQ-5D autocuidado',
  eq5d_activities: 'EQ-5D actividades habituales',
  eq5d_pain: 'EQ-5D dolor o malestar',
  eq5d_anxiety: 'EQ-5D ansiedad o depresión',
  eq5d_vas: 'EQ-5D EVA',
  eq5d_profile: 'EQ-5D perfil',
  stratification_performed: 'Estratificación realizada',
  stratification_level: 'Nivel de estratificación',
  stratification_completed_correctly: 'Estratificación completada correctamente',
  intervention_registered: 'Intervención registrada',
  intervention_count: 'Número de intervenciones registradas en el proceso',
  dropout_reason: 'Motivo de abandono',
  operational_incidents: 'Incidencias operativas',
  equipment_cost: 'Coste de aparataje (EUR)',
  additional_material_cost: 'Coste de material adicional (EUR)',
  other_costs: 'Otros costes (EUR)',
  code: 'Código del factor CMO',
  label: 'Etiqueta',
  points: 'Puntos',
  rationale: 'Justificación',
  selected_label_snapshot: 'Nombre seleccionado al registrar',
  strength: 'Dosis de la presentación',
  form: 'Forma farmacéutica',
  route: 'Vía de la presentación',
  catalog_source: 'Origen del catálogo',
  source_code: 'Código en el catálogo de origen',
  event_type: 'Tipo de evento de medicación',
  fecha_evento: 'Fecha del evento (UTC)',
  kind: 'Tipo de objetivo del plan',
  catalog_code: 'Código de catálogo',
  status: 'Estado',
  visit_id_origen: 'Visita de origen',
  visit_id_cierre: 'Visita de cierre',
  fecha_cierre: 'Fecha de cierre',
  outcome_note: 'Nota de resultado',
  dropped_reason: 'Motivo de descarte',
  document_type: 'Tipo de documento',
  mime_type: 'Formato del archivo',
  file_size: 'Tamaño del archivo (bytes)',
  origen: 'Origen del texto',
  texto: 'Texto libre',
  tabla: 'Tabla de origen',
  filas_leidas: 'Filas leídas',
  filas_exportadas: 'Filas exportadas',
  diferencia: 'Filas leídas menos exportadas',
  motivo: 'Motivo de la diferencia',
  iexpac_q1: 'IEXPAC ítem 1',
  iexpac_q2: 'IEXPAC ítem 2',
  iexpac_q3: 'IEXPAC ítem 3',
  iexpac_q4: 'IEXPAC ítem 4',
  iexpac_q5: 'IEXPAC ítem 5',
  iexpac_q6: 'IEXPAC ítem 6',
  iexpac_q7: 'IEXPAC ítem 7',
  iexpac_q8: 'IEXPAC ítem 8',
  iexpac_q9: 'IEXPAC ítem 9',
  iexpac_q10: 'IEXPAC ítem 10',
  iexpac_q11: 'IEXPAC ítem 11',
  iexpac_q12: 'IEXPAC ítem 12',
  morisky_q1: 'Morisky-Green ítem 1',
  morisky_q2: 'Morisky-Green ítem 2',
  morisky_q3: 'Morisky-Green ítem 3',
  morisky_q4: 'Morisky-Green ítem 4',
  pam10_q1: 'PAM-10 ítem 1',
  pam10_q2: 'PAM-10 ítem 2',
  pam10_q3: 'PAM-10 ítem 3',
  pam10_q4: 'PAM-10 ítem 4',
  pam10_q5: 'PAM-10 ítem 5',
  pam10_q6: 'PAM-10 ítem 6',
  pam10_q7: 'PAM-10 ítem 7',
  pam10_q8: 'PAM-10 ítem 8',
  pam10_q9: 'PAM-10 ítem 9',
  pam10_q10: 'PAM-10 ítem 10',
  dose_text_antes: 'Dosis antes del cambio',
  dose_text_despues: 'Dosis después del cambio',
  frequency_text_antes: 'Frecuencia antes del cambio',
  frequency_text_despues: 'Frecuencia después del cambio',
  route_text_antes: 'Vía antes del cambio',
  route_text_despues: 'Vía después del cambio',
  indication_antes: 'Indicación antes del cambio',
  indication_despues: 'Indicación después del cambio',
  start_date_antes: 'Fecha de inicio antes del cambio',
  start_date_despues: 'Fecha de inicio después del cambio',
  end_date_antes: 'Fecha de fin antes del cambio',
  end_date_despues: 'Fecha de fin después del cambio',
  is_active_antes: 'Activo antes del cambio',
  is_active_despues: 'Activo después del cambio',
};

const FILE_LABEL_OVERRIDES: Record<string, Record<string, string>> = {
  'medicacion_por_visita.csv': { visit_date: 'Fecha de visita (la programada si no hay fecha de realización)' },
  'costes_por_visita.csv': { visit_date: 'Fecha de visita (la programada si no hay fecha de realización)' },
};

export function variableLabel(fileName: string, column: string): string {
  const prefixedLabel = /^(ficha|concepto|producto)_(.+)$/.exec(column);
  const fallback = prefixedLabel && `${{ ficha: 'Ficha CIMA', concepto: 'Concepto farmacológico', producto: 'Presentación' }[prefixedLabel[1] as 'ficha']}: ${prefixedLabel[2]}`;
  return FILE_LABEL_OVERRIDES[fileName]?.[column] ?? VARIABLE_LABELS[column] ?? fallback ?? column;
}

const YES_NO = { '0': 'No', '1': 'Sí' };
const BINARY_COLUMNS = [
  'visita_realizada', 'polypharmacy', 'is_active', 'is_active_antes', 'is_active_despues', 'high_risk_medication_present',
  'delivered', 'consent_signed', 'inclusion_ok', 'pregnancy_postpartum', 'hypertension_present', 'cv_pathology_present',
  'comorbidities_present', 'recent_cvd_12m', 'hospital_er_use_12m', 'social_support_absent', 'psychosocial_stress',
  'recent_regimen_change', 'regimen_complexity_present', 'adherence_problem', 'stratification_performed',
  'stratification_completed_correctly', 'intervention_registered', 'recommendation_to_professional',
  'patient_continues_program', ...range(4).map((i) => `morisky_q${i}`),
];

const MORISKY_CODES = { '0': 'No adherente', '1': 'Adherente' };
const PAM10_CODES = { '1': 'Totalmente en desacuerdo', '2': 'En desacuerdo', '3': 'De acuerdo', '4': 'Totalmente de acuerdo', '5': 'N/A' };
const IEXPAC_CODES = { '1': 'Nunca', '2': 'Casi nunca', '3': 'A veces', '4': 'Casi siempre', '5': 'Siempre' };

export const VALUE_CODES: Record<string, Record<string, string>> = {
  ...Object.fromEntries(BINARY_COLUMNS.map((column) => [column, YES_NO])),
  ...Object.fromEntries(range(12).map((i) => [`iexpac_q${i}`, IEXPAC_CODES])),
  ...Object.fromEntries(range(10).map((i) => [`pam10_q${i}`, PAM10_CODES])),
  IEXPAC_q12: IEXPAC_CODES,
  Morisky: MORISKY_CODES,
  Morisky_basal: MORISKY_CODES,
  Morisky_final: MORISKY_CODES,
  score_morisky: MORISKY_CODES,
  visit_status: { scheduled: 'Programada', completed: 'Realizada', missed: 'No presentada', cancelled: 'Cancelada' },
  recommendation_status: { accepted: 'Aceptada', not_accepted: 'No aceptada', pending: 'Pendiente', not_applicable: 'No aplica' },
  event_type: { added: 'Alta', modified: 'Modificación', stopped: 'Suspensión', confirmed_no_change: 'Confirmado sin cambios' },
  estado_coste: { conocido: 'Conocido', cero: 'Cero', pendiente: 'Pendiente' },
};

const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/;

type ColumnKind = 'date' | 'integer' | 'decimal' | 'text' | 'empty';

/** Tipo de una columna según sus valores reales. */
function columnKind(values: ExportValue[]): ColumnKind {
  const filled = values.filter((value) => value !== '').map(String);
  if (filled.length === 0) return 'empty';
  if (filled.every((value) => DATE_VALUE.test(value))) return 'date';
  // Un cero a la izquierda indica un código: como número se perdería.
  if (filled.every((value) => value.trim() !== '' && Number.isFinite(Number(value)) && !/^0\d/.test(value))) {
    return filled.every((value) => Number.isInteger(Number(value))) ? 'integer' : 'decimal';
  }
  return 'text';
}

const KIND_NAMES: Record<ColumnKind, string> = { date: 'fecha', integer: 'numérico', decimal: 'numérico', text: 'texto', empty: 'sin datos' };

function buildDictionary(tables: ExportTable[]): ExportTable {
  const rows = tables.flatMap((table) =>
    table.columns.map((column) => {
      const values = table.rows.map((row) => row[column]);
      const singleValue = values.length > 1 && new Set(values.map(String)).size === 1;
      const kind = columnKind(values);
      return {
        archivo: table.fileName,
        variable: column,
        etiqueta: `${variableLabel(table.fileName, column)}${singleValue ? ' (valor único en toda la muestra; comprobar si se recoge)' : ''}`,
        tipo: kind === 'empty' && isDateColumn(column) ? 'fecha' : KIND_NAMES[kind],
        codigos: Object.entries(VALUE_CODES[column] ?? {}).map(([code, label]) => `${code}=${label}`).join('; '),
        n_con_dato: values.filter((value) => value !== '').length,
        n_filas: values.length,
      };
    }),
  );
  return makeTable('diccionario_variables.csv', 'Diccionario', ['archivo', 'variable', 'etiqueta', 'tipo', 'codigos', 'n_con_dato', 'n_filas'], rows);
}

/** Columnas que son claves internas o identifican a usuarios: nunca se exportan. */
const isInternalColumn = (column: string) =>
  column === 'id' || column.endsWith('_id') || column.endsWith('_by') || column === 'request_hash' || column === 'medication_ids';

const genericColumn = (column: string) =>
  column === 'created_at' ? 'fecha_registro' : column === 'updated_at' ? 'fecha_modificacion' : column;

type Coverage = Record<string, string>;

const INTERNAL = 'EXCLUIDA: identificador interno, sustituido por un código anónimo';
const USER = 'EXCLUIDA: identifica a un usuario';
const PRIVATE = 'EXCLUIDA: confidencialidad';

/** `to('a.csv', 'x y:z')` → x va a a.csv:x, y a a.csv:z. */
function to(fileName: string, columns: string): Coverage {
  return Object.fromEntries(
    columns.split(' ').map((entry) => {
      const [column, target = column] = entry.split(':');
      return [column, `${fileName}: ${target}`];
    }),
  );
}

const excluded = (reason: string, columns: string): Coverage => Object.fromEntries(columns.split(' ').map((column) => [column, reason]));
const STAMPS = 'created_at:fecha_registro updated_at:fecha_modificacion';

/** Destino de cada columna de cada tabla con datos del estudio. */
export const COLUMN_COVERAGE: Record<string, Coverage> = {
  patients: {
    ...excluded(INTERNAL, 'id'),
    ...excluded(USER, 'created_by investigator_name'),
    ...excluded(PRIVATE, 'birth_date'),
    ...to('pacientes.csv', `study_code inclusion_date age_at_inclusion sex ${PATIENT_EXTRA_FIELDS.join(' ')} ${STAMPS}`),
    ...to('textos_libres.csv', 'notes:texto'),
  },
  visits: {
    ...excluded(INTERNAL, 'id patient_id'),
    ...excluded(USER, 'created_by'),
    ...to('visitas.csv', `visit_type visit_number visit_date scheduled_date visit_status extraordinary_reason ${STAMPS}`),
    ...to('textos_libres.csv', 'notes:texto'),
  },
  clinical_assessments: {
    ...excluded(INTERNAL, 'id visit_id'),
    ...to('estratificaciones.csv', `systolic_bp diastolic_bp heart_rate weight_kg height_cm bmi waist_cm ldl_mg_dl hdl_mg_dl non_hdl_mg_dl fasting_glucose_mg_dl hba1c_pct score2_value framingham_value cv_risk_level smoker_status alcohol_use physical_activity_level diet_score safety_incidents adverse_events_count high_risk_medication_present age_years education_level pregnancy_postpartum race_ethnicity_risk hypertension_present cv_pathology_present comorbidities_present recent_cvd_12m hospital_er_use_12m physical_activity_pattern social_support_absent psychosocial_stress chronic_med_count recent_regimen_change regimen_complexity_present adherence_problem biological_sex ${STAMPS}`),
  },
  cmo_scores: {
    ...excluded(INTERNAL, 'id visit_id measurement_id'),
    ...excluded(USER, 'user_id calculated_by'),
    ...to('estratificaciones.csv', 'score:score_cmo priority:nivel_cmo calculated_priority:nivel_cmo_calculado priority_override_reason level:cmo_level notes:cmo_notes recommendations:cmo_recommendations created_at:fecha_registro_cmo updated_at:fecha_modificacion_cmo'),
    ...to('factores_cmo.csv', 'factors:code,label,points,rationale'),
  },
  interventions: {
    ...excluded(INTERNAL, 'id visit_id'),
    ...to('intervenciones.csv', `intervention_type intervention_domain priority_level delivered linked_to_cmo_level outcome notes intervention_pillar ${STAMPS}`),
  },
  questionnaire_responses: {
    ...excluded(INTERNAL, 'id visit_id measurement_id'),
    ...excluded(USER, 'user_id'),
    ...to('cuestionarios.csv', `questionnaire_code:questionnaire_type responses:responses_raw ${STAMPS}`),
  },
  visit_process_records: {
    ...excluded(INTERNAL, 'id patient_id visit_id'),
    ...to('proceso_por_visita.csv', `${PROCESS_FIELDS.join(' ')} ${STAMPS}`),
  },
  patient_medications: {
    ...excluded(INTERNAL, 'id patient_id medication_catalog_id catalog_concept_id catalog_product_id'),
    ...to('medicacion_historico.csv', `dose_text frequency_text route_text indication start_date end_date is_active selection_source selected_label_snapshot ${STAMPS}`),
    ...to('textos_libres.csv', 'notes:texto'),
    ...to('medicacion_ficha_cima.csv', 'selected_source_payload:ficha_*'),
  },
  visit_medication_events: {
    ...excluded(INTERNAL, 'id visit_id patient_medication_id'),
    ...to('eventos_medicacion.csv', 'event_type old_value:*_antes new_value:*_despues created_at:fecha_evento'),
  },
  medication_catalog: {
    ...excluded(INTERNAL, 'id'),
    ...to('medicacion_historico.csv', `display_name:medication_name active_ingredient atc_code strength form route source:catalog_source source_code`),
    ...excluded('EXCLUIDA: fecha técnica del catálogo', 'created_at updated_at'),
  },
  med_catalog_concepts: {
    ...excluded(INTERNAL, 'id'),
    ...excluded('EXCLUIDA: clave técnica del catálogo', 'fingerprint created_at updated_at'),
    ...to('medicacion_historico.csv', CONCEPT_FIELDS.map((field) => `${field}:concepto_${field}`).join(' ')),
  },
  med_catalog_products: {
    ...excluded(INTERNAL, 'id concept_id'),
    ...excluded('EXCLUIDA: fecha técnica del catálogo', 'created_at updated_at'),
    ...to('medicacion_historico.csv', PRODUCT_FIELDS.map((field) => `${field}:producto_${field}`).join(' ')),
  },
  visit_cost_items: {
    ...excluded(INTERNAL, 'id patient_id visit_id catalog_item_id'),
    ...excluded(USER, 'created_by'),
    ...to('costes_por_visita.csv', `concept_label_snapshot:concepto quantity:cantidad unit_price_applied:precio_unitario_aplicado price_source:origen_precio price_applied_at:fecha_valoracion notes:observaciones ${STAMPS}`),
  },
  cost_catalog_items: {
    ...excluded(INTERNAL, 'id'),
    ...to('costes_por_visita.csv', 'code:catalog_code pricing_mode'),
    ...excluded('EXCLUIDA: precio de referencia del catálogo, no aplicado a la visita', 'label unit_price notes is_active created_at updated_at'),
  },
  visit_plan_items: {
    ...excluded(INTERNAL, 'id patient_id'),
    ...excluded(USER, 'created_by'),
    ...to('plan_visita.csv', `origin_visit_id:visit_id_origen completed_visit_id:visit_id_cierre kind label catalog_code status completed_at:fecha_cierre outcome_note dropped_reason ${STAMPS}`),
  },
  visit_documents: {
    ...excluded(INTERNAL, 'id visit_id'),
    ...excluded(USER, 'uploaded_by'),
    ...excluded(PRIVATE, 'original_file_name stored_file_path'),
    ...to('documentos_por_visita.csv', `mime_type file_size document_type ${STAMPS}`),
    ...to('textos_libres.csv', 'notes:texto'),
  },
};

/** Lo que queda fuera por completo. */
const EXCLUDED_SOURCES: Array<[string, string]> = [
  ['archivos PDF adjuntos (Storage)', 'no son datos tabulares y pueden contener identificadores; se exporta su relación'],
  ['profiles', 'cuentas de usuario'],
  ['measurements', 'anclaje técnico de los cuestionarios'],
  ['questionnaire_measurement_map', 'tabla técnica'],
  ['v_questionnaire_responses_patient', 'vista que repite questionnaire_responses'],
  ['med_catalog_aliases, med_catalog_ingredients, med_catalog_concept_ingredients', 'catálogo auxiliar de búsqueda'],
];

const COVERAGE_SOURCES: Array<[keyof RawExportData, string]> = [
  ['patients', 'patients'], ['visits', 'visits'], ['assessments', 'clinical_assessments'], ['cmoScores', 'cmo_scores'],
  ['interventions', 'interventions'], ['questionnaires', 'questionnaire_responses'], ['processRecords', 'visit_process_records'],
  ['medications', 'patient_medications'], ['medicationEvents', 'visit_medication_events'], ['medicationCatalog', 'medication_catalog'],
  ['drugConcepts', 'med_catalog_concepts'], ['drugProducts', 'med_catalog_products'], ['costItems', 'visit_cost_items'],
  ['costCatalog', 'cost_catalog_items'], ['planItems', 'visit_plan_items'], ['documents', 'visit_documents'],
];

/** Una fila por columna. Una columna nueva en la base de datos aparece como SIN EXPORTAR. */
function buildCoverage(raw: RawExportData): ExportTable {
  const rows = COVERAGE_SOURCES.flatMap(([key, tabla]) => {
    const known = COLUMN_COVERAGE[tabla];
    // `medication_catalog` llega además anidado dentro de cada medicamento.
    const unknown = [...new Set((raw[key] ?? []).flatMap((row) => Object.keys(row)))].filter(
      (column) => !known[column] && !(key === 'medications' && column === 'medication_catalog'),
    );
    return [
      ...Object.entries(known).map(([columna, destino]) => ({ tabla, columna, destino })),
      ...unknown.map((columna) => ({ tabla, columna, destino: 'SIN EXPORTAR: columna nueva; hay que ampliar la exportación' })),
    ];
  });
  rows.push(...EXCLUDED_SOURCES.map(([tabla, reason]) => ({ tabla, columna: '*', destino: `EXCLUIDA: ${reason}` })));
  return makeTable('cobertura_columnas.csv', 'Cobertura', ['tabla', 'columna', 'destino'], rows);
}

export function buildExportTables(raw: RawExportData): ExportTable[] {
  const patients = raw.patients as unknown as PatientRow[];
  const visits = raw.visits as unknown as VisitRow[];
  const scores = raw.cmoScores as unknown as ScoreRow[];
  const interventions = raw.interventions as unknown as InterventionRow[];
  const assessments = raw.assessments as unknown as AssessmentRow[];
  const patientMedications = (raw.medications as unknown as PatientMedicationRow[]).map((row) => ({
    ...row,
    medication_catalog: normalizeMedicationCatalogRelation(row.medication_catalog),
  })) as NormalizedPatientMedicationRow[];
  const medicationEvents = raw.medicationEvents as unknown as Array<MedicationHistoryEvent & { new_value: Record<string, unknown> | null }>;

  const patientById = indexBy(patients, (patient) => patient.id);
  const visitById = indexBy(visits, (visit) => visit.id);

  const questionnaires: QuestionnaireRow[] = (raw.questionnaires as unknown as RawQuestionnaireRow[]).flatMap((row) => {
    const type = normalizeQuestionnaireCode(row.questionnaire_code);
    const visit = visitById.get(row.visit_id);
    if (!type || !visit) return [];
    const scoresForRow = deriveQuestionnaireScores(type, row.responses ?? {});
    return [{
      visit_id: row.visit_id,
      patient_id: visit.patient_id,
      visit_type: visit.visit_type ?? 'unknown',
      questionnaire_type: type,
      responses: row.responses ?? {},
      total_score: scoresForRow.totalScore,
      secondary_score: scoresForRow.secondaryScore,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }];
  });

  const anonymizedPatientIdByRawId = buildAnonymousPatientIds(patients);
  const anonymizedVisitIdByRawId = new Map(visits.map((visit, index) => [visit.id, `V${String(index + 1).padStart(5, '0')}`]));

  const linkedScores = scores.filter((score) => anonymizedVisitIdByRawId.has(score.visit_id));
  const scoreByVisitId = new Map(linkedScores.map((score) => [score.visit_id, score]));
  const assessmentByVisitId = new Map(assessments.map((assessment) => [assessment.visit_id, assessment]));
  const interventionsByVisitId = interventions.reduce<Map<string, InterventionRow[]>>((acc, intervention) => {
    const list = acc.get(intervention.visit_id) ?? [];
    list.push(intervention);
    acc.set(intervention.visit_id, list);
    return acc;
  }, new Map());

  const questionnaireByVisitAndType = questionnaires.reduce<Map<string, Map<string, QuestionnaireRow>>>((acc, item) => {
    if (!acc.has(item.visit_id)) acc.set(item.visit_id, new Map());
    acc.get(item.visit_id)?.set(item.questionnaire_type, item);
    return acc;
  }, new Map());

  // Farmacoterapia de cada visita: estado vigente deshaciendo los eventos de visitas posteriores
  // (ver visitMedicationHistory.ts). Para la última visita coincide con la medicación activa actual.
  const medicationStateByVisitId = new Map<string, NormalizedPatientMedicationRow[]>();
  new Set(visits.map((visit) => visit.patient_id)).forEach((patientId) => {
    const patientRows = patientMedications.filter((medication) => medication.patient_id === patientId);
    const chronologicalVisits = visits
      .filter((visit) => visit.patient_id === patientId)
      .sort((a, b) => compareVisitRecordsChronologically(a as unknown as Visit, b as unknown as Visit));
    chronologicalVisits.forEach((visit, index) => {
      const laterVisitIds = new Set(chronologicalVisits.slice(index + 1).map((later) => later.id));
      const laterEvents = medicationEvents.filter((event) => laterVisitIds.has(event.visit_id));
      medicationStateByVisitId.set(visit.id, reconstructMedicationStateAtVisit(patientRows, laterEvents));
    });
  });

  const medicationCodeById = new Map(
    [...patientMedications]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map((medication, index) => [medication.id, `MED${String(index + 1).padStart(4, '0')}`]),
  );
  const medicationById = indexBy(patientMedications, (medication) => medication.id);
  const catalogById = indexBy((raw.medicationCatalog ?? []) as Array<Row & { id: string }>, (item) => item.id);
  const conceptById = indexBy((raw.drugConcepts ?? []) as Array<Row & { id: string }>, (item) => item.id);
  const productById = indexBy((raw.drugProducts ?? []) as Array<Row & { id: string }>, (item) => item.id);
  const costCatalogById = indexBy((raw.costCatalog ?? []) as Array<Row & { id: string }>, (item) => item.id);
  const processRecords = raw.processRecords as Array<Row & { visit_id: string }>;
  const processByVisitId = indexBy(processRecords, (record) => record.visit_id);

  // Identificadores comunes de las filas asociadas a una visita.
  const visitKeys = (visitId: string) => {
    const visit = visitById.get(visitId);
    return {
      visit_id: anonymizedVisitIdByRawId.get(visitId),
      patient_id: visit ? anonymizedPatientIdByRawId.get(visit.patient_id) : '',
      study_code: visit ? patientById.get(visit.patient_id)?.study_code : '',
      visit_type: visit?.visit_type,
      visit_date: visit?.visit_date,
      visita_realizada: visit ? visitDone(visit) : '',
    };
  };

  const costRows = ((raw.costItems ?? []) as unknown as VisitCostItem[]).map((item) => {
    const quantity = Number(item.quantity);
    const unitPrice = item.unit_price_applied === null ? null : Number(item.unit_price_applied);
    const status = getCostStatus({ price_source: item.price_source, unit_price_applied: unitPrice });
    const visit = visitById.get(item.visit_id);
    return {
      rawVisitId: item.visit_id,
      visit_id: anonymizedVisitIdByRawId.get(item.visit_id) ?? '',
      patient_id: anonymizedPatientIdByRawId.get(item.patient_id) ?? '',
      study_code: patientById.get(item.patient_id)?.study_code ?? '',
      visit_type: getVisitTypeLabel(visit?.visit_type ?? null),
      visit_date: visit?.visit_date ?? visit?.scheduled_date ?? '',
      concepto: item.concept_label_snapshot,
      cantidad: quantity,
      precio_unitario_aplicado: unitPrice,
      coste_total: status === 'pending' ? null : computeLineTotal(quantity, unitPrice),
      estado_coste: status === 'pending' ? 'pendiente' : status === 'zero' ? 'cero' : 'conocido',
      origen_precio: item.price_source,
      fecha_valoracion: item.price_applied_at ?? '',
      observaciones: item.notes ?? '',
      visita_realizada: visit ? visitDone(visit) : '',
      visit_date_real: visit ? realVisitDate(visit) : '',
      catalog_code: costCatalogById.get(item.catalog_item_id)?.code,
      pricing_mode: costCatalogById.get(item.catalog_item_id)?.pricing_mode,
      fecha_registro: item.created_at,
      fecha_modificacion: (item as unknown as Row).updated_at,
    };
  });
  const costsByVisitId = costRows.reduce<Map<string, typeof costRows>>((acc, item) => {
    acc.set(item.rawVisitId, [...(acc.get(item.rawVisitId) ?? []), item]);
    return acc;
  }, new Map());

  const patientsCsvRows = patients.map((patient) => {
    const patientVisits = visits.filter((v) => v.patient_id === patient.id);
    const baselineVisitId = getLatestVisitIdByType(patientVisits, isBaselineVisitType);
    const finalVisitId = getLatestVisitIdByType(patientVisits, isFinalVisitType);

    const baselineIexpac = baselineVisitId ? questionnaireByVisitAndType.get(baselineVisitId)?.get('iexpac') : null;
    const finalIexpac = finalVisitId ? questionnaireByVisitAndType.get(finalVisitId)?.get('iexpac') : null;
    const baselineMorisky = baselineVisitId ? questionnaireByVisitAndType.get(baselineVisitId)?.get('morisky') : null;
    const finalMorisky = finalVisitId ? questionnaireByVisitAndType.get(finalVisitId)?.get('morisky') : null;
    const baselineEq5d = baselineVisitId ? questionnaireByVisitAndType.get(baselineVisitId)?.get('eq5d') : null;
    const finalEq5d = finalVisitId ? questionnaireByVisitAndType.get(finalVisitId)?.get('eq5d') : null;

    const pam10Basal = baselineVisitId ? questionnaireByVisitAndType.get(baselineVisitId)?.get('pam10')?.total_score ?? null : null;
    const pam10Final = finalVisitId ? questionnaireByVisitAndType.get(finalVisitId)?.get('pam10')?.total_score ?? null : null;

    const iexpacBasal = baselineIexpac?.total_score ?? null;
    const iexpacFinal = finalIexpac?.total_score ?? null;
    const eq5dVasBasal = baselineEq5d?.secondary_score ?? null;
    const eq5dVasFinal = finalEq5d?.secondary_score ?? null;

    return {
      patient_id: anonymizedPatientIdByRawId.get(patient.id) ?? '',
      study_code: patient.study_code,
      inclusion_date: patient.inclusion_date,
      age_at_inclusion: patient.age_at_inclusion,
      sex: patient.sex,
      IEXPAC_basal: iexpacBasal,
      IEXPAC_final: iexpacFinal,
      delta_IEXPAC: iexpacBasal !== null && iexpacFinal !== null ? Number((iexpacFinal - iexpacBasal).toFixed(2)) : null,
      Morisky_basal: baselineMorisky?.total_score ?? null,
      Morisky_final: finalMorisky?.total_score ?? null,
      EQ5Dvas_basal: eq5dVasBasal,
      EQ5Dvas_final: eq5dVasFinal,
      delta_EQ5Dvas: eq5dVasBasal !== null && eq5dVasFinal !== null ? Number((eq5dVasFinal - eq5dVasBasal).toFixed(2)) : null,
      ...pick(patient, PATIENT_EXTRA_FIELDS),
      PAM10_basal: pam10Basal,
      PAM10_final: pam10Final,
      delta_PAM10: pam10Basal !== null && pam10Final !== null ? pam10Final - pam10Basal : null,
      fecha_registro: patient.created_at,
      fecha_modificacion: (patient as unknown as Row).updated_at,
    };
  });

  const visitsCsvRows = visits.map((visit) => ({
    visit_id: anonymizedVisitIdByRawId.get(visit.id) ?? '',
    patient_id: anonymizedPatientIdByRawId.get(visit.patient_id) ?? '',
    visit_type: visit.visit_type,
    visit_number: visit.visit_number,
    visit_date: visit.visit_date,
    scheduled_date: visit.scheduled_date,
    visit_status: visit.visit_status,
    visita_realizada: visitDone(visit),
    extraordinary_reason: visit.extraordinary_reason,
    fecha_registro: visit.created_at,
    fecha_modificacion: (visit as unknown as Row).updated_at,
  }));

  const stratificationCsvRows = visits.map((visit) => {
    const score = scoreByVisitId.get(visit.id);
    const assessment = assessmentByVisitId.get(visit.id);
    const q = questionnaireByVisitAndType.get(visit.id);

    return {
      visit_id: anonymizedVisitIdByRawId.get(visit.id) ?? '',
      patient_id: anonymizedPatientIdByRawId.get(visit.patient_id) ?? '',
      score_cmo: score?.score ?? null,
      nivel_cmo: score?.priority ?? null,
      nivel_cmo_calculado: score?.calculated_priority ?? score?.priority ?? null,
      IEXPAC: q?.get('iexpac')?.total_score ?? null,
      Morisky: q?.get('morisky')?.total_score ?? null,
      EQ5D_vas: q?.get('eq5d')?.secondary_score ?? null,
      education_level: assessment?.education_level ?? '',
      pregnancy_postpartum: assessment?.pregnancy_postpartum ?? '',
      biological_sex: assessment?.biological_sex ?? '',
      race_ethnicity_risk: assessment?.race_ethnicity_risk ?? '',
      hypertension_present: assessment?.hypertension_present ?? '',
      cv_pathology_present: assessment?.cv_pathology_present ?? '',
      comorbidities_present: assessment?.comorbidities_present ?? '',
      recent_cvd_12m: assessment?.recent_cvd_12m ?? '',
      hospital_er_use_12m: assessment?.hospital_er_use_12m ?? '',
      physical_activity_pattern: assessment?.physical_activity_pattern ?? '',
      social_support_absent: assessment?.social_support_absent ?? '',
      psychosocial_stress: assessment?.psychosocial_stress ?? '',
      chronic_med_count: assessment?.chronic_med_count ?? null,
      recent_regimen_change: assessment?.recent_regimen_change ?? '',
      regimen_complexity_present: assessment?.regimen_complexity_present ?? '',
      adherence_problem: assessment?.adherence_problem ?? '',
      systolic_bp: assessment?.systolic_bp ?? null,
      diastolic_bp: assessment?.diastolic_bp ?? null,
      heart_rate: assessment?.heart_rate ?? null,
      weight_kg: assessment?.weight_kg ?? null,
      height_cm: assessment?.height_cm ?? null,
      bmi: assessment?.bmi ?? null,
      waist_cm: assessment?.waist_cm ?? null,
      ldl_mg_dl: assessment?.ldl_mg_dl ?? null,
      hdl_mg_dl: assessment?.hdl_mg_dl ?? null,
      non_hdl_mg_dl: assessment?.non_hdl_mg_dl ?? null,
      fasting_glucose_mg_dl: assessment?.fasting_glucose_mg_dl ?? null,
      hba1c_pct: assessment?.hba1c_pct ?? null,
      score2_value: assessment?.score2_value ?? null,
      framingham_value: assessment?.framingham_value ?? null,
      cv_risk_level: assessment?.cv_risk_level ?? '',
      smoker_status: assessment?.smoker_status ?? '',
      diet_score: assessment?.diet_score ?? null,
      adverse_events_count: assessment?.adverse_events_count ?? null,
      high_risk_medication_present: assessment?.high_risk_medication_present ?? null,
      visita_realizada: visitDone(visit),
      priority_override_reason: score?.priority_override_reason,
      alcohol_use: assessment?.alcohol_use,
      physical_activity_level: assessment?.physical_activity_level,
      safety_incidents: assessment?.safety_incidents,
      fecha_registro: assessment?.created_at,
      fecha_modificacion: assessment?.updated_at,
      age_years: (assessment as unknown as Row | undefined)?.age_years,
      cmo_level: (score as unknown as Row | undefined)?.level,
      cmo_notes: (score as unknown as Row | undefined)?.notes,
      cmo_recommendations: (score as unknown as Row | undefined)?.recommendations,
      fecha_registro_cmo: (score as unknown as Row | undefined)?.created_at,
      fecha_modificacion_cmo: (score as unknown as Row | undefined)?.updated_at,
    };
  });

  const interventionsCsvRows = interventions.map((intervention, index) => {
    const visit = visitById.get(intervention.visit_id);
    return {
    intervention_id: `I${String(index + 1).padStart(6, '0')}`,
    visit_id: anonymizedVisitIdByRawId.get(intervention.visit_id) ?? '',
    intervention_type: intervention.intervention_type,
    intervention_domain: intervention.intervention_domain,
    cmo_pillar: intervention.intervention_domain ?? 'No asignado',
    priority_level: intervention.priority_level,
    delivered: intervention.delivered,
    linked_to_cmo_level: intervention.linked_to_cmo_level,
    outcome: intervention.outcome,
    notes: intervention.notes,
    patient_id: visit ? anonymizedPatientIdByRawId.get(visit.patient_id) : '',
    study_code: visit ? patientById.get(visit.patient_id)?.study_code : '',
    visit_type: visit?.visit_type,
    visit_date: visit?.visit_date,
    visita_realizada: visit ? visitDone(visit) : '',
    fecha_registro: intervention.created_at,
    intervention_pillar: (intervention as unknown as Row).intervention_pillar,
    fecha_modificacion: (intervention as unknown as Row).updated_at,
    };
  });

  const questionnairesCsvRows = questionnaires.map((q) => ({
    patient_id: q.patient_id ? (anonymizedPatientIdByRawId.get(q.patient_id) ?? '') : '',
    visit_id: anonymizedVisitIdByRawId.get(q.visit_id) ?? '',
    visit_type: q.visit_type,
    questionnaire_type: q.questionnaire_type,
    total_score: q.total_score,
    secondary_score: q.secondary_score,
    responses_raw: JSON.stringify(q.responses ?? {}),
    study_code: patientById.get(q.patient_id)?.study_code,
    visit_date: visitById.get(q.visit_id)?.visit_date,
    fecha_registro: q.created_at,
    fecha_modificacion: q.updated_at,
  }));

  const datasetMaestroRows = visits.map((visit) => {
    const patient = patientById.get(visit.patient_id);
    const process = processByVisitId.get(visit.id);
    const costs = costsByVisitId.get(visit.id) ?? [];
    const pricedCosts = costs.filter((item) => item.coste_total !== null);
    const score = scoreByVisitId.get(visit.id);
    const assessment = assessmentByVisitId.get(visit.id);
    const visitInterventions = interventionsByVisitId.get(visit.id) ?? [];
    const qByType = questionnaireByVisitAndType.get(visit.id);
    const activeMedicationList = medicationStateByVisitId.get(visit.id) ?? [];
    const atcGroups = new Set(activeMedicationList.map((medication) => normalizeAtcGroup(medication.medication_catalog?.atc_code)).filter(Boolean));

    return {
      study_code: patient?.study_code ?? '',
      patient_id: anonymizedPatientIdByRawId.get(visit.patient_id) ?? '',
      visit_type: getVisitTypeLabel(visit.visit_type),
      visit_number: visit.visit_number,
      visit_date: visit.visit_date,
      edad: patient?.age_at_inclusion ?? null,
      sexo: patient?.sex ?? assessment?.biological_sex ?? '',
      score_cmo: score?.score ?? null,
      nivel_cmo: score?.priority ?? null,
      nivel_cmo_calculado: score?.calculated_priority ?? score?.priority ?? null,
      IEXPAC: qByType?.get('iexpac')?.total_score ?? null,
      Morisky: qByType?.get('morisky')?.total_score ?? null,
      EQ5D_vas: qByType?.get('eq5d')?.secondary_score ?? null,
      EQ5D_profile: String(qByType?.get('eq5d')?.responses?.profile ?? ''),
      education_level: assessment?.education_level ?? '',
      pregnancy_postpartum: assessment?.pregnancy_postpartum ?? '',
      biological_sex: assessment?.biological_sex ?? '',
      race_ethnicity_risk: assessment?.race_ethnicity_risk ?? '',
      hypertension_present: assessment?.hypertension_present ?? '',
      cv_pathology_present: assessment?.cv_pathology_present ?? '',
      comorbidities_present: assessment?.comorbidities_present ?? '',
      recent_cvd_12m: assessment?.recent_cvd_12m ?? '',
      hospital_er_use_12m: assessment?.hospital_er_use_12m ?? '',
      physical_activity_pattern: assessment?.physical_activity_pattern ?? '',
      social_support_absent: assessment?.social_support_absent ?? '',
      psychosocial_stress: assessment?.psychosocial_stress ?? '',
      chronic_med_count: assessment?.chronic_med_count ?? null,
      recent_regimen_change: assessment?.recent_regimen_change ?? '',
      regimen_complexity_present: assessment?.regimen_complexity_present ?? '',
      adherence_problem: assessment?.adherence_problem ?? '',
      systolic_bp: assessment?.systolic_bp ?? null,
      diastolic_bp: assessment?.diastolic_bp ?? null,
      heart_rate: assessment?.heart_rate ?? null,
      weight_kg: assessment?.weight_kg ?? null,
      height_cm: assessment?.height_cm ?? null,
      bmi: assessment?.bmi ?? null,
      waist_cm: assessment?.waist_cm ?? null,
      ldl_mg_dl: assessment?.ldl_mg_dl ?? null,
      hdl_mg_dl: assessment?.hdl_mg_dl ?? null,
      non_hdl_mg_dl: assessment?.non_hdl_mg_dl ?? null,
      fasting_glucose_mg_dl: assessment?.fasting_glucose_mg_dl ?? null,
      hba1c_pct: assessment?.hba1c_pct ?? null,
      score2_value: assessment?.score2_value ?? null,
      framingham_value: assessment?.framingham_value ?? null,
      cv_risk_level: assessment?.cv_risk_level ?? '',
      smoker_status: assessment?.smoker_status ?? '',
      diet_score: assessment?.diet_score ?? null,
      adverse_events_count: assessment?.adverse_events_count ?? null,
      high_risk_medication_present: assessment?.high_risk_medication_present ?? null,
      n_intervenciones: visitInterventions.length,
      pilar_principal: getMainPillar(visitInterventions),
      outcome: getVisitOutcome(visitInterventions),
      fecha_inclusion: patient?.inclusion_date ?? '',
      active_medications_count: activeMedicationList.length,
      polypharmacy: activeMedicationList.length >= 5 ? 1 : 0,
      therapeutic_groups_active: [...atcGroups].sort().join('|'),
      visit_id: anonymizedVisitIdByRawId.get(visit.id) ?? '',
      visit_status: visit.visit_status,
      visita_realizada: visitDone(visit),
      scheduled_date: visit.scheduled_date,
      priority_override_reason: score?.priority_override_reason,
      IEXPAC_q12: qByType?.get('iexpac')?.responses?.q12,
      PAM10: qByType?.get('pam10')?.total_score,
      PAM10_n_na: countNotApplicable(qByType?.get('pam10')),
      ...Object.fromEntries(EQ5D_DIMENSIONS.map((dimension) => [`EQ5D_${dimension}`, qByType?.get('eq5d')?.responses?.[dimension]])),
      ...pick(process, ['total_session_minutes', 'additional_admin_minutes', 'recommendation_to_professional', 'recommendation_status', 'patient_continues_program']),
      coste_conocido_total: pricedCosts.length > 0 ? roundMoney(pricedCosts.reduce((sum, item) => sum + (item.coste_total ?? 0), 0)) : null,
      n_costes_pendientes: raw.costItems ? costs.length - pricedCosts.length : null,
    };
  });

  let medicationRowCounter = 0;
  const medicationByVisitRows = visits.flatMap((visit) => {
    const patient = patientById.get(visit.patient_id);
    const activeMedicationList = (medicationStateByVisitId.get(visit.id) ?? []).filter((medication) => {
      const visitDate = visit.visit_date ?? visit.scheduled_date;
      if (!visitDate) return true;
      const started = !medication.start_date || medication.start_date <= visitDate;
      const notEnded = !medication.end_date || medication.end_date >= visitDate;
      return started && notEnded;
    });

    return activeMedicationList.map((medication) => ({
      medication_row_id: `M${String((medicationRowCounter += 1)).padStart(6, '0')}`,
      visit_id: anonymizedVisitIdByRawId.get(visit.id) ?? '',
      patient_id: anonymizedPatientIdByRawId.get(visit.patient_id) ?? '',
      study_code: patient?.study_code ?? '',
      visit_type: getVisitTypeLabel(visit.visit_type),
      visit_date: visit.visit_date ?? visit.scheduled_date ?? '',
      medication_name: medication.medication_catalog?.display_name ?? medication.selected_label_snapshot ?? '',
      active_ingredient: medication.medication_catalog?.active_ingredient ?? '',
      atc_code: medication.medication_catalog?.atc_code ?? '',
      atc_group: normalizeAtcGroup(medication.medication_catalog?.atc_code) ?? '',
      dose_text: medication.dose_text ?? '',
      frequency_text: medication.frequency_text ?? '',
      route_text: medication.route_text ?? '',
      indication: medication.indication ?? '',
      start_date: medication.start_date ?? '',
      end_date: medication.end_date ?? '',
      is_active: medication.is_active ? 1 : 0,
      selection_source: medication.selection_source ?? '',
      visita_realizada: visitDone(visit),
      visit_date_real: realVisitDate(visit),
      medication_id: medicationCodeById.get(medication.id) ?? '',
    }));
  });

  const itemRows = visits.flatMap((visit) => {
    const byType = questionnaireByVisitAndType.get(visit.id);
    if (!byType) return [];
    const answers = (type: QuestionnaireType) => byType.get(type)?.responses ?? {};
    return [{
      ...visitKeys(visit.id),
      ...Object.fromEntries(range(12).map((i) => [`iexpac_q${i}`, answers('iexpac')[`q${i}`]])),
      ...Object.fromEntries(range(4).map((i) => [`morisky_q${i}`, answers('morisky')[`q${i}`]])),
      ...Object.fromEntries(EQ5D_DIMENSIONS.map((dimension) => [`eq5d_${dimension}`, answers('eq5d')[dimension]])),
      eq5d_vas: answers('eq5d').vas,
      eq5d_profile: answers('eq5d').profile,
      ...Object.fromEntries(range(10).map((i) => [`pam10_q${i}`, answers('pam10')[`q${i}`]])),
      score_iexpac: byType.get('iexpac')?.total_score,
      score_morisky: byType.get('morisky')?.total_score,
      score_eq5d_vas: byType.get('eq5d')?.secondary_score,
      score_pam10: byType.get('pam10')?.total_score,
    }];
  });

  const processRows = processRecords.map((record) => ({
    ...visitKeys(record.visit_id),
    ...pick(record, PROCESS_FIELDS),
    fecha_registro: record.created_at,
    fecha_modificacion: record.updated_at,
  }));

  const factorRows = linkedScores.flatMap((score) =>
    (Array.isArray(score.factors) ? (score.factors as Row[]) : []).map((factor) => ({
      ...visitKeys(score.visit_id),
      ...pick(factor, ['code', 'label', 'points', 'rationale']),
    })),
  );

  const historyRows = patientMedications.map((medication) => ({
    ...prefixed('concepto', conceptById.get((medication as unknown as Row).catalog_concept_id as string), CONCEPT_FIELDS),
    ...prefixed('producto', productById.get((medication as unknown as Row).catalog_product_id as string), PRODUCT_FIELDS),
    ...pick(medication, ['dose_text', 'frequency_text', 'route_text', 'indication', 'start_date', 'end_date', 'is_active', 'selection_source', 'selected_label_snapshot']),
    ...pick(medication.medication_catalog ?? undefined, ['active_ingredient', 'atc_code', 'strength', 'form', 'route', 'source_code']),
    medication_id: medicationCodeById.get(medication.id),
    patient_id: anonymizedPatientIdByRawId.get(medication.patient_id),
    study_code: patientById.get(medication.patient_id)?.study_code,
    medication_name: medication.medication_catalog?.display_name ?? medication.selected_label_snapshot,
    catalog_source: medication.medication_catalog?.source,
    fecha_registro: medication.created_at,
    fecha_modificacion: medication.updated_at,
  }));

  const eventRows = medicationEvents.map((event) => {
    const medication = medicationById.get(event.patient_medication_id);
    return {
      ...visitKeys(event.visit_id),
      medication_id: medicationCodeById.get(event.patient_medication_id),
      medication_name: medication?.medication_catalog?.display_name ?? medication?.selected_label_snapshot,
      event_type: event.event_type,
      fecha_evento: event.created_at,
      ...Object.fromEntries([...MEDICATION_CHANGE_FIELDS, 'notes', 'selection_source'].flatMap((field) => [
        [`${field}_antes`, event.old_value?.[field]],
        [`${field}_despues`, event.new_value?.[field]],
      ])),
      medicamento_antes: catalogById.get(event.old_value?.medication_catalog_id as string)?.display_name,
      medicamento_despues: catalogById.get(event.new_value?.medication_catalog_id as string)?.display_name,
    };
  });

  const planSource = (raw.planItems ?? []) as Array<Row & { patient_id: string; origin_visit_id: string | null; completed_visit_id: string | null }>;
  const planRows = planSource.map((item) => ({
    ...pick(item, ['kind', 'label', 'catalog_code', 'status', 'outcome_note', 'dropped_reason']),
    patient_id: anonymizedPatientIdByRawId.get(item.patient_id),
    visit_id_origen: anonymizedVisitIdByRawId.get(item.origin_visit_id ?? ''),
    visit_id_cierre: anonymizedVisitIdByRawId.get(item.completed_visit_id ?? ''),
    fecha_cierre: item.completed_at,
    fecha_registro: item.created_at,
    fecha_modificacion: item.updated_at,
  }));

  // Solo metadatos: ni nombre ni ruta del archivo.
  const documents = ((raw.documents ?? []) as Array<Row & { visit_id: string }>).filter((document) => visitById.has(document.visit_id));
  const documentRows = documents.map((document) => ({
    ...visitKeys(document.visit_id),
    ...pick(document, ['document_type', 'mime_type', 'file_size']),
    fecha_registro: document.created_at,
    fecha_modificacion: document.updated_at,
  }));

  const freeText = (origen: string, texto: unknown, patientId: string | undefined, visitId = '') =>
    typeof texto === 'string' && texto.trim() ? [{ patient_id: patientId, visit_id: visitId, origen, texto }] : [];
  const textRows = [
    ...patients.flatMap((patient) => freeText('paciente', patient.notes, anonymizedPatientIdByRawId.get(patient.id))),
    ...visits.flatMap((visit) => freeText('visita', visit.notes, anonymizedPatientIdByRawId.get(visit.patient_id), anonymizedVisitIdByRawId.get(visit.id))),
    ...patientMedications.flatMap((medication) => freeText('medicacion', medication.notes, anonymizedPatientIdByRawId.get(medication.patient_id))),
    ...documents.flatMap((document) => freeText('documento', document.notes, visitKeys(document.visit_id).patient_id, anonymizedVisitIdByRawId.get(document.visit_id))),
  ];

  // Puntuaciones guardadas sin visita: no se pueden asignar a un paciente y van aparte.
  const orphanRows = (scores.filter((score) => !anonymizedVisitIdByRawId.has(score.visit_id)) as unknown as Row[]).map((score, index) => ({
    ...pick(score, ['score', 'priority', 'calculated_priority', 'priority_override_reason', 'level', 'notes', 'factors', 'recommendations']),
    puntuacion_id: `S${String(index + 1).padStart(4, '0')}`,
    fecha_registro: score.created_at,
    fecha_modificacion: score.updated_at,
  }));

  // Ficha de CIMA guardada al seleccionar cada medicamento, una columna por dato.
  const payloadOf = (medication: NormalizedPatientMedicationRow): Row | null => {
    const payload = (medication as unknown as Row).selected_source_payload;
    return payload && typeof payload === 'object' ? (payload as Row) : null;
  };
  const payloadKeys = [...new Set(patientMedications.flatMap((medication) => Object.keys(payloadOf(medication) ?? {})))].sort();
  const payloadRows = patientMedications.flatMap((medication) => {
    const payload = payloadOf(medication);
    if (!payload) return [];
    return [{
      medication_id: medicationCodeById.get(medication.id),
      patient_id: anonymizedPatientIdByRawId.get(medication.patient_id),
      ...Object.fromEntries(payloadKeys.map((key) => [`ficha_${key}`, payload[key]])),
    }];
  });

  const otherTables = OTHER_TABLES.flatMap(([key, tableName]) => {
    const source = raw[key] ?? [];
    if (source.length === 0) return [];
    const rows = source.map((row) => {
      const visit = visitById.get(row.visit_id as string);
      const patientId = (row.patient_id as string | undefined) ?? visit?.patient_id;
      const fields = Object.entries(row).filter(([column]) => !isInternalColumn(column));
      return {
        visit_id: anonymizedVisitIdByRawId.get(row.visit_id as string),
        patient_id: anonymizedPatientIdByRawId.get(patientId ?? ''),
        ...Object.fromEntries(fields.map(([column, value]) => [genericColumn(column), value])),
        ...(Array.isArray(row.medication_ids)
          ? { medication_ids: row.medication_ids.map((id) => medicationCodeById.get(String(id)) ?? '').join('|') }
          : {}),
      };
    });
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    return [makeTable(`${tableName}.csv`, tableName.slice(0, 31), columns, rows)];
  });

  const VISIT_ID_COLUMNS = ['visit_id', 'patient_id', 'study_code', 'visit_type', 'visit_date'];
  const ASSESSMENT_COLUMNS = [
    'education_level', 'pregnancy_postpartum', 'biological_sex', 'race_ethnicity_risk', 'hypertension_present',
    'cv_pathology_present', 'comorbidities_present', 'recent_cvd_12m', 'hospital_er_use_12m', 'physical_activity_pattern',
    'social_support_absent', 'psychosocial_stress', 'chronic_med_count', 'recent_regimen_change', 'regimen_complexity_present',
    'adherence_problem', 'systolic_bp', 'diastolic_bp', 'heart_rate', 'weight_kg', 'height_cm', 'bmi', 'waist_cm', 'ldl_mg_dl',
    'hdl_mg_dl', 'non_hdl_mg_dl', 'fasting_glucose_mg_dl', 'hba1c_pct', 'score2_value', 'framingham_value', 'cv_risk_level',
    'smoker_status', 'diet_score', 'adverse_events_count', 'high_risk_medication_present',
  ];

  // Las columnas que ya existían van primero y en el mismo orden; las nuevas, siempre al final.
  const tables: ExportTable[] = [
    makeTable('pacientes.csv', 'Pacientes', [
      'patient_id', 'study_code', 'inclusion_date', 'age_at_inclusion', 'sex', 'IEXPAC_basal', 'IEXPAC_final', 'delta_IEXPAC',
      'Morisky_basal', 'Morisky_final', 'EQ5Dvas_basal', 'EQ5Dvas_final', 'delta_EQ5Dvas',
      ...PATIENT_EXTRA_FIELDS, 'PAM10_basal', 'PAM10_final', 'delta_PAM10', 'fecha_registro', 'fecha_modificacion',
    ], patientsCsvRows),
    makeTable('visitas.csv', 'Visitas', [
      'visit_id', 'patient_id', 'visit_type', 'visit_number', 'visit_date', 'scheduled_date',
      'visit_status', 'visita_realizada', 'extraordinary_reason', 'fecha_registro', 'fecha_modificacion',
    ], visitsCsvRows),
    makeTable('estratificaciones.csv', 'Estratificacion', [
      'visit_id', 'patient_id', 'score_cmo', 'nivel_cmo', 'nivel_cmo_calculado', 'IEXPAC', 'Morisky', 'EQ5D_vas',
      ...ASSESSMENT_COLUMNS,
      'visita_realizada', 'priority_override_reason', 'alcohol_use', 'physical_activity_level', 'safety_incidents',
      'fecha_registro', 'fecha_modificacion',
      'age_years', 'cmo_level', 'cmo_notes', 'cmo_recommendations', 'fecha_registro_cmo', 'fecha_modificacion_cmo',
    ], stratificationCsvRows),
    makeTable('intervenciones.csv', 'Intervenciones', [
      'intervention_id', 'visit_id', 'intervention_type', 'intervention_domain', 'cmo_pillar', 'priority_level', 'delivered',
      'linked_to_cmo_level', 'outcome', 'notes',
      'patient_id', 'study_code', 'visit_type', 'visit_date', 'visita_realizada', 'fecha_registro',
      'intervention_pillar', 'fecha_modificacion',
    ], interventionsCsvRows),
    makeTable('cuestionarios.csv', 'Cuestionarios', [
      'patient_id', 'visit_id', 'visit_type', 'questionnaire_type', 'total_score', 'secondary_score', 'responses_raw',
      'study_code', 'visit_date', 'fecha_registro', 'fecha_modificacion',
    ], questionnairesCsvRows),
    makeTable('dataset_maestro.csv', 'DatasetMaestro', [
      'study_code', 'patient_id', 'visit_type', 'visit_number', 'visit_date', 'edad', 'sexo', 'score_cmo', 'nivel_cmo',
      'nivel_cmo_calculado', 'IEXPAC', 'Morisky', 'EQ5D_vas', 'EQ5D_profile',
      ...ASSESSMENT_COLUMNS,
      'n_intervenciones', 'pilar_principal', 'outcome', 'fecha_inclusion', 'active_medications_count', 'polypharmacy',
      'therapeutic_groups_active',
      'visit_id', 'visit_status', 'visita_realizada', 'scheduled_date', 'priority_override_reason',
      'IEXPAC_q12', 'PAM10', 'PAM10_n_na', ...EQ5D_DIMENSIONS.map((dimension) => `EQ5D_${dimension}`),
      'total_session_minutes', 'additional_admin_minutes', 'recommendation_to_professional', 'recommendation_status',
      'patient_continues_program', 'coste_conocido_total', 'n_costes_pendientes',
    ], datasetMaestroRows),
    makeTable('medicacion_por_visita.csv', 'Medicacion', [
      'medication_row_id', 'visit_id', 'patient_id', 'study_code', 'visit_type', 'visit_date', 'medication_name',
      'active_ingredient', 'atc_code', 'atc_group', 'dose_text', 'frequency_text', 'route_text', 'indication', 'start_date',
      'end_date', 'is_active', 'selection_source',
      'visita_realizada', 'visit_date_real', 'medication_id',
    ], medicationByVisitRows),
    ...(raw.costItems ? [makeTable('costes_por_visita.csv', 'Costes', [
      'visit_id', 'patient_id', 'study_code', 'visit_type', 'visit_date', 'concepto', 'cantidad', 'precio_unitario_aplicado',
      'coste_total', 'estado_coste', 'origen_precio', 'fecha_valoracion', 'observaciones',
      'visita_realizada', 'visit_date_real', 'catalog_code', 'pricing_mode', 'fecha_registro', 'fecha_modificacion',
    ], costRows)] : []),
    makeTable('cuestionarios_items.csv', 'CuestionariosItems', [...VISIT_ID_COLUMNS, ...ITEM_COLUMNS, 'score_iexpac', 'score_morisky', 'score_eq5d_vas', 'score_pam10'], itemRows),
    makeTable('proceso_por_visita.csv', 'ProcesoPorVisita', [
      ...VISIT_ID_COLUMNS, 'visita_realizada', ...PROCESS_FIELDS, 'fecha_registro', 'fecha_modificacion',
    ], processRows),
    makeTable('factores_cmo.csv', 'FactoresCMO', ['visit_id', 'patient_id', 'code', 'label', 'points', 'rationale'], factorRows),
    makeTable('medicacion_historico.csv', 'MedicacionHistorico', [
      'medication_id', 'patient_id', 'study_code', 'medication_name', 'selected_label_snapshot', 'active_ingredient', 'atc_code',
      'strength', 'form', 'route', 'catalog_source', 'source_code', 'dose_text', 'frequency_text', 'route_text', 'indication',
      'start_date', 'end_date', 'is_active', 'selection_source', 'fecha_registro', 'fecha_modificacion',
      ...CONCEPT_COLUMNS, ...PRODUCT_COLUMNS,
    ], historyRows),
    makeTable('eventos_medicacion.csv', 'EventosMedicacion', [
      'visit_id', 'patient_id', 'medication_id', 'medication_name', 'event_type', 'fecha_evento',
      ...MEDICATION_CHANGE_FIELDS.flatMap((field) => [`${field}_antes`, `${field}_despues`]),
      ...MEDICATION_EXTRA_CHANGE_FIELDS.flatMap((field) => [`${field}_antes`, `${field}_despues`]),
    ], eventRows),
    ...(raw.planItems ? [makeTable('plan_visita.csv', 'PlanVisita', [
      'patient_id', 'visit_id_origen', 'kind', 'label', 'catalog_code', 'status', 'visit_id_cierre', 'fecha_cierre',
      'outcome_note', 'dropped_reason', 'fecha_registro', 'fecha_modificacion',
    ], planRows)] : []),
    ...(raw.documents ? [makeTable('documentos_por_visita.csv', 'DocumentosPorVisita', [
      'visit_id', 'patient_id', 'document_type', 'mime_type', 'file_size', 'fecha_registro', 'fecha_modificacion',
    ], documentRows)] : []),
    makeTable('textos_libres.csv', 'TextosLibres', ['patient_id', 'visit_id', 'origen', 'texto'], textRows),
    makeTable('puntuaciones_sin_visita.csv', 'PuntuacionesSinVisita', [
      'puntuacion_id', 'score', 'priority', 'calculated_priority', 'priority_override_reason', 'level', 'notes', 'factors',
      'recommendations', 'fecha_registro', 'fecha_modificacion',
    ], orphanRows),
    makeTable('medicacion_ficha_cima.csv', 'FichaCIMA', ['medication_id', 'patient_id', ...payloadKeys.map((key) => `ficha_${key}`)], payloadRows),
    ...otherTables,
    buildCoverage(raw),
  ];

  const control = (tabla: string, source: Row[] | null, exported: number, motivo: string) => ({
    tabla,
    filas_leidas: source?.length,
    filas_exportadas: source ? exported : undefined,
    diferencia: source ? source.length - exported : undefined,
    motivo: !source ? 'la tabla no existe; archivo omitido' : source.length === exported ? '' : motivo,
  });
  tables.push(makeTable('control_exportacion.csv', 'Control', ['tabla', 'filas_leidas', 'filas_exportadas', 'diferencia', 'motivo'], [
    control('patients', raw.patients, patients.length, ''),
    control('visits', raw.visits, visits.length, ''),
    control('clinical_assessments', raw.assessments, assessments.filter((row) => visitById.has(row.visit_id)).length, 'evaluación sin visita asociada'),
    control('cmo_scores', raw.cmoScores, scoreByVisitId.size + orphanRows.length, 'más de una puntuación para la misma visita'),
    control('interventions', raw.interventions, interventionsCsvRows.length, ''),
    control('questionnaire_responses', raw.questionnaires, questionnaires.length, 'sin visita asociada o código de cuestionario no reconocido'),
    control('visit_process_records', raw.processRecords, processRows.length, ''),
    control('patient_medications', raw.medications, historyRows.length, ''),
    control('visit_medication_events', raw.medicationEvents, eventRows.length, ''),
    control('visit_cost_items', raw.costItems, costRows.length, ''),
    control('visit_plan_items', raw.planItems, planRows.length, ''),
    control('visit_documents', raw.documents, documentRows.length, 'documento sin visita asociada'),
    ...([
      ['medication_catalog', raw.medicationCatalog, patientMedications.map((row) => row.medication_catalog_id)],
      ['med_catalog_concepts', raw.drugConcepts, patientMedications.map((row) => (row as unknown as Row).catalog_concept_id)],
      ['med_catalog_products', raw.drugProducts, patientMedications.map((row) => (row as unknown as Row).catalog_product_id)],
      ['cost_catalog_items', raw.costCatalog, (raw.costItems ?? []).map((row) => row.catalog_item_id)],
    ] as Array<[string, Row[] | null | undefined, unknown[]]>).map(([name, source, usedIds]) => {
      const used = new Set(usedIds);
      return control(name, source ?? null, (source ?? []).filter((row) => used.has(row.id)).length, 'catálogo de referencia: solo cuentan las filas usadas');
    }),
    ...OTHER_TABLES.map(([key, tableName]) => control(tableName, raw[key] ?? null, raw[key]?.length ?? 0, '')),
  ]));

  tables.push(buildDictionary(tables));
  return tables;
}

function escapeSpsLabel(value: string): string {
  return value.replace(/'/g, "''");
}

/** Sintaxis de lectura del CSV; los formatos se deciden por los valores de la tabla. */
export function buildSpsSyntax(table: ExportTable, datasetName: string): string {
  const encoder = new TextEncoder();
  const numericColumns = new Set<string>();
  const variableDefs = table.columns.map((column) => {
    const values = table.rows.map((row) => row[column]);
    let kind = columnKind(values);
    if (kind === 'empty') kind = isDateColumn(column) ? 'date' : VALUE_CODES[column] ? 'integer' : 'text';
    if (kind === 'integer' || kind === 'decimal') numericColumns.add(column);
    const width = values.reduce<number>((max, value) => Math.max(max, encoder.encode(String(value)).length), 1);
    const format = kind === 'date' ? 'SDATE10' : kind === 'integer' ? 'F8.0' : kind === 'decimal' ? 'F8.2' : `A${width}`;
    return `  ${column} ${format}`;
  });

  const variableLabelLines = table.columns
    .map((column) => `  ${column} '${escapeSpsLabel(variableLabel(table.fileName, column))}'`)
    .join('\n');

  const valueLabelBlocks = table.columns
    .filter((column) => VALUE_CODES[column] && numericColumns.has(column))
    .map((column) => {
      const lines = Object.entries(VALUE_CODES[column]).map(([code, label]) => `    ${code} '${escapeSpsLabel(label)}'`);
      return `VALUE LABELS ${column}\n${lines.join('\n')}\n.`;
    });

  return [
    `* Archivo de sintaxis SPSS para ${datasetName}.`,
    '* Recomendación: definir codificación UTF-8 en IBM SPSS antes de ejecutar.',
    'SET DECIMAL=DOT.',
    'GET DATA',
    '  /TYPE=TXT',
    `  /FILE='${table.fileName}'`,
    `  /ENCODING='UTF8'`,
    '  /DELCASE=LINE',
    `  /DELIMITERS=','`,
    `  /QUALIFIER='"'`,
    '  /ARRANGEMENT=DELIMITED',
    '  /FIRSTCASE=2',
    '  /VARIABLES=',
    ...variableDefs,
    '.',
    'CACHE.',
    'EXECUTE.',
    `VARIABLE LABELS\n${variableLabelLines}\n.`,
    ...valueLabelBlocks,
    'EXECUTE.',
  ].join('\n');
}
