// Aba Financeiro: telas e formulários. Regras de negócio ficam no banco (supabase/migrations).
window.Financeiro = (() => {
  'use strict';
  const A = window.FinApi, X = window.FinExtrato;
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SIMB = { BRL: 'R$', PYG: '₲', USD: 'US$' }, NOME_MOEDA = { BRL: 'Real', PYG: 'Guarani', USD: 'Dólar' };
  const casas = m => m === 'PYG' ? 0 : 2;
  const din = (v, m = 'BRL') => `${+v < 0 ? '−' : ''}${SIMB[m]} ${Math.abs(+v || 0).toLocaleString('pt-BR', { minimumFractionDigits: casas(m), maximumFractionDigits: casas(m) })}`;
  const dt = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
  const dtCurta = d => dt(d).slice(0, 5);
  const TIPO = { ENTRADA: 'Entrada', SAIDA: 'Saída', RETIRADA: 'Retirada', TRANSF_SAIDA: 'Transferência', TRANSF_ENTRADA: 'Transferência', AJUSTE: 'Ajuste de contagem', FECHAMENTO: 'Fechamento' };

  let P = null, tela = 'resumo', leitura = null, pend = null, carregando = 0;
  const filtro = { ini: '', fim: '', conta: '', tipo: '', texto: '', cancelados: false };

  // ───────── apoio
  function lerValor(txt, moeda) {
    let s = String(txt ?? '').replace(/[^\d.,-]/g, '');
    const neg = s.startsWith('-'); s = s.replace(/-/g, '');
    if (!/\d/.test(s)) return null;
    if (moeda === 'PYG') s = s.replace(/[.,]/g, '');
    else { const m = /^(.*)[.,](\d{1,2})$/.exec(s); s = m ? m[1].replace(/[.,]/g, '') + '.' + m[2] : s.replace(/[.,]/g, ''); }
    const v = Number(s);
    return Number.isFinite(v) ? (neg ? -v : v) : null;
  }
  const escreverValor = (v, m) => v === null || v === undefined ? '' : (+v).toLocaleString('pt-BR', { minimumFractionDigits: casas(m), maximumFractionDigits: casas(m) });
  const conta = id => P.contas.find(c => c.id === +id);
  const ICONE = { BANCO: '🏦', COFRE: '🔒', CAIXA: '🧾' }, ehCaixa = c => c.tipo === 'CAIXA';
  const ativas = f => P.contas.filter(c => c.ativa && (!f || f(c)));
  const cot = m => P.cotacoes.find(c => c.moeda === m)?.fator;
  const emReal = (v, m) => m === 'BRL' ? v : !cot(m) ? null : m === 'PYG' ? v / cot(m) : v * cot(m);
  const deReal = (v, m) => m === 'BRL' ? v : !cot(m) ? null : m === 'PYG' ? v * cot(m) : v / cot(m);
  const edita = () => P.pode_editar;
  const opcoes = (l, sel, vazio) => (vazio ? `<option value="">${esc(vazio)}</option>` : '') + l.map(o => `<option value="${esc(o.id)}"${String(o.id) === String(sel ?? '') ? ' selected' : ''}>${esc(o.nome)}</option>`).join('');
  const optContas = (sel, vazio, f) => opcoes(ativas(f).map(c => ({ id: c.id, nome: `${c.nome} (${SIMB[c.moeda]})` })), sel, vazio);
  const optCat = (nat, sel) => opcoes(P.categorias.filter(c => c.natureza === nat), sel, 'Escolha a categoria');
  const campo = (rot, html, dica = '') => `<label class="fin-campo"><span>${rot}</span>${html}${dica ? `<small>${dica}</small>` : ''}</label>`;
  const campoValor = (nome, moeda, v, extra = '') => `<input name="${nome}" class="fin-valor" inputmode="${moeda === 'PYG' ? 'numeric' : 'decimal'}" autocomplete="off" data-moeda="${moeda}" placeholder="${moeda === 'PYG' ? '0' : '0,00'}" value="${esc(v === undefined ? '' : escreverValor(v, moeda))}" ${extra}>`;
  const vazio = t => `<div class="fin-vazio">${t}</div>`;
  const botao = (acao, txt, cls = 'btn-secondary', dados = '') => `<button type="button" class="btn ${cls}" data-fin="${acao}" ${dados}>${txt}</button>`;

  // ───────── folha (sobe de baixo no celular, janela no computador)
  function folha(titulo, corpo, { salvar, texto = 'Salvar', perigo = false } = {}) {
    const d = $('#finFolha');
    d.innerHTML = `<form method="dialog" novalidate><div class="fin-folha-topo"><h3>${titulo}</h3><button type="button" class="fin-x" data-fin="fechar" aria-label="Fechar">✕</button></div>
      <div class="fin-folha-corpo">${corpo}</div><div class="fin-erro" role="alert"></div>
      ${salvar ? `<div class="fin-folha-pe"><button type="submit" class="btn ${perigo ? 'fin-perigo' : 'btn-primary'}">${texto}</button></div>` : ''}</form>`;
    const f = $('form', d);
    f.onsubmit = async ev => {
      ev.preventDefault();
      const b = $('.fin-folha-pe button', d), er = $('.fin-erro', d);
      if (!salvar || b.disabled) return;
      b.disabled = true; b.textContent = 'Salvando…'; er.textContent = '';
      try { const msg = await salvar(Object.fromEntries(new FormData(f)), f); if (msg !== false) { d.close(); if (msg) toast(msg); await atualizar(); } }
      catch (e) { er.textContent = e.message; er.scrollIntoView({ block: 'nearest' }); }
      finally { b.disabled = false; b.textContent = texto; }
    };
    if (!d.open) d.showModal();
    return f;
  }

  // ───────── lançar
  const exigirAbertura = () => { if (P.config.abertura_em) return true; toast('Primeiro confirme o saldo de abertura.', true); abrirAbertura(); return false; };
  function escolherLancamento() {
    if (!exigirAbertura()) return;
    folha('O que aconteceu?', `<div class="fin-escolha">
      <button type="button" data-fin="novo" data-tipo="ENTRADA"><b class="ent">＋ Entrou dinheiro</b><span>Fora das vendas do PDV, que entram em Vendas PDV</span></button>
      <button type="button" data-fin="novo" data-tipo="SAIDA"><b class="sai">− Paguei algo</b><span>Fornecedor, aluguel, salário, conta de luz</span></button>
      <button type="button" data-fin="transferir"><b class="tra">⇄ Mudei de lugar</b><span>Entre contas e cofres, com ou sem câmbio</span></button>
      <button type="button" data-fin="novo" data-tipo="RETIRADA"><b class="ret">↗ Sócio retirou</b><span>Lucro ou gasto pessoal</span></button></div>`);
  }
  function formLancar(tipo, pre = {}) {
    if (!exigirAbertura()) return;
    const ult = pre.conta_id || localStorage.getItem('fin.conta.' + tipo) || ativas()[0].id, c0 = conta(ult) || ativas()[0], ret = tipo === 'RETIRADA';
    const f = folha({ ENTRADA: 'Entrou dinheiro', SAIDA: 'Paguei algo', RETIRADA: 'Sócio retirou' }[tipo], `
      ${campo('Valor', `<div class="fin-valorzao"><em>${SIMB[c0.moeda]}</em>${campoValor('valor', c0.moeda, pre.valor, 'autofocus')}</div>`, '<i data-equiv></i>')}
      ${campo(tipo === 'ENTRADA' ? 'Entrou em' : 'Saiu de', `<select name="conta_id">${optContas(c0.id)}</select>`, '<i data-saldo></i>')}
      ${ret ? `<fieldset class="fin-campo"><span>Quem retirou</span><div class="fin-opcoes">${P.socios.map(s => `<label><input type="radio" name="socio_id" value="${s.id}"><b>${esc(s.nome)}</b></label>`).join('')}</div></fieldset>`
        : campo('Categoria', `<select name="categoria_id">${optCat(tipo)}</select>`)}
      ${campo('Data', `<input type="date" name="data" value="${pre.data || P.hoje}" min="${c0.data_saldo_inicial}" max="${P.hoje}">`)}
      ${campo('Descrição', `<input name="descricao" maxlength="300" value="${esc(pre.descricao || '')}" placeholder="Opcional">`)}
      <details class="fin-mais"><summary>Documento e observação</summary>${campo('Documento', `<input name="documento" maxlength="60" value="${esc(pre.documento || '')}" ${pre.documento ? 'readonly' : ''}>`)}${campo('Observação', '<textarea name="motivo" rows="2" maxlength="500"></textarea>')}</details>`,
      { salvar: async v => {
        const c = conta(v.conta_id), valor = lerValor(v.valor, c.moeda);
        if (!(valor > 0)) throw new Error('Informe o valor.');
        if (ret && !v.socio_id) throw new Error('Escolha quem retirou.');
        if (!ret && !v.categoria_id) throw new Error('Escolha a categoria.');
        await A.lancar({ ...v, tipo, valor }); localStorage.setItem('fin.conta.' + tipo, c.id);
        return `✓ ${TIPO[tipo]} de ${din(valor, c.moeda)} lançada.`;
      } });
    const ajustar = () => {
      const c = conta(f.conta_id.value), i = f.valor;
      if (i.dataset.moeda !== c.moeda) { i.dataset.moeda = c.moeda; i.inputMode = c.moeda === 'PYG' ? 'numeric' : 'decimal'; }
      $('.fin-valorzao em', f).textContent = SIMB[c.moeda];
      const v = lerValor(i.value, c.moeda), eq = v && c.moeda !== 'BRL' ? emReal(v, c.moeda) : null;
      $('[data-equiv]', f).textContent = eq ? `≈ ${din(eq)}` : '';
      $('[data-saldo]', f).textContent = `Saldo: ${din(c.saldo, c.moeda)}` + (v ? ` → ${din(+c.saldo + (tipo === 'ENTRADA' ? v : -v), c.moeda)}` : '');
    };
    f.addEventListener('input', ajustar); ajustar(); f.valor.focus();
  }
  function formTransferir() {
    if (!exigirAbertura()) return;
    const f = folha('Mudei de lugar', `
      ${campo('Saiu de', `<select name="origem_id">${optContas(localStorage.getItem('fin.tr.o') || ativas()[0].id)}</select>`, '<i data-so></i>')}
      ${campo('Foi para', `<select name="destino_id">${optContas(localStorage.getItem('fin.tr.d') || '', 'Escolha')}</select>`)}
      ${campo('Quanto saiu', `<div class="fin-valorzao"><em data-mo></em>${campoValor('valor_origem', 'BRL')}</div>`)}
      <div data-cambio hidden>${campo('Quanto entrou', `<div class="fin-valorzao"><em data-md></em>${campoValor('valor_destino', 'BRL')}</div>`, '<i data-taxa></i>')}${botao('sugerir', 'Calcular pela cotação')}</div>
      ${campo('Data', `<input type="date" name="data" value="${P.hoje}" min="${P.config.data_abertura}" max="${P.hoje}">`)}
      ${campo('Descrição', '<input name="descricao" maxlength="200" placeholder="Opcional">')}`,
      { texto: 'Transferir', salvar: async v => {
        const o = conta(v.origem_id), d = conta(v.destino_id);
        if (!d) throw new Error('Escolha para onde foi.');
        if (o.id === d.id) throw new Error('Origem e destino são a mesma conta.');
        const vo = lerValor(v.valor_origem, o.moeda), vd = o.moeda === d.moeda ? vo : lerValor(v.valor_destino, d.moeda);
        if (!(vo > 0)) throw new Error('Informe quanto saiu.');
        if (!(vd > 0)) throw new Error('Informe quanto entrou no destino.');
        await A.transferir({ data: v.data, origem_id: o.id, destino_id: d.id, valor_origem: vo, valor_destino: vd, descricao: v.descricao });
        localStorage.setItem('fin.tr.o', o.id); localStorage.setItem('fin.tr.d', d.id);
        return `✓ ${din(vo, o.moeda)} de ${o.nome} para ${d.nome}.`;
      } });
    const aj = () => {
      const o = conta(f.origem_id.value), d = conta(f.destino_id.value), camb = !!d && d.moeda !== o.moeda;
      f.valor_origem.dataset.moeda = o.moeda; $('[data-mo]', f).textContent = SIMB[o.moeda]; $('[data-so]', f).textContent = `Saldo: ${din(o.saldo, o.moeda)}`;
      $('[data-cambio]', f).hidden = !camb;
      if (!camb) return;
      f.valor_destino.dataset.moeda = d.moeda; $('[data-md]', f).textContent = SIMB[d.moeda];
      const a = lerValor(f.valor_origem.value, o.moeda), b = lerValor(f.valor_destino.value, d.moeda);
      $('[data-taxa]', f).textContent = a && b ? (b >= a ? `1 ${SIMB[o.moeda]} = ${(b / a).toLocaleString('pt-BR', { maximumFractionDigits: 4 })} ${SIMB[d.moeda]}` : `1 ${SIMB[d.moeda]} = ${(a / b).toLocaleString('pt-BR', { maximumFractionDigits: 4 })} ${SIMB[o.moeda]}`) : '';
    };
    f.addEventListener('input', aj); aj();
    $('[data-fin=sugerir]', f).onclick = ev => {
      ev.stopPropagation();
      const o = conta(f.origem_id.value), d = conta(f.destino_id.value), v = lerValor(f.valor_origem.value, o.moeda), r = v && emReal(v, o.moeda), s = r && deReal(r, d.moeda);
      if (s) { f.valor_destino.value = escreverValor(s, d.moeda); aj(); } else $('.fin-erro', f).textContent = v ? 'Cadastre a cotação em Ajustes.' : 'Informe primeiro quanto saiu.';
    };
  }

  // ───────── abertura (lançamento legado)
  async function abrirAbertura() {
    const r = P.config.abertura_em ? null : P.config.rascunho, leg = P.config.abertura_em ? (await A.retiradas()).filter(x => x.origem === 'LEGADO').reverse() : [];
    const saldoDe = c => r ? (r.saldos || []).find(s => s.conta_id === c.id)?.valor ?? 0 : +c.saldo_inicial;
    const rets = r ? r.retiradas || [] : leg.map(l => ({ data: l.data, valor_brl: +l.valor_brl, socio_id: l.socio_id, conta_id: l.conta_id, descricao: l.descricao }));
    const data = r?.data || P.config.data_abertura, pyg = r?.pyg ?? cot('PYG'), usd = r?.usd ?? cot('USD');
    const linha = x => `<div class="fin-ret"><input type="date" data-r="data" value="${x.data || ''}" aria-label="Data"><input data-r="valor" inputmode="decimal" value="${x.valor_brl === undefined ? '' : escreverValor(x.valor_brl, 'BRL')}" placeholder="R$" aria-label="Valor em reais">
      <select data-r="socio" aria-label="Sócio">${opcoes(P.socios, x.socio_id)}</select><select data-r="conta" aria-label="Efeito no saldo">${opcoes(ativas(c => c.moeda === 'BRL').map(c => ({ id: c.id, nome: 'Desconta de ' + c.nome })), x.conta_id, 'Só histórico (já saiu antes)')}</select>
      <input data-r="descricao" value="${esc(x.descricao || '')}" placeholder="Descrição" maxlength="300" aria-label="Descrição"><button type="button" class="fin-x" data-fin="tirar-linha" aria-label="Remover">✕</button></div>`;
    const f = folha('Saldo de abertura', `<p class="fin-nota">${r ? 'Já preenchi com os números da sua imagem. Confira e confirme.' : 'Confirmar de novo substitui a abertura anterior. Seus outros lançamentos ficam.'} Altere qualquer valor antes de confirmar. Os saldos são os de <b>antes</b> das retiradas marcadas para descontar.</p>
      <div class="fin-dupla">${campo('Data da abertura', `<input type="date" name="data" value="${data}" max="${P.hoje}">`)}${campo('Controlar vendas do PDV desde', `<input type="date" name="pdv_desde" value="${r?.pdv_desde || P.config.pdv_desde}" max="${P.hoje}">`)}</div>
      <div class="fin-dupla">${campo('₲ por R$ 1', `<input name="pyg" inputmode="decimal" value="${pyg ? (+pyg).toLocaleString('pt-BR') : ''}">`)}${campo('R$ por US$ 1', `<input name="usd" inputmode="decimal" value="${usd ? escreverValor(usd, 'USD') : ''}">`)}</div>
      <h4>Saldos</h4><div class="fin-saldos">${ativas(c => !ehCaixa(c)).map(c => campo(esc(c.nome), `<div class="fin-pre"><em>${SIMB[c.moeda]}</em>${campoValor('s' + c.id, c.moeda, saldoDe(c))}</div>`)).join('')}</div>
      <div class="fin-total"><span>Total antes</span><b data-ta></b><span>Total depois das retiradas</span><b data-td></b></div>
      <details class="fin-mais"><summary>Retiradas de sócios até a abertura (${rets.length})</summary><div data-rets>${rets.map(linha).join('')}</div>${botao('mais-linha', '+ Retirada')}</details>`,
      { texto: 'Confirmar abertura', salvar: async v => {
        const pygN = numeroCotacao(v.pyg, 'PYG'), usdN = numeroCotacao(v.usd, 'USD');
        const saldos = ativas(c => !ehCaixa(c)).map(c => { const valor = lerValor(v['s' + c.id], c.moeda); if (valor === null) throw new Error(`Informe o saldo de ${c.nome} (pode ser zero).`); return { conta_id: c.id, valor }; });
        const retiradas = lerRets(f).map((x, i) => { if (!x.data || !x.valor_brl || x.descricao.length < 3) throw new Error(`Retirada ${i + 1}: preencha data, valor e descrição.`); if (x.data > v.data) throw new Error(`Retirada ${i + 1}: data posterior à abertura.`); return x; });
        await A.abertura({ data: v.data, pdv_desde: v.pdv_desde || v.data, pyg: pygN, usd: usdN, saldos, retiradas });
        return '✓ Abertura registrada.';
      } });
    const lerRets = fm => $$('.fin-ret', fm).map(l => { const g = k => $(`[data-r=${k}]`, l).value.trim(); return { data: g('data'), valor_brl: lerValor(g('valor'), 'BRL'), socio_id: +g('socio'), conta_id: +g('conta') || null, descricao: g('descricao') }; });
    const soma = () => {
      const p = lerValor(f.pyg.value, 'BRL') || 0, u = lerValor(f.usd.value, 'USD') || 0;
      const t = ativas(c => !ehCaixa(c)).reduce((s, c) => { const v = lerValor(f['s' + c.id].value, c.moeda) || 0; return s + (c.moeda === 'BRL' ? v : c.moeda === 'PYG' ? (p ? v / p : 0) : v * u); }, 0);
      $('[data-ta]', f).textContent = din(t); $('[data-td]', f).textContent = din(t - lerRets(f).filter(x => x.conta_id).reduce((s, x) => s + (x.valor_brl || 0), 0));
    };
    f.addEventListener('input', soma); soma();
    f.addEventListener('click', ev => {
      const a = ev.target.closest('[data-fin]')?.dataset.fin;
      if (a === 'tirar-linha') ev.target.closest('.fin-ret').remove();
      if (a === 'mais-linha') $('[data-rets]', f).insertAdjacentHTML('beforeend', linha({ data }));
      if (/-linha$/.test(a || '')) soma();
    });
  }
  function numeroCotacao(t, m) {
    const v = lerValor(t, 'BRL'), [a, b] = m === 'PYG' ? [100, 10000] : [1, 20];
    if (!(v >= a && v <= b)) throw new Error(m === 'PYG' ? 'Cotação do guarani: quantos ₲ valem R$ 1 (ex.: 1.200).' : 'Cotação do dólar: quantos R$ vale US$ 1 (ex.: 5,60).');
    return v;
  }

  // ───────── resumo
  function avisos() {
    const o = [], soltas = P.pdv_formas.filter(f => !f.conta_id && !f.nao_dinheiro && !f.regra_propria), nPend = P.contas.reduce((s, c) => s + c.pendentes, 0);
    if (!P.config.abertura_em) o.push(['alerta', 'Falta confirmar o saldo de abertura', 'Até lá, as contas ficam zeradas.', botao('abertura', 'Revisar e confirmar', 'btn-primary')]);
    const min = P.sync ? (Date.now() - new Date(P.sync.em)) / 6e4 : Infinity;
    if (min > 720) o.push(['alerta', 'O caixa do PDV parou de enviar', P.sync ? `Último envio: ${new Date(P.sync.em).toLocaleString('pt-BR')}. Confira se o PC da loja está ligado.` : 'Nenhum envio recebido.', '']);
    soltas.forEach(f => o.push(['alerta', `${esc(f.forma)} em ${NOME_MOEDA[f.moeda] || '?'}: ${din(f.valor, f.moeda)} sem conta`, `${f.vendas} venda(s) sem destino definido. Este valor não aparece no controle de nenhuma conta.`, edita() ? botao('regra', 'Escolher conta', 'btn-secondary', `data-forma="${f.id_forma}" data-moeda="${f.moeda}" data-desde="${f.de}"`) : '']));
    const atras = diasAbertos().filter(d => d < P.hoje);
    if (atras.length && P.config.abertura_em) o.push(['alerta', `${atras.length} dia(s) de vendas para aprovar`, `Desde ${dt(atras[atras.length - 1])}. Confira quanto foi para cada conta.`, botao('ir', 'Aprovar', 'btn-primary', 'data-tela="vendas"')]);
    if (P.pdv_retiradas.length) o.push(['info', `${P.pdv_retiradas.length} retirada(s) do caixa da loja para lançar`, 'O dinheiro saiu da gaveta. Diga se foi despesa ou retirada de sócio.', botao('ver-ret-caixa', 'Lançar')]);
    if (nPend) o.push(['info', `${nPend} linha(s) de extrato para validar`, 'Já contam no saldo, mas ainda sem classificação.', botao('ir', 'Validar', 'btn-secondary', 'data-tela="extrato"')]);
    return o.map(([c, t, s, b]) => `<div class="fin-aviso ${c}"><div><b>${t}</b><span>${s}</span></div>${b}</div>`).join('');
  }
  function telaResumo() {
    const total = P.contas.reduce((s, c) => s + +(c.saldo_brl || 0), 0), semCot = P.contas.some(c => +c.saldo && c.saldo_brl === null);
    const soma = f => P.mes.filter(f).reduce((s, x) => s + +(x.brl || 0), 0), pdv = soma(x => x.pdv), ent = soma(x => x.tipo === 'ENTRADA' && !x.pdv), sai = -soma(x => x.tipo === 'SAIDA' && !x.pdv), ret = -soma(x => x.tipo === 'RETIRADA'), aj = soma(x => x.tipo === 'AJUSTE');
    const mes = new Date(P.ref + 'T12:00').toLocaleDateString('pt-BR', { month: 'long' }), kpi = (r, v, s = '', cls = '') => `<div class="kpi"><div class="label">${r}</div><div class="value ${cls}">${v}</div><div class="sub-value">${s}</div></div>`;
    const aConf = P.contas.reduce((t, c) => t + +(c.a_confirmar_brl || 0), 0);
    const fluxo = P.fluxo.filter(m => m.mes >= P.config.data_abertura.slice(0, 8) + '01'), maxF = Math.max(1, ...fluxo.flatMap(m => [+m.entradas, +m.saidas + +m.retiradas]));
    const barra = (l, f) => { const mx = Math.max(1, ...l.map(x => +x.brl || 0)); return l.map(x => `<div class="fin-barra"><span>${f(x)}</span><b>${din(x.brl)}</b><i style="width:${Math.max(1, x.brl / mx * 100)}%"></i></div>`).join(''); };
    return `${avisos()}
      <div class="fin-topo"><div><span>Total em caixa e bancos</span><strong>${din(total)}</strong><small>${semCot ? 'Falta cotação para alguma moeda. ' : ''}${cot('PYG') ? `₲ ${(+cot('PYG')).toLocaleString('pt-BR')} por R$ 1` : ''}${cot('USD') ? ` · R$ ${escreverValor(cot('USD'), 'USD')} por US$ 1` : ''}</small>${aConf ? `<small class="fin-aconf">+ ${din(aConf)} em vendas do PDV a aprovar</small>` : ''}</div>${botao('ir', 'Cotações', 'btn-secondary', 'data-tela="ajustes"')}</div>
      <div class="fin-contas">${ativas().map(c => `<button type="button" class="fin-conta" data-fin="${ehCaixa(c) ? 'ir' : 'conta'}" data-tela="caixa" data-id="${c.id}"><span>${ICONE[c.tipo]} ${esc(c.nome)}</span><strong class="${c.saldo < 0 ? 'sai' : ''}">${din(c.saldo, c.moeda)}</strong>
        <small>${c.moeda !== 'BRL' && c.saldo_brl !== null ? `≈ ${din(c.saldo_brl)} · ` : ''}${ehCaixa(c) ? 'troco e diferença das vendas' : c.recebe_pdv ? '' : 'só lançamento e transferência'}</small>${+c.a_confirmar ? `<small class="fin-aconf">+ ${din(c.a_confirmar, c.moeda)} a aprovar</small>` : ''}</button>`).join('')}</div>
      <h3 class="fin-h">Neste mês (${mes})</h3><div class="kpis fin-kpis">${kpi('Vendas aprovadas', din(pdv), 'do PDV, já no saldo')}${kpi('Outras entradas', din(ent), '', 'ent')}${kpi('Saídas', din(sai), 'despesas', 'sai')}${kpi('Retiradas', din(ret), 'dos sócios')}${kpi('Sobrou', din(pdv + ent - sai - ret), aj ? `ajustes de contagem: ${din(aj)}` : 'sem ajustes')}</div>
      <div class="grid-equal"><div class="card"><h3>Vendas do PDV em ${mes} <small>controle à parte</small></h3>${P.vendas.linhas.filter(f => f.mes === P.ref.slice(0, 8) + '01').map(f => `<div class="fin-lin"><div><b>${esc(f.forma)} · ${NOME_MOEDA[f.moeda] || '?'}</b><small>${f.nao_dinheiro ? 'não é dinheiro, não vai para conta' : f.conta_id ? '→ ' + esc(conta(f.conta_id)?.nome) : '⚠ sem conta'}</small></div><span>${din(f.valor, f.moeda)}</span></div>`).join('') || vazio('Nenhuma venda recebida ainda.')}${botao('ir', 'Conferir vendas', 'btn-secondary', 'data-tela="vendas"')}</div>
      <div class="card"><h3>Despesas do mês</h3>${barra(P.despesas, x => esc(x.nome)) || vazio('Nenhuma despesa lançada.')}</div></div>
      <div class="grid-equal"><div class="card"><h3>Mês a mês <small>em R$</small></h3><div class="fin-legenda"><i class="e"></i> entrou <i class="s"></i> saiu</div>${fluxo.map(m => { const s = +m.saidas + +m.retiradas; return `<div class="fin-mes"><span>${new Date(m.mes + 'T12:00').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</span><div><i class="e" style="width:${m.entradas / maxF * 100}%"></i><i class="s" style="width:${s / maxF * 100}%"></i></div><small>${din(m.entradas)}<br>${din(s)}</small></div>`; }).join('')}</div>
      <div class="card"><h3>Retiradas em ${P.ref.slice(0, 4)}</h3>${P.retiradas_ano.map(s => `<div class="fin-lin"><div><b>${esc(s.nome)}</b><small>${s.n} retirada(s)</small></div><span>${din(s.brl)}</span></div>`).join('')}${botao('ir', 'Ver todas', 'btn-secondary', 'data-tela="retiradas"')}</div></div>`;
  }

  // ───────── movimentos
  async function telaMovimentos() {
    const c = filtro.conta && conta(filtro.conta);
    let linhas, topo = '';
    if (filtro.cancelados) linhas = await A.cancelados(filtro.ini, filtro.fim);
    else if (c) {
      const e = await A.extrato(c.id, filtro.ini, filtro.fim); linhas = e.linhas.reverse();
      topo = `<div class="kpis fin-kpis"><div class="kpi"><div class="label">Saldo anterior</div><div class="value">${din(e.anterior, c.moeda)}</div></div><div class="kpi"><div class="label">Entrou</div><div class="value ent">${din(e.creditos, c.moeda)}</div></div><div class="kpi"><div class="label">Saiu</div><div class="value sai">${din(e.debitos, c.moeda)}</div></div><div class="kpi"><div class="label">Saldo final</div><div class="value">${din(e.final, c.moeda)}</div></div></div>
        ${edita() && !ehCaixa(c) ? `<p>${botao('contar', 'Conferir contagem desta conta', 'btn-secondary', `data-id="${c.id}"`)}</p>` : ''}`;
    } else linhas = await A.movimentos(filtro.ini, filtro.fim);
    const t = X.assunto(filtro.texto) || filtro.texto.trim().toLowerCase(), grupos = { ENTRADA: ['ENTRADA'], SAIDA: ['SAIDA'], RETIRADA: ['RETIRADA'], TRANSF: ['TRANSF_SAIDA', 'TRANSF_ENTRADA'], AJUSTE: ['AJUSTE', 'FECHAMENTO'] };
    linhas = linhas.filter(l => (!filtro.tipo || (filtro.tipo === 'PDV' ? l.origem === 'VENDAS' : grupos[filtro.tipo].includes(l.tipo) && l.origem !== 'VENDAS')) && (!t || X.assunto([l.descricao, l.motivo, l.categoria, l.socio, l.conta, l.documento].join(' ')).includes(t)));
    api.linhas = linhas;
    let dia = '';
    return `<div class="card fin-filtros"><div class="fin-chips">${[['mes', 'Este mês'], ['passado', 'Mês passado'], ['tudo', 'Desde o início']].map(([k, n]) => botao('periodo', n, 'btn-secondary', `data-p="${k}"`)).join('')}</div>
      <div class="fin-grade">${campo('De', `<input type="date" data-f="ini" value="${filtro.ini}">`)}${campo('Até', `<input type="date" data-f="fim" value="${filtro.fim}">`)}
      ${campo('Conta', `<select data-f="conta">${opcoes(P.contas, filtro.conta, 'Todas')}</select>`)}${campo('Tipo', `<select data-f="tipo">${opcoes([['PDV', 'Vendas aprovadas'], ['ENTRADA', 'Entradas'], ['SAIDA', 'Saídas'], ['RETIRADA', 'Retiradas'], ['TRANSF', 'Transferências'], ['AJUSTE', 'Ajustes']].map(([id, nome]) => ({ id, nome })), filtro.tipo, 'Todos')}</select>`)}
      ${campo('Buscar', `<input type="search" data-f="texto" value="${esc(filtro.texto)}" placeholder="Descrição, categoria…">`)}</div>
      <div class="fin-chips"><label class="fin-check"><input type="checkbox" data-f="cancelados" ${filtro.cancelados ? 'checked' : ''}> Ver cancelados</label>${botao('csv', 'Baixar CSV')}</div></div>${filtro.cancelados ? '' : topo}
      <div class="card fin-lista">${linhas.map((l, i) => { const h = l.data !== dia ? `<div class="fin-dia">${dt(dia = l.data)}</div>` : ''; return h + linhaMov(l, i, !!c); }).join('') || vazio('Nenhum movimento neste período.')}</div>`;
  }
  const linhaMov = (l, i, comSaldo) => `<button type="button" class="fin-mov ${l.cancelado ? 'canc' : ''}" data-fin="mov" data-i="${i}"><div><b>${esc(l.descricao)}</b><small>${[l.origem === 'VENDAS' ? 'Vendas do PDV' : TIPO[l.tipo], comSaldo ? '' : l.conta, l.categoria, l.socio, l.status === 'PENDENTE' ? '⏳ a validar' : '', l.cancelado ? 'cancelado: ' + l.motivo_cancelamento : ''].filter(Boolean).map(esc).join(' · ')}</small></div>
    <span class="${l.valor >= 0 ? 'ent' : 'sai'}">${l.valor > 0 ? '+' : ''}${din(l.valor, l.moeda)}${comSaldo && l.saldo !== undefined ? `<small>${din(l.saldo, l.moeda)}</small>` : ''}</span></button>`;
  async function abrirMov(l) {
    if (l.tipo === 'FECHAMENTO') return;
    const pode = edita() && !l.cancelado, info = [['Valor', din(l.valor, l.moeda)], ['Data', dt(l.data)], ['Conta', l.conta], ['Tipo', TIPO[l.tipo]], ['Categoria', l.categoria], ['Sócio', l.socio], ['Em R$', l.valor_brl && l.moeda !== 'BRL' ? din(l.valor_brl) : ''], ['Documento', l.documento], ['Texto do banco', l.descricao_banco], ['Cancelado', l.motivo_cancelamento]].filter(x => x[1]);
    folha('Lançamento', `${info.map(([a, b]) => `<div class="fin-lin"><small>${a}</small><span>${esc(b)}</span></div>`).join('')}
      ${pode ? `${campo('Descrição', `<input name="descricao" maxlength="300" value="${esc(l.descricao)}">`)}${campo('Observação', `<textarea name="motivo" rows="2" maxlength="500">${esc(l.motivo || '')}</textarea>`)}
      <p class="fin-nota">Valor, data e conta não se editam: cancele e lance de novo, para o histórico ficar íntegro.</p>${l.origem === 'EXTRATO' && l.status === 'CONFIRMADO' ? botao('reabrir', 'Reabrir validação', 'btn-secondary', `data-id="${l.id}"`) : l.origem === 'LEGADO' ? '' : l.origem === 'VENDAS' ? botao('ir', 'Ver em Vendas PDV', 'btn-secondary', 'data-tela="vendas"') : botao('cancelar', 'Cancelar lançamento', 'fin-perigo', `data-id="${l.id}"`)}` : ''}`,
      pode ? { salvar: async v => { await A.editar(+l.id, v.descricao, v.motivo); return '✓ Texto atualizado.'; } } : {});
  }
  const formMotivo = (titulo, nota, texto, fn) => folha(titulo, `<p class="fin-nota">${nota}</p>${campo('Motivo', '<input name="motivo" maxlength="200" autofocus>')}`, { texto, perigo: true, salvar: async v => { if (v.motivo.trim().length < 3) throw new Error('Escreva o motivo.'); return fn(v.motivo); } });
  function baixarCSV() {
    const cel = v => { let s = String(v ?? ''); if (/^[=+\-@\t]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const t = [['Data', 'Tipo', 'Conta', 'Moeda', 'Valor', 'Categoria', 'Sócio', 'Descrição', 'Observação'], ...api.linhas.map(l => [dt(l.data), l.origem === 'VENDAS' ? 'Vendas do PDV' : TIPO[l.tipo], l.conta, l.moeda, escreverValor(l.valor, l.moeda).replace(/\./g, ''), l.categoria, l.socio, l.descricao, l.motivo])].map(r => r.map(cel).join(';')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + t], { type: 'text/csv' })); a.download = `financeiro-${filtro.ini}-a-${filtro.fim}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ───────── vendas do PDV: controle à parte, aprovado por dia. Vendido − lançado vai para o Caixa.
  const cent = v => Math.round(v * 100) / 100;
  const diasAbertos = () => [...new Set(P.vendas.dias.filter(l => l.aberto).map(l => l.dia))];
  const semana = d => new Date(d + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'long' });
  const vendasDe = (dia, id) => P.vendas.dias.filter(l => l.dia === dia && l.conta_id === id);
  const aprovacao = (dia, id) => P.vendas.confirmacoes.find(k => k.conta_id === id && k.de <= dia && k.ate >= dia);
  function telaVendas() {
    const V = P.vendas, dias = [...new Set(V.dias.map(l => l.dia))];
    return `<p class="fin-nota">Aprove cada dia informando quanto foi para cada conta. No dinheiro, o que você lançar a menos fica no Caixa; o que lançar a mais sai do Caixa. Pix e cartão não mexem no Caixa.</p>${dias.map(d => {
      const ls = V.dias.filter(l => l.dia === d), ids = [...new Set(ls.filter(l => l.conta_id).map(l => l.conta_id))], fora = ls.filter(l => !l.conta_id), aberto = ls.some(l => l.aberto);
      return `<div class="card"><h3><span>${dt(d)} <small>${semana(d)}${d === P.hoje ? ' · ainda em andamento' : ''}</small></span>${!aberto ? (ids.length ? '<small class="ent">aprovado ✓</small>' : '') : edita() ? botao('aprovar-dia', 'Aprovar dia', 'btn-primary', `data-dia="${d}"`) : ''}</h3>${ids.map(id => {
        const c = conta(id), l = ls.filter(x => x.conta_id === id), tot = l.reduce((s, x) => s + +x.valor, 0), k = aprovacao(d, id);
        return `<div class="fin-lin"><div><b>${esc(c.nome)}</b>${l.map(x => `<button type="button" class="fin-forma" data-fin="vendas-dia" data-dia="${d}" data-forma="${x.id_forma}" data-moeda="${x.moeda}" data-nome="${esc(x.forma)}">${esc(x.forma)} ${din(x.valor, x.moeda)} · ${x.vendas} venda(s) ›</button>`).join('')}</div><span>${din(tot, c.moeda)}${k ? '' : '<small class="fin-aconf">a aprovar</small>'}</span></div>${k ? linhaAprovada(k, c, d) : ''}`;
      }).join('')}${fora.map(f => `<div class="fin-lin"><div><b>${esc(f.forma)} · ${NOME_MOEDA[f.moeda] || '?'}</b><small>${f.nao_dinheiro ? 'não é dinheiro, não vai para conta' : '⚠ sem conta'}</small></div><span>${din(f.valor, f.moeda)}</span></div>`).join('')}</div>`;
    }).join('') || vazio('Nenhuma venda recebida ainda.')}`;
  }
  function linhaAprovada(k, c, d) {
    const dif = cent(k.valor_pdv - k.valor_confirmado), mudou = cent(k.pdv_agora - k.valor_pdv), cx = +k.dif_caixa || 0;
    return `<div class="fin-conf"><div>✓ Lançado ${din(k.valor_confirmado, c.moeda)}<small>${cx ? `Caixa: ${cx > 0 ? '+' : ''}${din(cx, c.moeda)}` : dif ? `${din(Math.abs(dif), c.moeda)} ${dif > 0 ? 'a menos' : 'a mais'} que o vendido, sem mexer no Caixa` : 'igual ao vendido'}${k.observacao ? ' · ' + esc(k.observacao) : ''}</small>${mudou ? `<small class="alerta">⚠ O PDV mudou ${din(mudou, c.moeda)} depois da aprovação. Toque em Alterar.</small>` : ''}</div>
      ${edita() ? `<div class="fin-chips">${botao('aprovar-dia', 'Alterar', 'btn-secondary', `data-dia="${d}" data-id="${c.id}"`)}${botao('desfazer-vendas', 'Desfazer', 'btn-secondary', `data-id="${k.id}"`)}</div>` : ''}</div>`;
  }
  function formAprovar(dia, so) {
    if (!exigirAbertura()) return;
    const cs = ativas(c => so ? c.id === so : P.vendas.dias.some(l => l.dia === dia && l.conta_id === c.id && l.aberto)), k0 = so && aprovacao(dia, so);
    if (!cs.length) throw new Error('Não há vendas para aprovar neste dia.');
    const pdv = {}; cs.forEach(c => pdv[c.id] = cent(vendasDe(dia, c.id).reduce((s, l) => s + +l.valor, 0)));
    const f = folha(`${so ? 'Alterar' : 'Aprovar'} ${dt(dia)}`, `<p class="fin-nota">O vendido vem preenchido. Mude para mais ou para menos conforme o que foi de verdade para a conta.</p>
      ${dia === P.hoje ? '<p class="fin-nota">⚠ O dia ainda não terminou. Se entrar mais venda, será preciso alterar esta aprovação.</p>' : ''}
      ${cs.map(c => `<div class="fin-bloco"><label class="fin-check"><input type="checkbox" name="m${c.id}" checked ${so ? 'hidden' : ''}> <b>${esc(c.nome)}</b></label><small>Vendido: ${din(pdv[c.id], c.moeda)}</small><div class="fin-pre"><em>${SIMB[c.moeda]}</em>${campoValor('v' + c.id, c.moeda, k0 ? +k0.valor_confirmado : Math.max(pdv[c.id], 0), `aria-label="Valor lançado em ${esc(c.nome)}"`)}</div>
        <small data-r="${c.id}"></small></div>`).join('')}
      ${campo('Observação', `<input name="obs" maxlength="300" value="${esc(k0?.observacao || '')}" placeholder="Opcional">`)}`,
      { texto: 'Aprovar e lançar', salvar: async v => {
        const contas = cs.filter(c => v['m' + c.id]).map(c => { const valor = lerValor(v['v' + c.id], c.moeda); if (valor === null || valor < 0) throw new Error(`Informe quanto entrou em ${c.nome} (pode ser zero).`); return { conta_id: c.id, valor }; });
        if (!contas.length) throw new Error('Marque pelo menos uma conta.');
        await A.aprovarDia({ dia, observacao: v.obs, contas }); return `✓ Vendas de ${dt(dia)} aprovadas.`;
      } });
    const aj = () => cs.forEach(c => {
      const i = f['v' + c.id], v = lerValor(i.value, c.moeda), on = f['m' + c.id].checked, e = $(`[data-r="${c.id}"]`, f), vai = c.tipo === 'COFRE', d = v === null ? 0 : cent(pdv[c.id] - v);
      i.disabled = !on;
      e.className = on && d ? 'alerta' : '';
      e.textContent = !on ? 'Fica para depois' : !d ? 'Igual ao vendido' : vai ? `Caixa: ${d > 0 ? '+' : ''}${din(d, c.moeda)} (${d > 0 ? 'ficou na gaveta' : 'saiu da gaveta'})` : `${din(Math.abs(d), c.moeda)} ${d > 0 ? 'a menos' : 'a mais'} que o vendido, sem mexer no Caixa`;
    });
    f.addEventListener('input', aj); aj();
  }

  // ───────── caixa da loja (gaveta com troco)
  function telaCaixa() {
    const cs = ativas(ehCaixa), dias = [...new Set(P.caixa.map(x => x.dia))];
    return `<p class="fin-nota">A abertura do caixa no PDV entra sozinha todo dia. Ela <b>substitui</b> o saldo do dia anterior, não soma. Depois entra a diferença das vendas em dinheiro que você aprovar.</p>
      <div class="fin-contas">${cs.map(c => `<button type="button" class="fin-conta" data-fin="conta" data-id="${c.id}"><span>${ICONE.CAIXA} ${esc(c.nome)}</span><strong class="${c.saldo < 0 ? 'sai' : ''}">${din(c.saldo, c.moeda)}</strong><small>ver movimentos ›</small></button>`).join('')}</div>
      ${dias.map(d => `<div class="card"><h3><span>${dt(d)} <small>${semana(d)}</small></span>${edita() ? botao('informar-caixa', 'Corrigir', 'btn-secondary', `data-dia="${d}"`) : ''}</h3>${P.caixa.filter(x => x.dia === d).map(x => {
        const inf = x.inicio !== null, ant = P.caixa.find(y => y.conta_id === x.conta_id && y.dia < d && y.inicio !== null);
        const pend = inf && ant && P.vendas.dias.filter(l => l.aberto && l.moeda === x.moeda && l.dia >= ant.dia && l.dia < d && conta(l.conta_id)?.tipo === 'COFRE').pop(), falta = inf && ant ? cent(x.inicio - x.esperado) : 0;
        return `<div class="fin-lin"><div><b>${NOME_MOEDA[x.moeda]}</b><small>${inf ? `abriu com ${din(x.inicio, x.moeda)}${x.manual ? ` · corrigido por você${x.pdv !== null ? ` (PDV: ${din(x.pdv, x.moeda)})` : ''}` : ''}` : 'sem abertura no PDV, segue o saldo anterior'}${+x.movimento ? ` · no dia ${x.movimento > 0 ? '+' : ''}${din(x.movimento, x.moeda)}` : ''}</small>${pend ? `<small>aprove as vendas de ${dtCurta(pend.dia)} para ver se sobrou ou faltou</small>` : falta ? `<small class="fin-aconf">${falta > 0 ? 'sobrou' : 'faltou'} ${din(Math.abs(falta), x.moeda)} na abertura (calculado: ${din(x.esperado, x.moeda)})</small>` : ''}</div><span class="fin-num ${x.final < 0 ? 'sai' : ''}">${din(x.final, x.moeda)}</span></div>`; }).join('')}</div>`).join('')}`;
  }
  function formCaixa(dia) {
    if (!exigirAbertura()) return;
    const cs = ativas(ehCaixa), do_ = (d, c) => P.caixa.find(x => x.dia === d && x.conta_id === c.id);
    const f = folha('Corrigir abertura do caixa', `<p class="fin-nota">Use se a abertura foi digitada errada no PDV. Deixe em branco para voltar ao valor do PDV.</p>${campo('Dia', `<input type="date" name="data" value="${dia}" min="${P.config.data_abertura}" max="${P.hoje}">`)}
      ${cs.map(c => campo(NOME_MOEDA[c.moeda], `<div class="fin-pre"><em>${SIMB[c.moeda]}</em>${campoValor('c' + c.id, c.moeda)}</div>`, `<i data-p="${c.id}"></i>`)).join('')}${campo('Observação', '<input name="obs" maxlength="300" placeholder="Opcional">')}`,
      { salvar: async v => {
        if (!v.data) throw new Error('Informe o dia.');
        const contas = cs.map(c => { const x = do_(v.data, c), n = lerValor(v['c' + c.id], c.moeda); return { conta_id: c.id, x, valor: n !== null && x && x.pdv !== null && n === +x.pdv ? null : n }; })
          .filter(({ x, valor }) => valor === null ? x?.manual : !x || x.inicio === null || valor !== +x.inicio || (x.manual && v.obs !== (x.observacao || ''))).map(({ conta_id, valor }) => ({ conta_id, valor }));
        if (!contas.length) return 'Nada mudou no caixa.';
        if (contas.some(x => x.valor < 0)) throw new Error('O caixa não pode ser negativo.');
        await A.informarCaixa({ data: v.data, observacao: v.obs, contas }); return `✓ Caixa de ${dt(v.data)} corrigido.`;
      } });
    const preencher = () => cs.forEach(c => { const x = do_(f.data.value, c), v = x?.inicio ?? null; f['c' + c.id].value = escreverValor(v, c.moeda); f.obs.value = x?.observacao || f.obs.value; $(`[data-p="${c.id}"]`, f).textContent = x && x.pdv !== null ? `O PDV abriu com ${din(x.pdv, c.moeda)}` : ''; });
    f.data.addEventListener('change', () => { f.obs.value = ''; preencher(); }); preencher();
  }
  async function abrirVendasDia(d) {
    const v = await A.detalhePdv(d.dia, +d.forma, d.moeda);
    folha(`${esc(d.nome)} em ${dt(d.dia)}`, `${v.map(x => `<div class="fin-lin"><div><b>Venda ${esc(x.cd_venda ?? '')}</b><small>${+x.saidas ? `troco ou devolução ${din(x.saidas, d.moeda)}` : ''}</small></div><span>${din(x.valor, d.moeda)}</span></div>`).join('')}<div class="fin-lin"><b>Total</b><b>${din(v.reduce((s, x) => s + +x.valor, 0), d.moeda)}</b></div>`);
  }

  // ───────── extrato do banco
  async function telaExtrato() {
    pend = await A.pendentes();
    const imp = edita() ? `<div class="card"><h3>Importar extrato do banco</h3><p class="fin-nota">PDF do Itaú (conta corrente ou poupança), PDF ou planilha do Continental, Excel ou CSV. O arquivo é lido no seu aparelho.</p>
      <div class="fin-grade">${campo('Conta', `<select id="finContaExt">${optContas(leitura?.conta, 'Escolha a conta', c => c.tipo === 'BANCO')}</select>`)}${campo('Arquivo', '<input type="file" id="finArq" accept=".pdf,.xlsx,.xls,.csv,.txt">')}</div><div class="fin-erro" id="finErroExt" role="alert"></div>${leitura ? previa() : ''}</div>` : '';
    return `${imp}<div class="card"><h3>Validar <small>${pend.itens.length} linha(s)</small></h3>${pend.itens.length ? validar() : vazio('Nada para validar.')}</div>
      ${pend.importacoes.length ? `<div class="card"><h3>Extratos importados</h3>${pend.importacoes.map(i => `<div class="fin-lin"><div><b>${esc(i.arquivo_nome)}</b><small>${esc(i.conta)} · ${dt(i.periodo_inicio)} a ${dt(i.periodo_fim)}</small></div><span>${i.qtd_importadas ?? 0} linha(s)</span></div>`).join('')}</div>` : ''}`;
  }
  function previa() {
    const L = leitura, m = conta(L.conta).moeda, rot = { nova: '', repetida: 'já importada', antiga: 'antes da abertura ou fechada' };
    return `<div class="fin-previa"><p><b>${esc(L.e.formato)}</b> · ${dt(L.ini)} a ${dt(L.fim)} · ${L.v.bloqueia ? '<span class="sai">não fecha com o saldo do banco</span>' : L.v.dias ? `<span class="ent">✓ ${L.v.dias} dia(s) conferidos pelo saldo</span>` : 'sem saldo diário para conferir'}</p>
      ${L.v.bloqueia ? `<p class="sai">Em ${L.v.divergencias.map(dt).join(', ')} o saldo impresso não bate com os movimentos. O arquivo pode ter sido lido errado, então não importo.</p>` : ''}${L.e.avisos.map(a => `<p class="fin-nota">⚠ ${esc(a)}</p>`).join('')}
      ${L.pdv ? '<p class="fin-nota">Entradas vêm <b>desmarcadas</b> porque as vendas entram pela aprovação do dia, em Vendas PDV. Marque só o que não for venda.</p>' : ''}
      <div class="fin-lista curta">${L.linhas.map((l, i) => `<label class="fin-mov ${l.sit !== 'nova' ? 'canc' : ''}"><input type="checkbox" data-l="${i}" ${l.marcada ? 'checked' : ''} ${l.sit !== 'nova' ? 'disabled' : ''}><div><b>${esc(l.descricao)}</b><small>${dt(l.data)} ${rot[l.sit]}</small></div><span class="${l.valor > 0 ? 'ent' : 'sai'}">${din(l.valor / 100, m)}</span></label>`).join('')}</div>
      <div class="fin-chips">${L.v.bloqueia ? '' : botao('importar', 'Importar marcadas', 'btn-primary')}${botao('descartar', 'Descartar')}</div></div>`;
  }
  async function lerExtrato(arq) {
    const er = $('#finErroExt'), id = $('#finContaExt').value; er.textContent = '';
    if (!id) { er.textContent = 'Escolha a conta primeiro.'; $('#finArq').value = ''; return; }
    er.textContent = 'Lendo…';
    try {
      const c = conta(id), e = await X.lerArquivo(arq);
      if (e.moeda && e.moeda !== c.moeda) throw new Error(`O extrato é em ${NOME_MOEDA[e.moeda]} e a conta é em ${NOME_MOEDA[c.moeda]}.`);
      if (!e.linhas.length) throw new Error('Nenhum movimento encontrado no arquivo.');
      const ja = new Set(await A.chaves(c.id)), datas = [...e.linhas.map(l => l.data), ...Object.keys(e.saldos)].sort();
      const linhas = X.comChaves(e).map(l => { const sit = ja.has(l.chave) ? 'repetida' : l.data < c.data_saldo_inicial || (c.fechado_ate && l.data <= c.fechado_ate) ? 'antiga' : 'nova'; return { ...l, sit, marcada: sit === 'nova' && !(c.recebe_pdv && l.valor > 0) }; });
      leitura = { conta: c.id, arquivo: arq.name, e, v: X.verificar(e), linhas, ini: datas[0], fim: datas[datas.length - 1], pdv: c.recebe_pdv }; await desenhar();
    } catch (e) { leitura = null; $('.fin-previa')?.remove(); er.textContent = e.message; $('#finArq').value = ''; }
  }
  function sugestao(p) {
    const a = X.assunto(p.descricao_banco), h = pend.historico.find(x => x.entrada === (p.valor > 0) && X.assunto(x.descricao_banco) === a);
    if (h?.tipo === 'RETIRADA') return { acao: 'RETIRADA', socio: h.socio_id };
    if (h?.tipo.startsWith('TRANSF') || (!h && p.pares.length)) return { acao: 'TRANSFERENCIA' };
    return { acao: 'CONFIRMAR', cat: h?.categoria_id };
  }
  const validar = () => `${edita() ? `<div class="fin-lote"><label class="fin-check"><input type="checkbox" data-fin-todos> Todas</label><select id="finLoteCat"><option value="">Classificar marcadas como…</option><option value="PDV">Venda do PDV (só entradas)</option><optgroup label="Entradas">${opcoes(P.categorias.filter(c => c.natureza === 'ENTRADA'))}</optgroup><optgroup label="Saídas">${opcoes(P.categorias.filter(c => c.natureza === 'SAIDA'))}</optgroup></select>${botao('lote', 'Aplicar', 'btn-primary')}</div>` : ''}
    <div class="fin-lista">${pend.itens.map((p, i) => { const s = sugestao(p), cat = P.categorias.find(c => c.id === s.cat); return `<div class="fin-mov">${edita() ? `<input type="checkbox" data-pend="${p.id}" aria-label="Marcar">` : ''}<button type="button" data-fin="validar" data-i="${i}"><div><b>${esc(p.descricao)}</b><small>${dtCurta(p.data)} · ${esc(p.conta)}${p.duplicado ? ' · ⚠ pode ser repetido' : ''}${cat ? ` · sugestão: ${esc(cat.nome)}` : s.acao !== 'CONFIRMAR' ? ` · sugestão: ${s.acao === 'RETIRADA' ? 'retirada' : 'transferência'}` : ''}</small></div><span class="${p.valor > 0 ? 'ent' : 'sai'}">${din(p.valor, p.moeda)}</span></button></div>`; }).join('')}</div>`;
  function formValidar(p) {
    if (!edita()) return;
    const ent = p.valor > 0, s = sugestao(p), ops = [['CONFIRMAR', ent ? 'Outra entrada' : 'Despesa'], ...(ent ? [['JA_NO_PDV', 'Venda do PDV']] : [['RETIRADA', 'Sócio retirou']]), ['TRANSFERENCIA', 'Transferência']];
    const f = folha(din(p.valor, p.moeda), `<p class="fin-nota">${dt(p.data)} · ${esc(p.conta)}<br>${esc(p.descricao_banco)}</p>${p.duplicado ? `<p class="fin-nota">⚠ Parecido com “${esc(p.duplicado.descricao)}” de ${dt(p.duplicado.data)}. Se for o mesmo, descarte esta linha.</p>` : ''}
      <fieldset class="fin-campo"><span>O que foi?</span><div class="fin-opcoes">${ops.map(([v, n]) => `<label><input type="radio" name="acao" value="${v}" ${v === s.acao ? 'checked' : ''}><b>${n}</b></label>`).join('')}</div></fieldset>
      <div data-so="CONFIRMAR">${campo('Categoria', `<select name="categoria_id">${optCat(ent ? 'ENTRADA' : 'SAIDA', s.cat)}</select>`)}</div>
      <div data-so="JA_NO_PDV"><p class="fin-nota">A linha sai do saldo, porque esta venda entra na aprovação do dia.</p></div>
      <div data-so="RETIRADA">${campo('Quem retirou', `<select name="socio_id">${opcoes(P.socios, s.socio, 'Escolha')}</select>`)}</div>
      <div data-so="TRANSFERENCIA">${campo(ent ? 'Veio de' : 'Foi para', `<select name="par">${p.pares.map(x => `<option value="p${x.id}">Já lançado em ${esc(x.conta)} (${dtCurta(x.data)})</option>`).join('')}${ativas(c => c.id !== p.conta_id).map(c => `<option value="c${c.id}">Criar em ${esc(c.nome)}</option>`).join('')}</select>`)}<div data-vp>${campo('Valor na outra moeda', `<input name="valor_par" class="fin-valor" inputmode="decimal" data-moeda="BRL">`)}</div></div>
      ${campo('Descrição', `<input name="descricao" value="${esc(p.descricao)}" maxlength="300">`)}${campo('Observação', '<input name="motivo" maxlength="500">')}${botao('cancelar', 'Descartar esta linha', 'btn-secondary', `data-id="${p.id}"`)}`,
      { texto: 'Validar', salvar: async v => {
        const j = { id: p.id, acao: v.acao, descricao: v.descricao, motivo: v.motivo };
        if (v.acao === 'CONFIRMAR') { if (!v.categoria_id) throw new Error('Escolha a categoria.'); j.categoria_id = +v.categoria_id; }
        if (v.acao === 'RETIRADA') { if (!v.socio_id) throw new Error('Escolha quem retirou.'); j.socio_id = +v.socio_id; }
        if (v.acao === 'TRANSFERENCIA') { if (v.par[0] === 'p') j.par_id = +v.par.slice(1); else { const c = conta(v.par.slice(1)); j.conta_id = c.id; if (c.moeda !== p.moeda) { j.valor_par = lerValor(v.valor_par, c.moeda); if (!(j.valor_par > 0)) throw new Error(`Informe o valor em ${NOME_MOEDA[c.moeda]}.`); } } }
        await A.validar(j); return '✓ Validado.';
      } });
    const aj = () => { const a = f.elements.acao.value; $$('[data-so]', f).forEach(x => x.hidden = x.dataset.so !== a); const c = f.par.value[0] === 'c' && conta(f.par.value.slice(1)), dif = c && c.moeda !== p.moeda; $('[data-vp]', f).hidden = !dif; if (dif) f.valor_par.dataset.moeda = c.moeda; };
    f.addEventListener('change', aj); aj();
  }

  // ───────── contagem e fechamento
  async function telaContagem() {
    const fs = await A.fechamentos(), ult = fs.find(f => !f.desfeito);
    return `<div class="card"><h3>Fechar o período</h3><p class="fin-nota">Primeiro aprove as vendas em Vendas PDV. A gaveta da loja fica na tela Caixa. Depois conte cada cofre e olhe o saldo de cada banco. A diferença vira um ajuste e o período até essa data fica travado. No Continental é normal faltar: a maquininha desconta taxa e paga dias depois da venda.</p>${edita() ? botao('fechamento', 'Começar contagem', 'btn-primary') : ''}</div>
      <div class="card"><h3>Fechamentos</h3>${fs.map(f => `<details class="fin-fech"><summary><b>${dt(f.data)}</b> ${f.desfeito ? `<small>desfeito: ${esc(f.motivo_desfeito)}</small>` : `<small>${f.contas.filter(c => +c.diferenca).length} diferença(s)</small>`}</summary>${f.contas.map(c => `<div class="fin-lin"><div><b>${esc(c.conta)}</b><small>sistema ${din(c.saldo_sistema, c.moeda)}</small></div><span>${din(c.saldo_contado, c.moeda)}<small class="${+c.diferenca < 0 ? 'sai' : 'ent'}">${+c.diferenca ? din(c.diferenca, c.moeda) : 'bateu'}</small></span></div>`).join('')}${f.observacao ? `<p class="fin-nota">${esc(f.observacao)}</p>` : ''}${edita() && f === ult ? botao('desfazer', 'Desfazer', 'btn-secondary', `data-id="${f.id}"`) : ''}</details>`).join('') || vazio('Nenhum fechamento ainda.')}</div>`;
  }
  async function formContagem(so) {
    if (!exigirAbertura()) return;
    const cs = so ? [conta(so)] : ativas(c => !ehCaixa(c)), f = folha(so ? 'Conferir contagem' : 'Fechar o período', `<p class="fin-nota">${so ? `${esc(cs[0].nome)}: a diferença vira ajuste, sem travar o período.` : 'Deixe em branco a conta que não quiser fechar agora.'}</p>${campo('Data da contagem', `<input type="date" name="data" value="${P.hoje}" max="${P.hoje}" min="${P.config.data_abertura}">`)}
      ${cs.map(c => campo(esc(c.nome), `<div class="fin-pre"><em>${SIMB[c.moeda]}</em>${campoValor('c' + c.id, c.moeda, undefined, 'placeholder="contado"')}</div>`, `<i data-d="${c.id}"></i>`)).join('')}${campo('Observação', '<input name="obs" maxlength="500">')}`,
      { texto: so ? 'Registrar contagem' : 'Fechar', salvar: async v => {
        const l = cs.map(c => ({ conta_id: c.id, contado: lerValor(v['c' + c.id], c.moeda) })).filter(x => x.contado !== null);
        if (!l.length) throw new Error('Informe o valor contado.');
        if (so) await A.conferir(so, v.data, l[0].contado, v.obs); else await A.fechar({ data: v.data, observacao: v.obs, contas: l });
        return '✓ Contagem registrada.';
      } });
    let saldos = {}, vez = 0;
    const dif = () => cs.forEach(c => { const v = lerValor(f['c' + c.id].value, c.moeda), s = saldos[c.id], e = $(`[data-d="${c.id}"]`, f); if (s === undefined) { e.textContent = 'Calculando…'; return; } const d = v === null ? null : Math.round((v - s) * 100) / 100; e.textContent = `Sistema: ${din(s, c.moeda)}` + (d === null ? '' : d ? ` · ${d > 0 ? 'sobra' : 'falta'} ${din(Math.abs(d), c.moeda)}` : ' · bateu ✓'); e.className = d === null || !d ? '' : 'alerta'; });
    const buscar = async () => { const n = ++vez, d = f.data.value; saldos = {}; dif(); if (!d) return; try { const r = d === P.hoje ? cs.map(c => +c.saldo) : await Promise.all(cs.map(c => A.extrato(c.id, d, d).then(e => +e.final))); if (n === vez) { cs.forEach((c, i) => saldos[c.id] = r[i]); dif(); } } catch (e) { $('.fin-erro', f).textContent = e.message; } };
    f.addEventListener('input', ev => ev.target.name === 'data' ? buscar() : dif()); buscar();
  }

  // ───────── retiradas
  async function telaRetiradas() {
    const l = await A.retiradas();
    return `<div class="fin-contas">${P.retiradas_ano.map(s => `<div class="fin-conta"><span>${esc(s.nome)}</span><strong>${din(s.brl)}</strong><small>${s.n} em ${P.ref.slice(0, 4)}</small></div>`).join('')}</div>
      <div class="fin-chips">${edita() ? botao('novo', '+ Nova retirada', 'btn-primary', 'data-tipo="RETIRADA"') + botao('historica', '+ Retirada antiga (só histórico)') : ''}</div>
      <div class="card fin-lista">${l.map(x => `<div class="fin-mov"><div><b>${esc(x.descricao)}</b><small>${dt(x.data)} · ${esc(x.socio)} · ${x.afeta_saldo ? esc(x.conta) : 'histórico, não mexe no saldo'}</small></div><span>${din(x.valor_brl)}${x.moeda !== 'BRL' ? `<small>${din(-x.valor, x.moeda)}</small>` : ''}</span>${edita() && !x.afeta_saldo && x.origem !== 'LEGADO' ? `<button type="button" class="fin-x" data-fin="cancelar" data-id="${x.id}" aria-label="Cancelar retirada">✕</button>` : ''}</div>`).join('') || vazio('Nenhuma retirada.')}</div>`;
  }
  const formHistorica = () => folha('Retirada antiga', `<p class="fin-nota">De antes da abertura. Entra no total do sócio e não mexe em saldo.</p>${campo('Valor em R$', campoValor('valor', 'BRL'))}${campo('Quem retirou', `<select name="socio_id">${opcoes(P.socios, null, 'Escolha')}</select>`)}${campo('Data', `<input type="date" name="data" max="${P.config.data_abertura}">`)}${campo('Descrição', '<input name="descricao" maxlength="300">')}`,
    { salvar: async v => { const x = lerValor(v.valor, 'BRL'); if (!x) throw new Error('Informe o valor.'); if (!v.socio_id) throw new Error('Escolha quem retirou.'); if (!v.data) throw new Error('Informe a data.'); await A.historica({ data: v.data, socio_id: +v.socio_id, valor_brl: x, descricao: v.descricao }); return '✓ Retirada registrada.'; } });
  const formRetCaixa = () => folha('Retiradas do caixa da loja', P.pdv_retiradas.map((r, i) => `<div class="fin-ret-caixa"><div class="fin-lin"><div><b>${esc(r.obs || 'Sem observação')}</b><small>${dt(r.data)}</small></div><span>${din(r.valor, r.moeda)}</span></div><div class="fin-chips">${botao('ret-caixa', 'Foi despesa', 'btn-secondary', `data-i="${i}" data-tipo="SAIDA"`)}${botao('ret-caixa', 'Foi sócio', 'btn-secondary', `data-i="${i}" data-tipo="RETIRADA"`)}</div></div>`).join(''));

  // ───────── ajustes
  function telaAjustes() {
    const q = P.cotacao_pdv, e = edita();
    return `<div class="grid-equal"><div class="card"><h3>Cotação</h3>${e ? `<form id="finCot" class="fin-grade">${campo('Data', `<input type="date" name="data" value="${P.hoje}" max="${P.hoje}">`)}${campo('₲ por R$ 1', '<input name="pyg" inputmode="decimal" placeholder="1.200">')}${campo('R$ por US$ 1', '<input name="usd" inputmode="decimal" placeholder="5,60">')}<button class="btn btn-primary">Salvar cotação</button></form><div class="fin-erro" id="finErroCot" role="alert"></div>${q ? botao('cot-pdv', `Usar a do PDV: ₲ ${(+q.pyg).toLocaleString('pt-BR')} e R$ ${escreverValor(q.usd, 'USD')}`) : ''}` : ''}
      <div class="fin-lista curta">${P.cotacoes.map(c => `<div class="fin-lin"><small>${dt(c.data)}</small><span>${c.moeda === 'PYG' ? `₲ ${(+c.fator).toLocaleString('pt-BR')} por R$ 1` : `R$ ${escreverValor(c.fator, 'USD')} por US$ 1`}</span></div>`).join('') || vazio('Nenhuma cotação.')}</div></div>
      <div class="card"><h3>Destino das vendas do PDV</h3>${P.pdv_formas.filter((f, i, l) => !f.nao_dinheiro && l.findIndex(x => x.id_forma === f.id_forma && x.moeda === f.moeda) === i).map(f => `<div class="fin-lin"><div><b>${esc(f.forma)} · ${NOME_MOEDA[f.moeda] || '?'}</b><small>${f.conta_atual ? '→ ' + esc(conta(f.conta_atual)?.nome) : f.regra_desde ? 'ignorado por você' : '⚠ sem conta'}${f.regra_desde > P.config.pdv_desde ? ` · desde ${dt(f.regra_desde)}` : ''}</small></div>${e ? botao('regra', 'Trocar', 'btn-secondary', `data-forma="${f.id_forma}" data-moeda="${f.moeda}"`) : ''}</div>`).join('') || vazio('Nenhuma venda recebida.')}
      ${e ? `${campo('Controlar vendas desde', `<input type="date" id="finIniPdv" value="${P.config.pdv_desde}" min="${P.config.data_abertura}" max="${P.hoje}">`)}` : ''}</div></div>
      <div class="grid-equal"><div class="card"><h3>Contas ${e ? botao('nova-conta', '+ Conta') : ''}</h3>${P.contas.map(c => `<div class="fin-lin"><div><b>${esc(c.nome)}</b><small>${{ BANCO: 'Banco', COFRE: 'Cofre', CAIXA: 'Caixa da loja' }[c.tipo]} · ${NOME_MOEDA[c.moeda]}${c.ativa ? '' : ' · inativa'} · abertura ${din(c.saldo_inicial, c.moeda)}</small></div>${e ? botao('editar-conta', 'Editar', 'btn-secondary', `data-id="${c.id}"`) : ''}</div>`).join('')}${e ? `<p>${botao('abertura', P.config.abertura_em ? 'Refazer saldo de abertura' : 'Confirmar saldo de abertura')}</p>` : ''}</div>
      <div class="card"><h3>Categorias ${e ? botao('nova-cat', '+ Categoria') : ''}</h3>${[['ENTRADA', 'Entradas'], ['SAIDA', 'Saídas']].map(([n, t]) => `<div class="fin-lin"><small>${t}</small><span class="fin-cats">${P.categorias.filter(c => c.natureza === n).map(c => esc(c.nome)).join(', ')}</span></div>`).join('')}</div></div>`;
  }
  function formRegra(forma, moeda, desde) {
    const x = P.pdv_formas.find(f => f.id_forma === forma && f.moeda === moeda);
    folha(`${esc(x.forma)} em ${NOME_MOEDA[moeda]}`, `<p class="fin-nota">Vale para as vendas a partir da data escolhida. As anteriores ficam na conta em que estavam.</p>${campo('Vai para', `<select name="c">${optContas(x.conta_atual, 'Nenhuma conta (ignorar)', c => c.moeda === moeda && !ehCaixa(c))}</select>`)}${campo('A partir de', `<input type="date" name="desde" value="${desde || P.hoje}" min="${P.config.pdv_desde}" max="${P.hoje}">`)}`,
      { salvar: async v => { if (!v.desde) throw new Error('Informe a partir de quando vale.'); await A.salvarRegra(forma, moeda, +v.c || null, v.desde); return '✓ Destino atualizado.'; } });
  }
  function formConta(c) {
    folha(c ? 'Editar conta' : 'Nova conta', `${campo('Nome', `<input name="nome" maxlength="80" value="${esc(c?.nome || '')}">`)}${c ? `<label class="fin-check"><input type="checkbox" name="ativa" ${c.ativa ? 'checked' : ''}> Conta ativa</label>` : `${campo('Tipo', '<select name="tipo"><option value="BANCO">Banco</option><option value="COFRE">Cofre (dinheiro)</option></select>')}${campo('Moeda', `<select name="moeda">${Object.entries(NOME_MOEDA).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`)}`}${campo('Titular', `<input name="titular" maxlength="60" value="${esc(c?.titular || '')}" placeholder="Opcional">`)}`,
      { salvar: async v => { await A.salvarConta(c ? { id: c.id, nome: v.nome, titular: v.titular, ativa: v.ativa === 'on' } : v); return '✓ Conta salva.'; } });
  }
  const formCategoria = () => folha('Nova categoria', `${campo('Nome', '<input name="nome" maxlength="80" autofocus>')}${campo('Tipo', '<select name="nat"><option value="SAIDA">Saída</option><option value="ENTRADA">Entrada</option></select>')}`, { salvar: async v => { await A.criarCategoria(v.nome, v.nat); return '✓ Categoria criada.'; } });

  // ───────── estrutura
  const TELAS = [['resumo', 'Resumo', telaResumo], ['vendas', 'Vendas PDV', telaVendas], ['caixa', 'Caixa', telaCaixa], ['movimentos', 'Movimentos', telaMovimentos], ['extrato', 'Extrato do banco', telaExtrato], ['contagem', 'Contagem', telaContagem], ['retiradas', 'Retiradas', telaRetiradas], ['ajustes', 'Ajustes', telaAjustes]];
  async function desenhar() {
    const n = ++carregando, sec = $('#financeiroSection'), t = TELAS.find(x => x[0] === tela);
    let html;
    try { html = await t[2](); } catch (e) { html = `<div class="fin-aviso alerta"><div><b>Não consegui carregar</b><span>${esc(e.message)}</span></div>${botao('recarregar', 'Tentar de novo')}</div>`; }
    if (n !== carregando) return;
    sec.innerHTML = `<div class="fin-cab"><div><h1>🏦 Financeiro</h1><div class="sub">${P.sync ? `Caixa do PDV atualizado às ${new Date(P.sync.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}</div></div>${edita() ? botao('lancar', '+ Lançar', 'btn-primary fin-lancar') : ''}</div>
      <nav class="fin-nav" aria-label="Financeiro">${TELAS.map(([k, nome]) => `<button type="button" data-fin="ir" data-tela="${k}" ${k === tela ? 'aria-current="page"' : ''}>${nome}</button>`).join('')}</nav><div class="fin-tela">${html}</div>`;
    $('.fin-nav [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  async function atualizar() { const [p, v, x] = await Promise.all([A.painel(), A.vendas(), A.caixa()]); p.vendas = v; p.caixa = x; P = p; if (!filtro.ini) { filtro.ini = P.hoje.slice(0, 8) + '01'; filtro.fim = P.hoje; } await desenhar(); }
  async function abrir() {
    const sec = $('#financeiroSection'); if (!P) sec.innerHTML = vazio('Carregando…');
    try { await atualizar(); } catch (e) { sec.innerHTML = `<div class="fin-aviso alerta"><div><b>Não consegui carregar</b><span>${esc(e.message)}</span></div>${botao('abrir', 'Tentar de novo')}</div>`; }
  }
  const ir = k => { tela = k; window.scrollTo(0, 0); return desenhar(); };
  function periodo(p) {
    const [a, m] = P.hoje.split('-').map(Number), f = (y, mm, d) => new Date(Date.UTC(y, mm, d)).toISOString().slice(0, 10);
    [filtro.ini, filtro.fim] = p === 'mes' ? [f(a, m - 1, 1), P.hoje] : p === 'passado' ? [f(a, m - 2, 1), f(a, m - 1, 0)] : [P.config.data_abertura, P.hoje];
    return desenhar();
  }
  const ACOES = {
    abrir, recarregar: atualizar, fechar: () => $('#finFolha').close(), lancar: escolherLancamento, novo: d => formLancar(d.tipo), transferir: formTransferir, ir: d => { $('#finFolha').close(); return ir(d.tela); }, 'aprovar-dia': d => formAprovar(d.dia, +d.id || null), 'informar-caixa': d => formCaixa(d.dia), 'vendas-dia': abrirVendasDia,
    'desfazer-vendas': d => formMotivo('Desfazer aprovação', 'O valor sai da conta, a diferença sai do Caixa e o dia volta para “a aprovar”.', 'Desfazer', async m => { await A.desfazerVendas(+d.id, m); return '✓ Aprovação desfeita.'; }), abertura: abrirAbertura,
    conta: d => { filtro.conta = d.id; filtro.tipo = filtro.texto = ''; filtro.cancelados = false; return ir('movimentos'); }, periodo: d => periodo(d.p), mov: d => abrirMov(api.linhas[d.i]), csv: baixarCSV,
    contar: d => formContagem(+d.id), fechamento: () => formContagem(), historica: formHistorica, regra: d => formRegra(+d.forma, d.moeda, d.desde), 'nova-conta': () => formConta(), 'editar-conta': d => formConta(conta(d.id)), 'nova-cat': formCategoria,
    cancelar: d => formMotivo('Cancelar lançamento', 'Sai do saldo e continua visível em “Ver cancelados”. Transferência cancela os dois lados.', 'Cancelar lançamento', async m => { await A.cancelar(+d.id, m); return '✓ Cancelado.'; }),
    reabrir: async d => { await A.reabrir(+d.id); $('#finFolha').close(); toast('✓ Voltou para validação.'); await atualizar(); },
    desfazer: d => formMotivo('Desfazer fechamento', 'Os ajustes desse fechamento são cancelados e o período destrava.', 'Desfazer', async m => { await A.desfazerFechamento(+d.id, m); return '✓ Fechamento desfeito.'; }),
    'ver-ret-caixa': formRetCaixa, 'ret-caixa': d => { const r = P.pdv_retiradas[d.i], c = P.contas.find(x => ehCaixa(x) && x.moeda === r.moeda && x.ativa); formLancar(d.tipo, { valor: r.valor, data: r.data, descricao: 'Caixa da loja: ' + (r.obs || 'sem observação'), documento: r.documento, conta_id: c?.id }); },
    validar: d => formValidar(pend.itens[d.i]), descartar: () => { leitura = null; return desenhar(); },
    importar: async () => {
      const L = leitura, l = L.linhas.filter(x => x.sit === 'nova' && x.marcada).map(x => ({ data: x.data, valor: x.valor / 100, descricao: x.descricao, chave: x.chave }));
      if (!l.length) throw new Error('Marque pelo menos uma linha.');
      const r = await A.importar({ conta_id: L.conta, arquivo: L.arquivo, formato: L.e.formato, inicio: L.ini, fim: L.fim, qtd_linhas: L.linhas.length, linhas: l }); leitura = null; toast(`✓ ${r.importadas} linha(s) importadas. Agora valide.`); await atualizar();
    },
    lote: async () => {
      const ids = $$('[data-pend]:checked').map(x => +x.dataset.pend), v = $('#finLoteCat').value;
      if (!ids.length || !v) throw new Error('Marque as linhas e escolha a classificação.');
      const n = await A.validarLote(ids, v === 'PDV' ? 'JA_NO_PDV' : 'CONFIRMAR', v === 'PDV' ? null : +v); toast(`✓ ${n} linha(s) validadas.`); await atualizar();
    },
    'cot-pdv': async () => { const q = P.cotacao_pdv; await A.cotar(P.hoje, 'PYG', +q.pyg); await A.cotar(P.hoje, 'USD', +q.usd); toast('✓ Cotação de hoje salva.'); await atualizar(); },
  };
  let ocupado = false;
  async function clique(ev) {
    const b = ev.target.closest('[data-fin]'); if (!b || !ACOES[b.dataset.fin] || ocupado) return;
    ocupado = true;
    try { await ACOES[b.dataset.fin](b.dataset); } catch (e) { toast(e.message, true); } finally { ocupado = false; }
  }
  function iniciar() {
    const sec = $('#financeiroSection'), d = document.createElement('dialog'); d.id = 'finFolha'; document.body.appendChild(d);
    sec.addEventListener('click', clique); d.addEventListener('click', clique);
    document.addEventListener('focusout', ev => { const i = ev.target; if (i.classList?.contains('fin-valor')) { const v = lerValor(i.value, i.dataset.moeda); i.value = v === null ? '' : escreverValor(v, i.dataset.moeda); } });
    sec.addEventListener('change', async ev => {
      const t = ev.target;
      if (t.dataset.f) { filtro[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value; if (filtro.ini && filtro.fim) await desenhar(); }
      else if (t.id === 'finArq' && t.files[0]) await lerExtrato(t.files[0]);
      else if (t.dataset.l) leitura.linhas[t.dataset.l].marcada = t.checked;
      else if ('finTodos' in t.dataset) $$('[data-pend]').forEach(x => x.checked = t.checked);
      else if (t.id === 'finIniPdv' && t.value) { try { await A.inicioPdv(t.value); toast('✓ Data atualizada.'); } catch (e) { toast(e.message, true); } await atualizar(); }
    });
    sec.addEventListener('submit', async ev => {
      if (ev.target.id !== 'finCot') return; ev.preventDefault(); const v = Object.fromEntries(new FormData(ev.target)), er = $('#finErroCot'); er.textContent = '';
      try { if (!v.pyg && !v.usd) throw new Error('Informe pelo menos uma cotação.'); const g = v.pyg ? numeroCotacao(v.pyg, 'PYG') : 0, u = v.usd ? numeroCotacao(v.usd, 'USD') : 0; if (g) await A.cotar(v.data, 'PYG', g); if (u) await A.cotar(v.data, 'USD', u); toast('✓ Cotação salva.'); await atualizar(); } catch (e) { er.textContent = e.message; }
    });
    // atualiza sozinho o resumo, sem interromper quem está digitando
    setInterval(() => { if (!document.hidden && P && tela === 'resumo' && sec.style.display !== 'none' && !d.open) atualizar().catch(() => {}); }, 120000);
  }
  // Mostra a aba só para quem tem acesso; quem decide é o banco (fin_acesso).
  async function entrar() { try { const a = await A.acesso(); $('#tabBtnFin').hidden = !a; } catch { $('#tabBtnFin').hidden = true; } }
  function sair() { P = pend = leitura = null; api.linhas = []; carregando++; tela = 'resumo'; Object.assign(filtro, { ini: '', fim: '', conta: '', tipo: '', texto: '', cancelados: false }); $('#financeiroSection').innerHTML = ''; $('#finFolha')?.close(); $('#tabBtnFin').hidden = true; }
  const api = { iniciar, entrar, sair, abrir, linhas: [], lerValor };
  return api;
})();
