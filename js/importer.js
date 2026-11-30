// Leitura da planilha padronizada (Base_Dados_Clinica.xlsx) e gravação no Supabase.
// Regras: Base_Semanal, Leads_Canal e Reuniao_Semanal são "upsert" por semana;
// Contratos, Financeiro e Plano_Acao substituem os registros das semanas presentes no arquivo.
import { sb, unwrap } from "./supabase.js";
import { Fisios, Metas, Importacoes } from "./api.js";
import { METAS_PADRAO } from "./config.js";

const HEADER_ROW = 2; // linha 3 da planilha (índice 0)

// Cabeçalhos do modelo, na ordem das colunas: se uma célula de cabeçalho foi apagada na planilha, o nome é recuperado pela posição.
const CABECALHOS = {
  Base_Semanal: ["id_semana", "Início", "Fim", "Mês", "Leads recebidos", "Aval. agendadas", "Aval. canceladas", "Aval. realizadas Fisio 1", "Aval. realizadas Fisio 2", "Contratos fechados Fisio 1", "Contratos fechados Fisio 2",
    "Atendimentos Fisio 1", "Atendimentos Fisio 2", "Cancelamentos de atendimentos", "Novos pacientes", "Horários disponíveis manhã", "Horários ocupados manhã", "Horários disponíveis tarde", "Horários ocupados tarde",
    "Tempo médio atend. Fisio 1 (min)", "Desvio padrão Fisio 1 (min)", "Tempo médio atend. Fisio 2 (min)", "Desvio padrão Fisio 2 (min)", "Observações"],
  Contratos: ["Data", "id_semana", "Mês", "Paciente", "Tipo", "Fisioterapeuta", "Protocolo / descrição", "Nº sessões", "Valor (R$)", "Condição de pagamento", "Forma de pagamento", "Parcelas", "Status pagamento", "Canal de ingresso", "Observações"],
  Financeiro: ["Data", "id_semana", "Mês", "Categoria", "Tipo de custo", "Descrição", "Valor (R$)", "Status", "Vencimento", "Paciente / fornecedor", "Observações"],
  Leads_Canal: ["id_semana", "Canal", "Quantidade", "Observações"],
};

function lerAba(wb, nome, avisos) {
  const ws = wb.Sheets[nome];
  if (!ws) return null;
  const linhas = window.XLSX.utils.sheet_to_json(ws, { header: 1, range: HEADER_ROW, raw: true, defval: null });
  const cab = (linhas[0] || []).map(h => (h == null ? "" : String(h).trim()));
  const esperado = CABECALHOS[nome] || [];
  esperado.forEach((h, i) => { if (!cab[i] && h) { cab[i] = h; avisos?.push(`Aba ${nome}: cabeçalho da coluna ${i + 1} estava vazio — tratado como "${h}". Restaure o título na planilha.`); } });
  return linhas.slice(1).map(l => { const o = {}; cab.forEach((h, i) => { if (h) o[h] = l[i]; }); return o; });
}

function data(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return null;
}
const n = v => (v == null || v === "" ? 0 : Number(v) || 0);
const nn = v => (v == null || v === "" ? null : Number(v));
const t = v => (v == null ? null : String(v).trim() || null);
const semanaOk = v => /^\d{4}-S\d{2}$/.test(String(v || ""));
const temDado = (o, chaves) => chaves.some(k => o[k] != null && o[k] !== "");

