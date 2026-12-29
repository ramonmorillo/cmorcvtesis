import { describe, expect, it } from 'vitest';

import { buildExportTables, buildSpsSyntax, COLUMN_COVERAGE, type ExportTable, type RawExportData } from '../src/services/exportRows';
import { buildExportFiles, EXPORT_PAGE_SIZE, fetchAllRows } from '../src/services/exportService';

// Todos los datos son ficticios.
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const t = (d: number) => `2026-01-${String(d).padStart(2, '0')}T10:00:00+00:00`;
const cat = { display_name: 'Farmaco A', active_ingredient: 'a', atc_code: 'C10AA05', strength: '10 mg', form: 'comp', route: 'oral', source: 'external_cima', source_code: '12345' };
const med = (n: number, extra: object) => ({ id: u(n), patient_id: u(1), medication_catalog_id: u(900), catalog_concept_id: null, catalog_product_id: null, selection_source: 'cima', selected_label_snapshot: 'Farmaco A', dose_text: '1', frequency_text: '24h', route_text: 'oral', indication: 'HTA', start_date: '2025-01-01', end_date: null, is_active: true, notes: 'nota med', created_at: t(n - 39), updated_at: t(n - 39), medication_catalog: cat, ...extra });
const q = (n: number, visit: number, code: string, responses: object) => ({ id: u(n), visit_id: u(visit), questionnaire_code: code, measurement_id: null, responses, created_at: t(2), updated_at: t(3) });
const db: Record<string, any[]> = {
  patients: [
    { id: u(1), study_code: 'FICT-1', inclusion_date: '2026-01-02', age_at_inclusion: 60, sex: 'female', created_at: t(1), screening_date: '2026-01-01', pharmacy_site: 'S', consent_signed: true, inclusion_ok: true, exclusion_reason: null, recruitment_status: 'active', cardiovascular_disease_established: 'no', hypertension: 'yes', dyslipidemia: 'yes', diabetes: 'no', chronic_kidney_disease: 'unknown', obesity: 'no', notes: 'nota paciente' },
    { id: u(2), study_code: 'FICT-2', inclusion_date: null, age_at_inclusion: null, sex: null, created_at: t(2), consent_signed: false, chronic_kidney_disease: 'yes', notes: null },
  ],
  visits: [
    { id: u(11), patient_id: u(1), visit_type: 'baseline', visit_number: 1, visit_date: '2026-01-02', scheduled_date: '2026-01-02', created_at: t(2), visit_status: 'completed', extraordinary_reason: null, notes: 'nota visita' },
    { id: u(12), patient_id: u(1), visit_type: 'month_12', visit_number: 2, visit_date: null, scheduled_date: '2027-01-02', created_at: t(3), visit_status: 'scheduled', extraordinary_reason: null, notes: null },
  ],
  cmo_scores: [
    { id: u(21), visit_id: u(11), score: 20, priority: 2, calculated_priority: 3, priority_override_reason: 'juicio', factors: [{ code: 'edad', label: 'Edad', points: 3, rationale: '50-69' }], created_at: t(2) },
    { id: u(22), visit_id: null, score: 5, priority: 3, calculated_priority: null, priority_override_reason: null, factors: null, created_at: t(2) },
  ],
  interventions: [{ id: u(31), visit_id: u(11), intervention_type: 'educacion', intervention_domain: 'Motivacion', priority_level: 'high', delivered: true, linked_to_cmo_level: '2', outcome: 'ok', notes: 'n', created_at: t(2) }],
  clinical_assessments: [{ id: u(35), visit_id: u(11), hypertension_present: true, systolic_bp: 130.5, ldl_mg_dl: 100, cv_risk_level: '2', smoker_status: 'no', alcohol_use: 'none', physical_activity_level: 'low', safety_incidents: null, created_at: t(2), updated_at: t(4) }],
  questionnaire_responses: [
    q(61, 11, 'IEXPAC', { q1: 5, q2: 5, q3: 5, q4: 5, q5: 5, q6: 5, q7: 5, q8: 5, q9: 5, q10: 5, q11: 5, q12: 2 }),
    q(62, 11, 'MORISKY_GREEN', { q1: false, q2: true, q3: false, q4: false }),
    q(63, 11, 'EQ5D_5L', { mobility: 1, selfcare: 1, activities: 2, pain: 3, anxiety: 1, vas: 70, profile: '11231' }),
    q(64, 11, 'PAM10', { q1: 5, q2: 5, q3: 3, q4: 4, q5: 4, q6: 4, q7: 4, q8: 4, q9: 4, q10: 4 }),
  ],
  patient_medications: [med(40, {}), med(41, { is_active: false, end_date: '2026-01-02' })],
  visit_medication_events: [{ id: u(50), visit_id: u(11), patient_medication_id: u(41), event_type: 'stopped', old_value: { dose_text: '1', is_active: true, end_date: null, medication_catalog_id: u(900) }, new_value: { dose_text: '1', is_active: false, end_date: '2026-01-02', medication_catalog_id: u(900) }, created_at: t(2) }],
  visit_process_records: [{ id: u(70), patient_id: u(1), visit_id: u(11), total_session_minutes: 30, additional_admin_minutes: 5, recommendation_to_professional: true, recommendation_status: 'accepted', patient_continues_program: true, stratification_performed: true, operational_incidents: null, equipment_cost: 0, created_at: t(2), updated_at: t(2) }],
  visit_cost_items: [{ id: u(80), visit_id: u(11), patient_id: u(1), concept_label_snapshot: 'Discos', quantity: 2, unit_price_applied: 6.9, price_source: 'catalog', price_applied_at: t(2), notes: null, created_at: t(2) }],
  visit_plan_items: [{ id: u(85), patient_id: u(1), origin_visit_id: u(11), kind: 'test', label: 'MAPA', catalog_code: 'abpm', status: 'pending', completed_visit_id: null, completed_at: null, outcome_note: null, dropped_reason: null, created_at: t(2) }],
  visit_documents: [{ id: u(90), visit_id: u(11), document_type: 'lab', mime_type: 'application/pdf', file_size: 1000, notes: 'nota doc', created_at: t(2) }],
};

