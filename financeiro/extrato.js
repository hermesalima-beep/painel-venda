// Leitura de extratos no próprio navegador (o arquivo não sai do aparelho).
// Valores em centavos inteiros. O saldo impresso pelo banco PROVA a leitura:
// saldo anterior + movimentos = saldo do dia. Se não fecha, a importação é recusada.
(function (raiz) {
  'use strict';
  const VALOR = '(-?\\d{1,3}(?:\\.\\d{3})*,\\d{2})';
  const RE_NUM = /^\(?-?(?:\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{1,2}|\d{1,3})\)?-?$/;

  const semAcento = t => String(t ?? '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase();
  const limpa = t => String(t ?? '').split(/\s+/).filter(Boolean).join(' ');
  const cent = t => Math.round(parseFloat(t.replace(/\./g, '').replace(',', '.')) * 100);
  const iso = (a, m, d) => `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const vespera = d => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

  function numFlex(bruto) {
    if (bruto === null || bruto === undefined || typeof bruto === 'boolean') return null;
    if (typeof bruto === 'number') return Math.round(bruto * 100);
    let s = String(bruto).trim().replace(/gs\.?|₲|us\$|usd|r\$|\$|pyg/gi, '').replace(/\s/g, '');
    if (!s || s === '-' || s === '--') return null;
    const neg = s.startsWith('-') || s.endsWith('-') || (s.startsWith('(') && s.endsWith(')'));
    s = s.replace(/^[()\-+]+|[()\-+]+$/g, '');
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
    if (s.includes('.') && s.includes(',')) {
      const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
      s = s.split(dec === '.' ? ',' : '.').join('').replace(dec, '.');
    } else if (s.includes(',')) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    const v = Number(s);
    return Number.isFinite(v) ? Math.round(v * 100) * (neg ? -1 : 1) : null;
  }

  function dataFlex(b) {
    if (b instanceof Date && !isNaN(b)) return iso(b.getFullYear(), b.getMonth() + 1, b.getDate());
    const m = /^\s*(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/.exec(String(b ?? ''));
    if (!m) return null;
    const a = +m[3] < 100 ? +m[3] + 2000 : +m[3], d = new Date(Date.UTC(a, +m[2] - 1, +m[1]));
    return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[1] ? iso(a, +m[2], +m[1]) : null;
  }

  function detectarMoeda(texto) {
    const t = String(texto).toLowerCase(), g = /guaran|\bgs\b|\bpyg\b|₲/.test(t), u = /\busd\b|d[oó]lar|us\$/.test(t);
    return g && !u ? 'PYG' : u && !g ? 'USD' : null;
  }

  function numerosNoFim(texto) {
    const p = texto.split(' ').filter(Boolean), nums = [];
    while (p.length && RE_NUM.test(p[p.length - 1])) nums.unshift(numFlex(p.pop()));
    return [p.join(' '), nums];
  }

  // Extrato com saldo em cada linha: o sinal vem da variação do saldo, não da coluna.
  function montar(brutas, saldoInicial) {
    if (brutas.length && brutas[0].data > brutas[brutas.length - 1].data) brutas = [...brutas].reverse();
    const saldos = {}, linhas = [], avisos = [];
    let ant = saldoInicial, semSinal = 0, semBater = 0;
    if (ant !== null) saldos[vespera(brutas[0].data)] = ant;
    for (const b of brutas) {
      let v = null;
      const cand = (b.candidatos || []).filter(c => c);
      if (b.assinado !== undefined) v = b.assinado;
      else if (b.saldo !== null && ant !== null) {
        const delta = b.saldo - ant;
        if (cand.some(c => Math.abs(c) === Math.abs(delta))) v = delta;
        else if (cand.length) { semBater++; v = Math.abs(cand[0]) * (delta >= 0 ? 1 : -1); }
      } else if (cand.some(c => c < 0)) v = cand.find(c => c < 0);
      if (v === null) semSinal++;
      else if (v) linhas.push({ data: b.data, descricao: b.descricao, valor: v });
      if (b.saldo !== null) { ant = b.saldo; saldos[b.data] = b.saldo; }
      else if (ant !== null && v !== null) ant += v;
    }
    if (semSinal) avisos.push(`${semSinal} linha(s) sem saldo anterior impresso ficaram de fora: não dá para saber se foi entrada ou saída.`);
    if (semBater) avisos.push(`${semBater} linha(s) não bateram com a variação do saldo.`);
    return { linhas, saldos, avisos };
  }

  function itauCC(texto) {
    if (!/extrato conta/i.test(texto) || !/lançamentos/i.test(texto)) return null;
    const re = new RegExp(`^(\\d{2}/\\d{2}/\\d{4})\\s+(.+?)\\s+${VALOR}(?:\\s+${VALOR})?$`), linhas = [], porDia = {}, avisos = [], saldos = {};
    for (const l of texto.split('\n')) {
      const m = re.exec(l.trim());
      if (!m) continue;
      const d = dataFlex(m[1]), desc = limpa(m[2]), v = cent(m[3]);
      if (/^saldo/i.test(desc)) { (porDia[d] ??= []).push(v); continue; }
      linhas.push({ data: d, descricao: desc, valor: v });
      if (m[4]) (porDia[d] ??= []).push(cent(m[4]));
    }
    for (const [d, vs] of Object.entries(porDia)) {
      if (new Set(vs).size > 1) avisos.push(`${d.split('-').reverse().join('/')}: o banco imprimiu saldos diferentes; esse dia não é conferido.`);
      else saldos[d] = vs[0];
    }
    return linhas.length || Object.keys(saldos).length ? { formato: 'Itaú conta corrente', moeda: 'BRL', linhas, saldos, avisos } : null;
  }

  function itauPoupanca(texto) {
    if (!/extrato da poupan/i.test(texto)) return null;
    const linhas = [], saldos = {}; let dia = null;
    for (const b of texto.split('\n')) {
      const s = limpa(b);
      if (/^(anivers[aá]rios|posi[cç][aã]o consolidada)/i.test(s)) break;
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) { dia = dataFlex(s); continue; }
      const m = dia && /^(.+?)\s+(-?)\s*R\$\s*(-?)(\d{1,3}(?:\.\d{3})*,\d{2})$/.exec(s);
      if (!m) continue;
      const v = cent(m[4]) * (m[2] || m[3] ? -1 : 1);
      if (/^saldo/i.test(m[1])) saldos[dia] = v; else linhas.push({ data: dia, descricao: limpa(m[1]), valor: v });
    }
    return linhas.length || Object.keys(saldos).length ? { formato: 'Itaú poupança', moeda: 'BRL', linhas, saldos, avisos: [] } : null;
  }

  function continental(texto) {
    if (!/continental/i.test(texto)) return null;
    const ini = /saldo\s+(?:anterior|inicial)[^\d\-(]*(\(?-?[\d.,]+\)?-?)/i.exec(texto), brutas = [];
    const ignora = t => /^(saldo|total|fecha|pagina|subtotal)/.test(semAcento(t));
    for (const b of texto.split('\n')) {
      const s = limpa(b); if (!s) continue;
      const m = /^(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4})\s+(.*)$/.exec(s);
      if (m) {
        const data = dataFlex(m[1]), [descricao, n] = numerosNoFim(m[2]);
        if (!data || ignora(descricao) || !n.length) continue;
        brutas.push(n.length > 1 ? { data, descricao, candidatos: n.slice(0, -1), saldo: n[n.length - 1] } : { data, descricao, candidatos: n, saldo: null });
      } else if (brutas.length && !numerosNoFim(s)[1].length && !ignora(s)) {
        const u = brutas[brutas.length - 1]; if (u.descricao.length < 200) u.descricao += ' ' + s;
      }
    }
    if (!brutas.length) return null;
    return { formato: 'Banco Continental', moeda: detectarMoeda(texto), ...montar(brutas, ini ? numFlex(ini[1]) : null) };
  }

  const ordenar = e => { e.linhas = e.linhas.map((l, i) => [l, i]).sort((a, b) => a[0].data < b[0].data ? -1 : a[0].data > b[0].data ? 1 : a[1] - b[1]).map(x => x[0]); return e; };

  function lerTexto(texto) {
    const e = itauCC(texto) || itauPoupanca(texto) || continental(texto);
    if (!e) throw new Error('Formato não reconhecido. Aceitos: Itaú conta corrente e poupança (PDF), Banco Continental (PDF ou planilha) e Excel/CSV com data e valor ou saldo.');
    return ordenar(e);
  }

  const CAB = {
    data: ['fecha', 'data', 'date'], desc: ['descrip', 'concepto', 'detalle', 'historico', 'descricao', 'movimiento', 'referencia', 'lancamento', 'glosa'],
    deb: ['debito', 'debe', 'cargo', 'saida', 'retiro'], cred: ['credito', 'haber', 'abono', 'entrada', 'deposito'], valor: ['importe', 'monto', 'valor'], saldo: ['saldo'],
  };
  function lerPlanilha(tab) {
    let mapa = null, i0 = 0;
    for (let i = 0; i < Math.min(60, tab.length) && !mapa; i++) {
      const m = { data: [], desc: [], deb: [], cred: [], valor: [], saldo: [] };
      (tab[i] || []).forEach((c, j) => { const t = semAcento(c).trim(); if (!t) return;
        for (const k in CAB) if (CAB[k].some(x => t.startsWith(x) || t.includes(' ' + x))) { m[k].push(j); break; } });
      if (m.data.length && (m.saldo.length || m.deb.length || m.cred.length || m.valor.length)) { mapa = m; i0 = i + 1; }
    }
    if (!mapa) throw new Error('Não encontrei o cabeçalho. A planilha precisa de uma coluna de data e outra de valor, débito/crédito ou saldo.');
    const col = (r, k) => mapa[k].length ? r[mapa[k][0]] ?? null : null, brutas = []; let ini = null;
    for (const r of tab.slice(i0)) {
      if (!r) continue;
      const desc = limpa(mapa.desc.map(j => r[j]).filter(x => x !== null && x !== undefined && x !== '').join(' ')), data = dataFlex(col(r, 'data')), saldo = numFlex(col(r, 'saldo'));
      if (/^saldo (anterior|inicial)/.test(semAcento(desc)) || (!data && /saldo (anterior|inicial)/.test(semAcento(desc)))) { ini = saldo; continue; }
      if (!data) continue;
      const b = { data, descricao: desc || '(sem descrição)', saldo }, val = numFlex(col(r, 'valor'));
      if (mapa.deb.length || mapa.cred.length) b.assinado = Math.abs(numFlex(col(r, 'cred')) || 0) - Math.abs(numFlex(col(r, 'deb')) || 0);
      else if (val !== null) { b.candidatos = [val]; if (val < 0) b.assinado = val; }
      brutas.push(b);
    }
    if (!brutas.length) throw new Error('A planilha não tem linhas de movimento com data.');
    const texto = tab.slice(0, 60).flat().filter(x => x !== null && x !== undefined).join(' ');
    return ordenar({ formato: /continental/i.test(texto) ? 'Banco Continental (planilha)' : 'Planilha', moeda: detectarMoeda(texto), ...montar(brutas, ini) });
  }

  // Divergência só no último dia é normal (extrato emitido no meio do dia). Antes disso, é leitura errada: bloqueia.
  function verificar(e) {
    const dias = Object.keys(e.saldos).sort(), div = [];
    for (let i = 1; i < dias.length; i++) {
      const mov = e.linhas.filter(l => l.data > dias[i - 1] && l.data <= dias[i]).reduce((s, l) => s + l.valor, 0);
      if (e.saldos[dias[i - 1]] + mov !== e.saldos[dias[i]]) div.push(dias[i]);
    }
    return { dias: Math.max(0, dias.length - 1), divergencias: div, bloqueia: div.length > 1 || (div.length === 1 && div[0] !== dias[dias.length - 1]) };
  }

  // Mesma linha = mesma chave, em qualquer reimportação. "ordem" separa duas linhas idênticas no mesmo dia.
  function comChaves(e) {
    const n = {};
    return e.linhas.map(l => { const b = `${l.data}|${l.valor}|${limpa(semAcento(l.descricao))}`; n[b] = (n[b] || 0) + 1; return { ...l, chave: `${b}|${n[b]}` }; });
  }
  const assunto = d => limpa(semAcento(d).replace(/\d{2}\/\d{2}/g, ' ').replace(/[\d.\-/]+/g, ' '));

  // ── arquivos (só no navegador)
  const script = src => new Promise((ok, erro) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => erro(new Error('Sem internet para carregar o leitor de arquivos.')); document.head.appendChild(s); });
  const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/';
  async function textoPDF(buf) {
    if (!raiz.pdfjsLib) await script(CDN + 'pdf.js/3.11.174/pdf.min.js');
    raiz.pdfjsLib.GlobalWorkerOptions.workerSrc = CDN + 'pdf.js/3.11.174/pdf.worker.min.js';
    let doc;
    try { doc = await raiz.pdfjsLib.getDocument({ data: buf }).promise; }
    catch (e) { throw new Error(e.name === 'PasswordException' ? 'O PDF está protegido por senha. Baixe o extrato sem senha.' : 'Não consegui abrir o PDF.'); }
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const itens = (await (await doc.getPage(p)).getTextContent()).items.filter(i => i.str.trim()).map(i => ({ t: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || 8 }));
      itens.sort((a, b) => b.y - a.y || a.x - b.x);
      const linhas = [];
      for (const i of itens) { const u = linhas[linhas.length - 1]; if (u && Math.abs(u.y - i.y) < Math.max(2, i.h * 0.4)) u.itens.push(i); else linhas.push({ y: i.y, itens: [i] }); }
      for (const l of linhas) {
        l.itens.sort((a, b) => a.x - b.x);
        let s = '', fim = null;
        for (const i of l.itens) { s += (fim !== null && i.x - fim > i.h * 0.15 ? ' ' : '') + i.t; fim = i.x + i.w; }
        out.push(s.replace(/\u00a0/g, ' '));
      }
    }
    return out.join('\n');
  }
  async function lerArquivo(arq) {
    if (arq.size > 10 * 1024 * 1024) throw new Error('Arquivo maior que 10 MB.');
    const buf = await arq.arrayBuffer(), b = new Uint8Array(buf.slice(0, 4));
    if (b[0] === 0x25 && b[1] === 0x50) return lerTexto(await textoPDF(buf));
    const excel = (b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf);
    if (!excel && !/\.(csv|txt)$/i.test(arq.name)) throw new Error('Envie o extrato em PDF, Excel ou CSV.');
    if (!excel) {
      let t; try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { t = new TextDecoder('latin1').decode(buf); }
      return lerPlanilha(csv(t));
    }
    if (!raiz.XLSX) await script(CDN + 'xlsx/0.18.5/xlsx.full.min.js');
    const wb = raiz.XLSX.read(buf, { cellDates: true }), abas = wb.SheetNames.map(n => raiz.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }));
    return lerPlanilha(abas.sort((x, y) => y.length - x.length)[0]);
  }
  function csv(t) {
    const am = t.slice(0, 4096), sep = [';', ',', '\t', '|'].sort((a, b) => am.split(b).length - am.split(a).length)[0];
    return t.replace(/^\ufeff/, '').split(/\r?\n/).map(l => { const o = []; let c = '', q = false;
      for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { o.push(c); c = ''; } else c += ch; } o.push(c); return o; });
  }

  const api = { lerArquivo, lerTexto, lerPlanilha, csv, verificar, comChaves, assunto, numFlex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.FinExtrato = api;
})(typeof window !== 'undefined' ? window : globalThis);