/** Lê o arquivo e devolve um resumo + dados prontos para gravar. */
export function analisar(arrayBuffer) {
  const wb = window.XLSX.read(arrayBuffer, { type: "array" });
  const out = { fisios: {}, metas: [], base: [], fisioRows: [], contratos: [], lancamentos: [], leads: [], reunioes: [], acoes: [], avisos: [] };

  const cfg = wb.Sheets["Config"];
  if (cfg) {
    const g = a => (cfg[a] ? t(cfg[a].v) : null);
    out.fisios = { 1: g("B5"), 2: g("B6") };
    for (let r = 10; r <= 20; r++) {
      const ind = g("A" + r); if (!ind) continue;
      out.metas.push({ indicador: ind, meta_semanal: nn(cfg["B" + r]?.v), meta_mensal: nn(cfg["C" + r]?.v) });
    }
  } else out.avisos.push("Aba Config não encontrada: nomes dos fisioterapeutas e metas não serão importados.");

  const base = lerAba(wb, "Base_Semanal", out.avisos) || [];
  const chavesBase = ["Leads recebidos", "Aval. agendadas", "Aval. canceladas", "Aval. realizadas Fisio 1", "Aval. realizadas Fisio 2", "Contratos fechados Fisio 1", "Contratos fechados Fisio 2",
    "Atendimentos Fisio 1", "Atendimentos Fisio 2", "Cancelamentos de atendimentos", "Novos pacientes", "Horários disponíveis manhã", "Horários ocupados manhã", "Horários disponíveis tarde", "Horários ocupados tarde",
    "Tempo médio atend. Fisio 1 (min)", "Desvio padrão Fisio 1 (min)", "Tempo médio atend. Fisio 2 (min)", "Desvio padrão Fisio 2 (min)"];
  for (const r of base) {
    if (!semanaOk(r["id_semana"]) || !temDado(r, chavesBase)) continue;
    out.base.push({ id_semana: r["id_semana"], leads: n(r["Leads recebidos"]), aval_agendadas: n(r["Aval. agendadas"]), aval_canceladas: n(r["Aval. canceladas"]),
      cancel_atendimentos: n(r["Cancelamentos de atendimentos"]), novos_pacientes: n(r["Novos pacientes"]),
      horarios_disp_manha: n(r["Horários disponíveis manhã"]), horarios_ocup_manha: n(r["Horários ocupados manhã"]), horarios_disp_tarde: n(r["Horários disponíveis tarde"]), horarios_ocup_tarde: n(r["Horários ocupados tarde"]),
      observacoes: t(r["Observações"]) });
    for (const slot of [1, 2]) {
      out.fisioRows.push({ id_semana: r["id_semana"], slot, aval_realizadas: n(r[`Aval. realizadas Fisio ${slot}`]), contratos: n(r[`Contratos fechados Fisio ${slot}`]), atendimentos: n(r[`Atendimentos Fisio ${slot}`]),
        tempo_medio_min: nn(r[`Tempo médio atend. Fisio ${slot} (min)`]), desvio_min: nn(r[`Desvio padrão Fisio ${slot} (min)`]) });
    }
  }
  if (!wb.Sheets["Base_Semanal"]) out.avisos.push("Aba Base_Semanal não encontrada.");

  for (const r of lerAba(wb, "Contratos", out.avisos) || []) {
    const d = data(r["Data"]); if (!d) continue;
    const tipo = t(r["Tipo"]);
    if (!["Avaliação", "Protocolo"].includes(tipo)) { out.avisos.push(`Contrato de ${d} ignorado: tipo "${tipo}" inválido.`); continue; }
    out.contratos.push({ data: d, paciente: t(r["Paciente"]), tipo, fisio_nome: t(r["Fisioterapeuta"]), descricao: t(r["Protocolo / descrição"]), n_sessoes: nn(r["Nº sessões"]), valor: n(r["Valor (R$)"]),
      condicao: t(r["Condição de pagamento"]), forma_pagamento: t(r["Forma de pagamento"]), parcelas: nn(r["Parcelas"]) ?? 1, status_pagamento: t(r["Status pagamento"]) || "Pago", canal: t(r["Canal de ingresso"]), observacoes: t(r["Observações"]) });
  }
  if (out.contratos.length && out.contratos.every(c => !c.valor)) out.avisos.push("Todos os contratos estão com valor 0 — confira a coluna \"Valor (R$)\" da aba Contratos.");
  { const vistos = new Map(); for (const c of out.contratos) { const k = `${c.data}|${(c.paciente || "").toLowerCase()}|${c.tipo}`; vistos.set(k, (vistos.get(k) || 0) + 1); }
    const rep = [...vistos.entries()].filter(([, v]) => v > 1); if (rep.length) out.avisos.push(`${rep.length} paciente(s) com mais de um contrato do mesmo tipo na mesma data (ex.: ${rep[0][0].split("|")[1]}). Se for entrada + saldo do mesmo protocolo, registre um único contrato com o valor total e as parcelas no Financeiro — senão o número de contratos fica inflado.`); }
  for (const r of lerAba(wb, "Financeiro", out.avisos) || []) {
    const d = data(r["Data"]); if (!d) continue;
    const cat = t(r["Categoria"]);
    if (!["Receita", "Gasto", "Imposto", "Marketing"].includes(cat)) { out.avisos.push(`Lançamento de ${d} ignorado: categoria "${cat}" inválida.`); continue; }
    const tc = t(r["Tipo de custo"]);
    out.lancamentos.push({ data: d, categoria: cat, tipo_custo: cat === "Gasto" && ["Fixo", "Variável"].includes(tc) ? tc : null, descricao: t(r["Descrição"]), valor: n(r["Valor (R$)"]),
      status: t(r["Status"]) || "Pago", vencimento: data(r["Vencimento"]), contraparte: t(r["Paciente / fornecedor"]), observacoes: t(r["Observações"]) });
  }
  for (const r of lerAba(wb, "Leads_Canal", out.avisos) || []) {
    if (!semanaOk(r["id_semana"]) || !t(r["Canal"])) continue;
    const k = `${r["id_semana"]}|${t(r["Canal"])}`, ja = out.leads.find(l => `${l.id_semana}|${l.canal}` === k);
    if (ja) { ja.quantidade += n(r["Quantidade"]); if (!out.avisos.some(a => a.startsWith("Leads_Canal: linhas repetidas"))) out.avisos.push(`Leads_Canal: linhas repetidas da mesma semana e canal foram somadas (ex.: ${r["id_semana"]} / ${t(r["Canal"])}).`); continue; }
    out.leads.push({ id_semana: r["id_semana"], canal: t(r["Canal"]), quantidade: n(r["Quantidade"]), observacoes: t(r["Observações"]) });
  }
  { const anos = [...new Set(out.leads.map(l => l.id_semana.slice(0, 4)))].filter(a => Number(a) > new Date().getFullYear()); if (anos.length) out.avisos.push(`Leads_Canal: há semanas de ${anos.join(", ")} (ano futuro) — confira o id_semana.`); }
  for (const r of lerAba(wb, "Reuniao_Semanal") || []) {
    if (!semanaOk(r["id_semana"])) continue;
    const pj = t(r["Algo prejudicando a experiência?"]);
    if (out.reunioes.some(x => x.id_semana === r["id_semana"])) { out.avisos.push(`Reuniao_Semanal: semana ${r["id_semana"]} repetida — mantida a primeira linha.`); continue; }
    out.reunioes.push({ id_semana: r["id_semana"], resultado_geral: ["Melhor", "Igual", "Pior"].includes(t(r["Resultado geral (registrado)"])) ? t(r["Resultado geral (registrado)"]) : null,
      pontos_positivos: t(r["Pontos positivos"]), pontos_melhorar: t(r["Pontos a melhorar"]), pacientes_criticos: t(r["Pacientes críticos / risco de desistência"]), pontos_pertinentes: t(r["Pontos pertinentes"]),
      problemas_atendimento: t(r["Problemas no atendimento"]), prejudica_experiencia: pj == null ? null : /^s/i.test(pj), prejudica_descricao: t(r["Descrição do que prejudica"]),
      demandas_equipe: t(r["Demandas da recepção e equipe"]), pontos_proxima_semana: t(r["Pontos relevantes (próxima semana)"]), outros: t(r["Outros pontos"]), metas_semana: t(r["Metas da semana"]), solucoes: t(r["Soluções para os problemas identificados"]) });
  }
  for (const r of lerAba(wb, "Plano_Acao") || []) {
    if (!semanaOk(r["id_semana"]) || !t(r["O quê (What)"])) continue;
    out.acoes.push({ id_semana: r["id_semana"], ordem: nn(r["Ordem"]), problema: t(r["Problema / meta"]), o_que: t(r["O quê (What)"]), por_que: t(r["Por quê (Why)"]), onde: t(r["Onde (Where)"]),
      quando: data(r["Quando (When)"]), quem: t(r["Quem (Who)"]), como: t(r["Como (How)"]), quanto: nn(r["Quanto (How much)"]), status: ["A fazer", "Em andamento", "Concluída", "Cancelada"].includes(t(r["Status"])) ? t(r["Status"]) : "A fazer" });
  }
  out.semanas = [...new Set([...out.base.map(b => b.id_semana), ...out.leads.map(l => l.id_semana), ...out.reunioes.map(r => r.id_semana), ...out.acoes.map(a => a.id_semana)])].sort();
  return out;
}