const raw = (): RawExportData => ({
  patients: db.patients,
  visits: db.visits,
  cmoScores: db.cmo_scores,
  interventions: db.interventions,
  assessments: db.clinical_assessments,
  questionnaires: db.questionnaire_responses,
  processRecords: db.visit_process_records,
  medications: db.patient_medications,
  medicationEvents: db.visit_medication_events,
  costItems: db.visit_cost_items,
  planItems: db.visit_plan_items,
  documents: db.visit_documents,
});

/** Salida del código anterior a esta ampliación, con estos mismos datos. */
const PREVIOUS_OUTPUT: Record<string, string[]> = {
  "pacientes.csv": [
    "patient_id,study_code,inclusion_date,age_at_inclusion,sex,IEXPAC_basal,IEXPAC_final,delta_IEXPAC,Morisky_basal,Morisky_final,EQ5Dvas_basal,EQ5Dvas_final,delta_EQ5Dvas",
    "P0001,FICT-1,2026-01-02,60,female,10,,,1,,70,,",
    "P0002,FICT-2,,,,,,,,,,,",
  ],
  "visitas.csv": [
    "visit_id,patient_id,visit_type,visit_number,visit_date,scheduled_date",
    "V00001,P0001,baseline,1,2026-01-02,2026-01-02",
    "V00002,P0001,month_12,2,,2027-01-02",
  ],
  "estratificaciones.csv": [
    "visit_id,patient_id,score_cmo,nivel_cmo,nivel_cmo_calculado,IEXPAC,Morisky,EQ5D_vas,education_level,pregnancy_postpartum,biological_sex,race_ethnicity_risk,hypertension_present,cv_pathology_present,comorbidities_present,recent_cvd_12m,hospital_er_use_12m,physical_activity_pattern,social_support_absent,psychosocial_stress,chronic_med_count,recent_regimen_change,regimen_complexity_present,adherence_problem,systolic_bp,diastolic_bp,heart_rate,weight_kg,height_cm,bmi,waist_cm,ldl_mg_dl,hdl_mg_dl,non_hdl_mg_dl,fasting_glucose_mg_dl,hba1c_pct,score2_value,framingham_value,cv_risk_level,smoker_status,diet_score,adverse_events_count,high_risk_medication_present",
    "V00001,P0001,20,2,3,10,1,70,,,,,1,,,,,,,,,,,,130.5,,,,,,,100,,,,,,,2,no,,,",
    "V00002,P0001,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,",
  ],
  "intervenciones.csv": [
    "intervention_id,visit_id,intervention_type,intervention_domain,cmo_pillar,priority_level,delivered,linked_to_cmo_level,outcome,notes",
    "I000001,V00001,educacion,Motivacion,Motivacion,high,1,2,ok,n",
  ],
  "cuestionarios.csv": [
    "patient_id,visit_id,visit_type,questionnaire_type,total_score,secondary_score,responses_raw",
    "P0001,V00001,baseline,iexpac,10,2,\"{\"\"q1\"\":5,\"\"q2\"\":5,\"\"q3\"\":5,\"\"q4\"\":5,\"\"q5\"\":5,\"\"q6\"\":5,\"\"q7\"\":5,\"\"q8\"\":5,\"\"q9\"\":5,\"\"q10\"\":5,\"\"q11\"\":5,\"\"q12\"\":2}\"",
    "P0001,V00001,baseline,morisky,1,,\"{\"\"q1\"\":false,\"\"q2\"\":true,\"\"q3\"\":false,\"\"q4\"\":false}\"",
    "P0001,V00001,baseline,eq5d,,70,\"{\"\"mobility\"\":1,\"\"selfcare\"\":1,\"\"activities\"\":2,\"\"pain\"\":3,\"\"anxiety\"\":1,\"\"vas\"\":70,\"\"profile\"\":\"\"11231\"\"}\"",
    "P0001,V00001,baseline,pam10,41,,\"{\"\"q1\"\":5,\"\"q2\"\":5,\"\"q3\"\":3,\"\"q4\"\":4,\"\"q5\"\":4,\"\"q6\"\":4,\"\"q7\"\":4,\"\"q8\"\":4,\"\"q9\"\":4,\"\"q10\"\":4}\"",
  ],
  "dataset_maestro.csv": [
    "study_code,patient_id,visit_type,visit_number,visit_date,edad,sexo,score_cmo,nivel_cmo,nivel_cmo_calculado,IEXPAC,Morisky,EQ5D_vas,EQ5D_profile,education_level,pregnancy_postpartum,biological_sex,race_ethnicity_risk,hypertension_present,cv_pathology_present,comorbidities_present,recent_cvd_12m,hospital_er_use_12m,physical_activity_pattern,social_support_absent,psychosocial_stress,chronic_med_count,recent_regimen_change,regimen_complexity_present,adherence_problem,systolic_bp,diastolic_bp,heart_rate,weight_kg,height_cm,bmi,waist_cm,ldl_mg_dl,hdl_mg_dl,non_hdl_mg_dl,fasting_glucose_mg_dl,hba1c_pct,score2_value,framingham_value,cv_risk_level,smoker_status,diet_score,adverse_events_count,high_risk_medication_present,n_intervenciones,pilar_principal,outcome,fecha_inclusion,active_medications_count,polypharmacy,therapeutic_groups_active",
    "FICT-1,P0001,Basal,1,2026-01-02,60,female,20,2,3,10,1,70,11231,,,,,1,,,,,,,,,,,,130.5,,,,,,,100,,,,,,,2,no,,,,1,Motivacion,ok,2026-01-02,1,0,C",
    "FICT-1,P0001,Mes 12,2,,60,female,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,0,,,2026-01-02,1,0,C",
  ],
  "medicacion_por_visita.csv": [
    "medication_row_id,visit_id,patient_id,study_code,visit_type,visit_date,medication_name,active_ingredient,atc_code,atc_group,dose_text,frequency_text,route_text,indication,start_date,end_date,is_active,selection_source",
    "M000001,V00001,P0001,FICT-1,Basal,2026-01-02,Farmaco A,a,C10AA05,C,1,24h,oral,HTA,2025-01-01,,1,cima",
    "M000002,V00002,P0001,FICT-1,Mes 12,2027-01-02,Farmaco A,a,C10AA05,C,1,24h,oral,HTA,2025-01-01,,1,cima",
  ],
  "costes_por_visita.csv": [
    "visit_id,patient_id,study_code,visit_type,visit_date,concepto,cantidad,precio_unitario_aplicado,coste_total,estado_coste,origen_precio,fecha_valoracion,observaciones",
    "V00001,P0001,FICT-1,Basal,2026-01-02,Discos,2,6.9,13.8,conocido,catalog,2026-01-02,",
  ],
};

