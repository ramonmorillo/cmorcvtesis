-- Solo lectura: permite al equipo autenticado leer y exportar los cuestionarios.
-- No modifica datos ni las políticas de inserción, actualización o borrado.
create policy questionnaire_responses_select_team
on public.questionnaire_responses
for select to authenticated
using (exists (select 1 from public.visits v where v.id = questionnaire_responses.visit_id));

-- Reversión: drop policy questionnaire_responses_select_team on public.questionnaire_responses;