function semanaDe(iso) { // mesma regra ISO do banco
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d)); const day = dt.getUTCDay() || 7; dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yy = dt.getUTCFullYear(); const w = Math.ceil(((dt - Date.UTC(yy, 0, 1)) / 864e5 + 1) / 7);
  return `${yy}-S${String(w).padStart(2, "0")}`;
}

/** Grava os dados analisados. onProgress(texto, fração). */
export async function gravar(dados, ctx, arquivo, onProgress = () => {}) {
  const cid = ctx.clinica_id, uid = ctx.unidade_id; const u = { clinica_id: cid, unidade_id: uid };
  const resumo = {};
  onProgress("Equipe e metas", 0.05);
  const porSlot = await Fisios.garantirSlots(u, dados.fisios);
  const existentes = await Fisios.listar(u);
  const porNome = Object.fromEntries(existentes.map(f => [f.nome.toLowerCase(), f.id]));
  if (dados.metas.length) await Metas.salvar(u, dados.metas.filter(m => METAS_PADRAO.some(p => p[0] === m.indicador)));

  onProgress("Base semanal", 0.2);
  if (dados.base.length) {
    unwrap(await sb.from("base_semanal").upsert(dados.base.map(b => ({ ...b, clinica_id: cid, unidade_id: uid, updated_at: new Date().toISOString() })), { onConflict: "clinica_id,unidade_id,id_semana" }));
    const rowsF = dados.fisioRows.filter(r => porSlot[r.slot]).map(({ slot, ...r }) => ({ ...r, clinica_id: cid, unidade_id: uid, fisioterapeuta_id: porSlot[slot].id }));
    if (rowsF.length) unwrap(await sb.from("base_semanal_fisio").upsert(rowsF, { onConflict: "clinica_id,unidade_id,id_semana,fisioterapeuta_id" }));
  }
  resumo.base_semanal = dados.base.length;

  onProgress("Contratos", 0.4);
  if (dados.contratos.length) {
    const sem = [...new Set(dados.contratos.map(c => semanaDe(c.data)))];
    unwrap(await sb.from("contratos").delete().eq("clinica_id", cid).eq("unidade_id", uid).in("id_semana", sem));
    unwrap(await sb.from("contratos").insert(dados.contratos.map(({ fisio_nome, ...c }) => ({ ...c, clinica_id: cid, unidade_id: uid, fisioterapeuta_id: fisio_nome ? porNome[fisio_nome.toLowerCase()] || null : null }))));
    const semNome = dados.contratos.filter(c => c.fisio_nome && !porNome[c.fisio_nome.toLowerCase()]).length;
    if (semNome) dados.avisos.push(`${semNome} contrato(s) com fisioterapeuta não cadastrado ficaram sem profissional.`);
  }
  resumo.contratos = dados.contratos.length;

  onProgress("Financeiro", 0.6);
  if (dados.lancamentos.length) {
    const sem = [...new Set(dados.lancamentos.map(l => semanaDe(l.data)))];
    unwrap(await sb.from("lancamentos").delete().eq("clinica_id", cid).eq("unidade_id", uid).in("id_semana", sem));
    unwrap(await sb.from("lancamentos").insert(dados.lancamentos.map(l => ({ ...l, clinica_id: cid, unidade_id: uid }))));
  }
  resumo.lancamentos = dados.lancamentos.length;

  onProgress("Leads por canal e reunião", 0.75);
  if (dados.leads.length) unwrap(await sb.from("leads_canal").upsert(dados.leads.map(l => ({ ...l, clinica_id: cid, unidade_id: uid })), { onConflict: "clinica_id,unidade_id,id_semana,canal" }));
  if (dados.reunioes.length) unwrap(await sb.from("reunioes").upsert(dados.reunioes.map(r => ({ ...r, clinica_id: cid, unidade_id: uid, updated_at: new Date().toISOString() })), { onConflict: "clinica_id,unidade_id,id_semana" }));
  resumo.leads_canal = dados.leads.length; resumo.reunioes = dados.reunioes.length;

  onProgress("Plano de ação", 0.9);
  if (dados.acoes.length) {
    const sem = [...new Set(dados.acoes.map(a => a.id_semana))];
    unwrap(await sb.from("acoes").delete().eq("clinica_id", cid).eq("unidade_id", uid).in("id_semana", sem));
    unwrap(await sb.from("acoes").insert(dados.acoes.map(a => ({ ...a, clinica_id: cid, unidade_id: uid }))));
  }
  resumo.acoes = dados.acoes.length;
  resumo.semanas = dados.semanas;
  await Importacoes.registrar({ clinica_id: cid, unidade_id: uid, user_id: ctx.session.user.id, arquivo, resumo });
  onProgress("Concluído", 1);
  return resumo;
}