const tables = buildExportTables(raw());
const table = (fileName: string) => tables.find((item) => item.fileName === fileName) as ExportTable;
const decode = (data: Uint8Array) => new TextDecoder().decode(data);

describe('exportación completa', () => {
  it('mantiene nombre, orden y valor de las columnas que ya se exportaban', () => {
    const files = new Map(buildExportFiles(raw()).map((file) => [file.name, decode(file.data)]));
    for (const [fileName, previousLines] of Object.entries(PREVIOUS_OUTPUT)) {
      const lines = (files.get(fileName) ?? '').split('\n');
      expect(lines).toHaveLength(previousLines.length);
      previousLines.forEach((previous, index) => expect(lines[index].startsWith(`${previous},`), `${fileName} línea ${index}`).toBe(true));
    }
  });

  it('marca la visita no realizada y deja vacía su fecha real', () => {
    const rows = table('medicacion_por_visita.csv').rows.filter((row) => row.visit_id === 'V00002');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toMatchObject({ visita_realizada: 0, visit_date_real: '' });
    expect(table('visitas.csv').rows.map((row) => row.visita_realizada)).toEqual([1, 0]);
  });

  it('no da por realizada una visita cancelada aunque tenga fecha', () => {
    const data = raw();
    data.visits = [{ ...db.visits[0], visit_status: 'cancelled' }];
    const visits = buildExportTables(data).find((item) => item.fileName === 'visitas.csv');
    expect(visits?.rows[0].visita_realizada).toBe(0);
  });

  it('incluye los cuatro cuestionarios y cuenta los N/A de PAM-10', () => {
    expect(table('cuestionarios.csv').rows.map((row) => row.questionnaire_type)).toEqual(['iexpac', 'morisky', 'eq5d', 'pam10']);
    expect(table('cuestionarios_items.csv').rows[0]).toMatchObject({ iexpac_q12: 2, morisky_q1: 0, morisky_q2: 1, eq5d_pain: 3, eq5d_vas: 70, pam10_q10: 4, score_iexpac: 10, score_morisky: 1, score_eq5d_vas: 70, score_pam10: 41 });
    expect(table('dataset_maestro.csv').rows[0]).toMatchObject({ PAM10: 41, PAM10_n_na: 2, coste_conocido_total: 13.8, n_costes_pendientes: 0 });
    expect(table('dataset_maestro.csv').rows[1]).toMatchObject({ PAM10_n_na: '', coste_conocido_total: '' });
  });

  it('conserva la medicación suspendida con su fecha de fin', () => {
    expect(table('medicacion_historico.csv').rows[1]).toMatchObject({ medication_id: 'MED0002', is_active: 0, end_date: '2026-01-02' });
    expect(table('eventos_medicacion.csv').rows[0]).toMatchObject({ medication_id: 'MED0002', event_type: 'stopped', is_active_antes: 1, is_active_despues: 0 });
  });

  it('ninguna columna contiene un UUID', () => {
    const data = raw();
    data.visits = [{ ...db.visits[0], notes: `ver ${db.visits[0].id}` }, db.visits[1]];
    const content = buildExportTables(data).flatMap((item) => item.rows.flatMap((row) => Object.values(row))).join('|');
    expect(content).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('exporta aparte las puntuaciones sin visita, sin asignarlas a nadie', () => {
    expect(table('puntuaciones_sin_visita.csv').rows).toEqual([expect.objectContaining({ puntuacion_id: 'S0001', score: 5, priority: 3 })]);
    expect(table('control_exportacion.csv').rows.find((row) => row.tabla === 'cmo_scores')).toMatchObject({ filas_leidas: 2, filas_exportadas: 2, diferencia: 0 });
  });

  it('omite una tabla opcional inexistente y lo indica', () => {
    const data = { ...raw(), planItems: null };
    const result = buildExportTables(data);
    expect(result.some((item) => item.fileName === 'plan_visita.csv')).toBe(false);
    const control = result.find((item) => item.fileName === 'control_exportacion.csv');
    expect(control?.rows.find((row) => row.tabla === 'visit_plan_items')?.motivo).toBe('la tabla no existe; archivo omitido');
  });

  it('escribe la cabecera completa aunque no haya filas', () => {
    const files = buildExportFiles({ ...raw(), questionnaires: [] });
    const csv = decode(files.find((file) => file.name === 'cuestionarios.csv')!.data);
    expect(csv.trim()).toBe(table('cuestionarios.csv').columns.join(','));
  });

  it('no repite nombres de variable, que en SPSS no distinguen mayúsculas', () => {
    for (const { fileName, columns } of tables) expect(new Set(columns.map((column) => column.toLowerCase())).size, fileName).toBe(columns.length);
  });

  it('etiqueta todas las variables', () => {
    for (const row of table('diccionario_variables.csv').rows) expect(String(row.etiqueta).startsWith(String(row.variable) + ' ('), String(row.variable)).toBe(false);
    const cvRisk = table('diccionario_variables.csv').rows.find((row) => row.variable === 'cv_risk_level');
    expect(cvRisk?.etiqueta).toContain('Nivel CMO calculado (no es riesgo cardiovascular)');
  });

  it('genera sintaxis SPSS con formatos según los valores', () => {
    const sps = buildSpsSyntax(table('dataset_maestro.csv'), 'Maestro');
    expect(sps).toContain('SET DECIMAL=DOT.');
    expect(sps).toContain('  visit_date SDATE10\n');
    expect(sps).toContain('  systolic_bp F8.2\n');
    expect(sps).toContain('  edad F8.0\n');
    expect(sps).toContain("VALUE LABELS polypharmacy\n    0 'No'\n    1 'Sí'\n.");
    expect(sps).not.toMatch(/SET UNICODE|MISSING VALUES|^FORMATS/m);
  });
});

describe('lectura paginada', () => {
  it('recupera más de 1.000 filas, también si la API devuelve menos de las pedidas', async () => {
    const source = Array.from({ length: 1234 }, (_, index) => ({ n: index }));
    for (const apiLimit of [EXPORT_PAGE_SIZE, 100]) {
      const { data } = await fetchAllRows(async (from, to) => ({ data: source.slice(from, Math.min(to + 1, from + apiLimit)), error: null }));
      expect(data).toEqual(source);
    }
  });

  it('no devuelve datos parciales si falla una página', async () => {
    const result = await fetchAllRows(async (from) =>
      from === 0 ? { data: [{ n: 1 }], error: null } : { data: null, error: { message: 'fallo' } },
    );
    expect(result).toEqual({ data: [], error: { message: 'fallo' } });
  });
});

describe('no queda ningún dato fuera', () => {
  // Cada columna no excluida recibe un valor único que debe aparecer en algún archivo.
  const sentinelData = () => {
    let counter = 0;
    const next = () => (counter += 1);
    const row = (tabla: string, keys: Record<string, unknown>) => {
      const values = Object.entries(COLUMN_COVERAGE[tabla])
        .filter(([, destino]) => !destino.startsWith('EXCLUIDA'))
        .map(([column]) => {
          const n = next();
          const isDate = column.endsWith('_date') || column.endsWith('_at');
          return [column, isDate ? new Date(Date.UTC(2000, 0, n)).toISOString().slice(0, 10) : `dato${n}x`];
        });
      return { ...Object.fromEntries(values), ...keys };
    };
    const change = () => Object.fromEntries(['dose_text', 'frequency_text', 'route_text', 'indication', 'start_date', 'end_date', 'is_active', 'notes', 'selection_source'].map((field) => [field, `cambio${next()}x`]));

    const data: RawExportData = {
      patients: [row('patients', { id: 'p', created_at: '1999-01-01' })],
      visits: [row('visits', { id: 'v', patient_id: 'p' })],
      cmoScores: [row('cmo_scores', { visit_id: 'v', factors: [{ code: 'factorC', label: 'factorL', points: 'factorP', rationale: 'factorR' }] })],
      interventions: [row('interventions', { id: 'i', visit_id: 'v' })],
      assessments: [row('clinical_assessments', { visit_id: 'v' })],
      questionnaires: [row('questionnaire_responses', { visit_id: 'v', questionnaire_code: 'IEXPAC', responses: { q1: 'respuesta1x' } })],
      processRecords: [row('visit_process_records', { visit_id: 'v' })],
      medications: [{
        ...row('patient_medications', { id: 'm', patient_id: 'p', medication_catalog_id: 'mc', catalog_concept_id: 'c', catalog_product_id: 'pr', selected_source_payload: { psum: 'ficha1x' } }),
        medication_catalog: row('medication_catalog', {}),
      }],
      medicationEvents: [row('visit_medication_events', { visit_id: 'v', patient_medication_id: 'm', event_type: 'modified', old_value: change(), new_value: change() })],
      medicationCatalog: [],
      drugConcepts: [row('med_catalog_concepts', { id: 'c' })],
      drugProducts: [row('med_catalog_products', { id: 'pr' })],
      costItems: [row('visit_cost_items', { visit_id: 'v', patient_id: 'p', catalog_item_id: 'cc', quantity: 7, unit_price_applied: 3, price_source: 'manual' })],
      costCatalog: [row('cost_catalog_items', { id: 'cc' })],
      planItems: [row('visit_plan_items', { patient_id: 'p', origin_visit_id: 'v', completed_visit_id: 'v' })],
      documents: [row('visit_documents', { visit_id: 'v' })],
      customFields: [{ id: 'f', visit_id: 'v', field_key: 'campo1x', field_value: 'valor1x', created_at: '2026-01-01' }],
    };
    return data;
  };

  it('cada columna registrada aparece en alguno de los archivos', () => {
    const data = sentinelData();
    const result = buildExportTables(data);
    const content = result
      .filter((item) => !['diccionario_variables.csv', 'cobertura_columnas.csv'].includes(item.fileName))
      .flatMap((item) => item.rows.flatMap((row) => Object.values(row)))
      .join('|');
    const sentinels = JSON.stringify(data).match(/(dato|cambio|ficha|respuesta|campo|valor)\d+x|factor[CLPR]/g) ?? [];
    // Los valores de cantidad, precio y origen del coste son numéricos o codificados y se fijan aparte.
    expect(sentinels.filter((value) => !content.includes(value))).toEqual([]);
    expect(result.find((item) => item.fileName === 'costes_por_visita.csv')?.rows[0]).toMatchObject({ cantidad: 7, precio_unitario_aplicado: 3, origen_precio: 'manual' });
    expect(result.find((item) => item.fileName === 'visit_custom_fields.csv')?.rows[0]).toMatchObject({ visit_id: 'V00001', patient_id: 'P0001', field_value: 'valor1x' });
  });

  it('señala las columnas que la exportación no conoce', () => {
    const data = raw();
    data.visits = [{ ...db.visits[0], columna_nueva: 1 }];
    const coverage = buildExportTables(data).find((item) => item.fileName === 'cobertura_columnas.csv');
    expect(coverage?.rows.filter((row) => String(row.destino).startsWith('SIN EXPORTAR'))).toEqual([
      expect.objectContaining({ tabla: 'visits', columna: 'columna_nueva' }),
    ]);
  });
});
