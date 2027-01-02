// Única porta do Financeiro para o banco: cada função aqui chama uma função fin_* no Supabase.
window.FinApi = (() => {
  'use strict';
  async function rpc(nome, args) {
    let r;
    try { r = await sb.rpc(nome, args); }
    catch { throw new Error('Sem conexão. Nada foi gravado; tente de novo.'); }
    if (r.error) throw new Error(/failed to fetch|network|load failed/i.test(r.error.message) ? 'Sem conexão. Confira em Movimentos se gravou antes de repetir.' : r.error.message);
    return r.data;
  }
  return {
    acesso: () => rpc('fin_meu_acesso'),
    painel: () => rpc('fin_painel'),
    lancar: j => rpc('fin_lancar', { j }),
    transferir: j => rpc('fin_transferir', { j }),
    editar: (p_id, p_descricao, p_motivo) => rpc('fin_editar', { p_id, p_descricao, p_motivo }),
    cancelar: (p_id, p_motivo) => rpc('fin_cancelar', { p_id, p_motivo }),
    reabrir: p_id => rpc('fin_reabrir', { p_id }),
    historica: j => rpc('fin_retirada_historica', { j }),
    abertura: j => rpc('fin_abertura', { j }),
    cotar: (p_data, p_moeda, p_fator) => rpc('fin_cotar', { p_data, p_moeda, p_fator }),
    criarCategoria: (p_nome, p_natureza) => rpc('fin_criar_categoria', { p_nome, p_natureza }),
    salvarConta: j => rpc('fin_salvar_conta', { j }),
    salvarRegra: (p_forma, p_moeda, p_conta, p_desde) => rpc('fin_salvar_regra', { p_forma, p_moeda, p_conta, p_desde }),
    inicioPdv: p_data => rpc('fin_salvar_inicio_pdv', { p_data }),
    conferir: (p_conta, p_data, p_contado, p_obs) => rpc('fin_conferir', { p_conta, p_data, p_contado, p_obs }),
    fechar: j => rpc('fin_fechar', { j }),
    desfazerFechamento: (p_id, p_motivo) => rpc('fin_desfazer_fechamento', { p_id, p_motivo }),
    vendas: () => rpc('fin_vendas'),
    aprovarDia: j => rpc('fin_aprovar_dia', { j }),
    caixa: () => rpc('fin_caixa'),
    informarCaixa: j => rpc('fin_informar_caixa', { j }),
    desfazerVendas: (p_id, p_motivo) => rpc('fin_desfazer_confirmacao', { p_id, p_motivo }),
    importar: j => rpc('fin_importar', { j }),
    validar: j => rpc('fin_validar', { j }),
    validarLote: (p_ids, p_acao, p_categoria) => rpc('fin_validar_lote', { p_ids, p_acao, p_categoria }),
    movimentos: (p_ini, p_fim) => rpc('fin_movimentos', { p_ini, p_fim }),
    extrato: (p_conta, p_ini, p_fim) => rpc('fin_extrato', { p_conta, p_ini, p_fim }),
    cancelados: (p_ini, p_fim) => rpc('fin_cancelados', { p_ini, p_fim }),
    detalhePdv: (p_dia, p_forma, p_moeda) => rpc('fin_pdv_detalhe', { p_dia, p_forma, p_moeda }),
    retiradas: () => rpc('fin_retiradas'),
    fechamentos: () => rpc('fin_fechamentos'),
    pendentes: () => rpc('fin_pendentes'),
    chaves: p_conta => rpc('fin_chaves_extrato', { p_conta }),
  };
})();
