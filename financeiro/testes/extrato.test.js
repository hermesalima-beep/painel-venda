// node --test financeiro/testes   (extratos fictícios)
const { test } = require('node:test'), a = require('node:assert'), E = require('../extrato.js');
const CC = `extrato conta / lançamentos
13/10/2026 PIX TRANSF CLIENTE C12/10 300,00
13/10/2026 PIX TRANSF CLIENTE C12/10 300,00
13/10/2026 DA TELEFONE 15358 -194,82
13/10/2026 PIX TRANSF X 13/10 -500,00
13/10/2026 SALDO DO DIA 6.473,41
09/10/2026 PIX TRANSF CLIENTE B09/10 936,00
09/10/2026 SALDO DO DIA 6.568,23
30/09/2026 PIX TRANSF CLIENTE X30/09 51,45
30/09/2026 SALDO DO DIA 5.632,23
29/09/2026 SALDO DO DIA 5.580,78`;
const PP = `Extrato da Poupança Multidata
20/10/2026
tbi 5245 R$ 1.000,00
Saldo do dia R$ 17.424,07
01/10/2026
remuner basica R$ 12,36
Saldo do dia R$ 16.424,07
24/09/2026
Saldo do dia R$ 16.411,71
Aniversários
Valor R$ 7.363,37`;
const CO = `BANCO CONTINENTAL S.A.E.C.A.
Cuenta: 0000000 Moneda: GS
Fecha Concepto Debito Credito Saldo
Saldo anterior 46.725.573
06/10/2026 DEPOSITO EFECTIVO VENTAS 1.500.000 48.225.573
07/10/2026 COMISION MANTENIMIENTO 25.000 48.200.573
07/10/2026 TRANSF. RECIBIDA DINELCO 3.250.000 51.450.573
08/10/2026 PAGO PROVEEDOR 2.000.000 0 49.450.573
REF. MERCADERIA
Total debitos 2.025.000`;
const vals = e => e.linhas.map(l => l.valor / 100);
test('números', () => { for (const [t, v] of [['1.500.000', 1500000], ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['(25.000)', -25000], ['25.000-', -25000], ['Gs. 450', 450]]) a.equal(E.numFlex(t), Math.round(v * 100)); a.equal(E.numFlex('REF'), null); });
test('Itaú CC', () => { const e = E.lerTexto(CC), v = E.verificar(e); a.equal(e.linhas.length, 6); a.equal(e.linhas[0].descricao, 'PIX TRANSF CLIENTE X30/09'); a.deepEqual([v.dias, v.divergencias, v.bloqueia], [3, [], false]); });
test('saldo quebrado no meio bloqueia; no fim avisa', () => {
  a.ok(E.verificar(E.lerTexto(CC.replace('6.568,23', '6.999,99'))).bloqueia);
  const v = E.verificar(E.lerTexto(CC.replace('6.473,41', '6.474,84'))); a.ok(v.divergencias.length && !v.bloqueia); });
test('poupança', () => { const e = E.lerTexto(PP); a.deepEqual(vals(e), [12.36, 1000]); a.deepEqual(E.verificar(e).divergencias, []); });
test('Continental: sinal pelo saldo', () => { const e = E.lerTexto(CO); a.equal(e.moeda, 'PYG'); a.deepEqual(vals(e), [1500000, -25000, 3250000, -2000000]); a.equal(e.linhas[3].descricao, 'PAGO PROVEEDOR REF. MERCADERIA'); a.deepEqual(E.verificar(e).divergencias, []); });
test('Continental decrescente e valor que não bate', () => {
  const l = CO.split('\n'), m = l.filter(x => /^\d/.test(x)); a.deepEqual(vals(E.lerTexto([...l.slice(0, 4), ...m.reverse()].join('\n'))), [1500000, -25000, 3250000, -2000000]);
  a.ok(E.verificar(E.lerTexto(CO.replace('MANTENIMIENTO 25.000', 'MANTENIMIENTO 26.000'))).bloqueia); });
test('planilha com débito e crédito', () => { const e = E.lerPlanilha([['Banco Continental'], [], ['Fecha', 'Descripción', 'Débito', 'Crédito', 'Saldo'], [null, 'Saldo anterior', null, null, 46725573], [new Date(2026, 9, 6), 'DEPOSITO', null, 1500000, 48225573], [new Date(2026, 9, 7), 'COMISION', 25000, null, 48200573]]);
  a.deepEqual(vals(e), [1500000, -25000]); a.deepEqual(E.verificar(e).divergencias, []); });
test('CSV sem sinal usa o saldo', () => { const e = E.lerPlanilha(E.csv('Fecha;Concepto;Importe;Saldo\n06/10/2026;DEPOSITO;1.500.000;48.225.573\n07/10/2026;COMISION;25.000;48.200.573\n')); a.deepEqual(vals(e), [-25000]); a.ok(e.avisos.length); });
test('chaves distinguem linhas idênticas', () => a.equal(new Set(E.comChaves(E.lerTexto(CC)).map(l => l.chave)).size, 6));
