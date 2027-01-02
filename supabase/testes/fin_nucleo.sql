-- Roda numa base de teste, dentro de uma transação desfeita no fim.
begin;
load 'safeupdate';  -- a API do Supabase recusa UPDATE/DELETE sem WHERE
select set_config('t.uid','00000000-0000-0000-0000-000000000001',true);
create function pg_temp.igual(o text, a anyelement, b anyelement) returns void language plpgsql as $$ begin
  if a is distinct from b then raise exception 'FALHOU %: % <> %', o, a, b; end if; raise notice 'ok %', o; end $$;
create function pg_temp.falha(o text, q text, trecho text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then
    if position(trecho in sqlerrm) = 0 then raise exception 'FALHOU %: erro inesperado %', o, sqlerrm; end if; raise notice 'ok %', o; return; end;
  raise exception 'FALHOU %: não deu erro', o; end $$;
create function pg_temp.saldo(c int) returns numeric language sql as $$ select (x->>'saldo')::numeric from jsonb_array_elements(public.fin_painel()->'contas') x where (x->>'id')::int = c $$;

insert into fin_pdv_movimento (id_movimento,dt,tipo,valor,id_moeda,moeda,id_forma,forma,id_venda,cd_venda,venda_cancelada,origem,dados) values
 (1,'2026-12-10','E',100,3,'REAL(IS)',1,'EFECTIVO',1,1,false,'VENDA','{}'),
 (2,'2026-12-10','S',30,3,'REAL(IS)',1,'EFECTIVO',1,1,false,'VENDA','{}'),
 (3,'2026-12-11','E',50,3,'REAL(IS)',21,'PIX',2,2,false,'VENDA','{}'),
 (4,'2026-12-11','E',200000,1,'GUARANI(ES)',21,'PIX',3,3,false,'VENDA','{}'),
 (5,'2026-12-11','E',300000,1,'GUARANI(ES)',2,'TARJETAS',4,4,false,'VENDA','{}'),
 (6,'2026-12-11','E',10000,1,'GUARANI(ES)',4,'QR',5,5,false,'VENDA','{}'),
 (7,'2026-12-11','E',70000,1,'GUARANI(ES)',10,'NOTA DE CREDITO',6,6,false,'VENDA','{}'),
 (8,'2026-12-11','E',100,2,'DOLAR(ES)',1,'EFECTIVO',7,7,false,'VENDA','{}'),
 (9,'2026-12-11','E',999,3,'REAL(IS)',1,'EFECTIVO',8,8,true,'VENDA','{}'),
 (10,'2026-12-11','E',260,3,'REAL(IS)',1,'EFECTIVO',null,null,false,'ENTRADA','{}'),
 (11,'2026-12-09','E',500,3,'REAL(IS)',1,'EFECTIVO',9,9,false,'VENDA','{}'),
 (12,'2026-12-12','E',40000,1,'GUARANI(ES)',1,'EFECTIVO',10,10,false,'VENDA','{}');
insert into fin_pdv_bruto(tabela,id,dados) values ('retirada','50','{"DT_RETIRADA":"2026-12-14 18:14:55","VL_RETIRADA_REAL":12,"VL_RETIRADA_GUARANI":0,"VL_RETIRADA_DOLAR":0,"OBSERVACAO":"X","BO_CANCELADO":false}');

select public.fin_abertura('{"data":"2026-12-10","pyg":1000,"usd":5,"saldos":[{"conta_id":1,"valor":5000},{"conta_id":2,"valor":1000},{"conta_id":3,"valor":1000000},{"conta_id":4,"valor":20000},{"conta_id":5,"valor":500000},{"conta_id":6,"valor":100}],
 "retiradas":[{"data":"2026-10-20","valor_brl":-300,"socio_id":1,"descricao":"ESTORNO"},{"data":"2026-12-10","valor_brl":2000,"socio_id":2,"conta_id":4,"descricao":"RETIRADA DE LUCRO"}]}');
select pg_temp.igual('vendas não mexem no saldo: Itaú', pg_temp.saldo(1), 5000.00);
select pg_temp.igual('vendas não mexem no saldo: cofre real', pg_temp.saldo(4), 18000.00);
select pg_temp.igual('dólar em dinheiro fica sem conta', (select count(*) from fin_priv.pdv_dia where moeda='USD' and conta_id is null), 1::bigint);
select fin_salvar_regra(1,'USD',6);
select pg_temp.igual('a aprovar por conta', (select string_agg((x->>'id')||'='||(x->>'a_confirmar')::numeric::int, ',' order by (x->>'id')::int) from jsonb_array_elements(fin_painel()->'contas') x where x->>'tipo' <> 'CAIXA'), '1=50,2=0,3=510000,4=70,5=40000,6=100');
create function pg_temp.cx(m text) returns int language sql as $$ select id from fin_conta where tipo='CAIXA' and moeda=m $$;
select pg_temp.falha('contar antes de aprovar', $$select fin_conferir(4,'2026-12-20',18070,null)$$, 'aprove as vendas');
select pg_temp.falha('valor negativo', $$select fin_aprovar_dia('{"dia":"2026-12-10","contas":[{"conta_id":4,"valor":-1}]}')$$, 'quanto entrou');
select fin_informar_caixa(jsonb_build_object('data','2026-12-10','contas',jsonb_build_array(jsonb_build_object('conta_id',pg_temp.cx('BRL'),'valor',260.05))));
select pg_temp.igual('caixa do dia vira saldo', pg_temp.saldo(pg_temp.cx('BRL')), 260.05);
select fin_aprovar_dia('{"dia":"2026-12-10","contas":[{"conta_id":4,"valor":60}]}');
select pg_temp.igual('lançou menos: cofre', pg_temp.saldo(4), 18060.00);
select pg_temp.igual('lançou menos: sobra no caixa', pg_temp.saldo(pg_temp.cx('BRL')), 270.05);
select fin_informar_caixa(jsonb_build_object('data','2026-12-11','contas',jsonb_build_array(jsonb_build_object('conta_id',pg_temp.cx('BRL'),'valor',275))));
select fin_aprovar_dia('{"dia":"2026-12-10","contas":[{"conta_id":4,"valor":90}]}');
select pg_temp.igual('alterar substitui o valor', pg_temp.saldo(4), 18090.00);
select pg_temp.igual('lançou mais: caixa cai no dia', fin_priv.saldo(pg_temp.cx('BRL'),'2026-12-10'), 240.05);
select pg_temp.igual('caixa informado no dia seguinte não muda', pg_temp.saldo(pg_temp.cx('BRL')), 275.00);
select pg_temp.igual('esperado x informado', (select (x->>'inicio')::numeric-(x->>'esperado')::numeric from jsonb_array_elements(fin_caixa()) x where x->>'dia'='2026-12-11' and x->>'moeda'='BRL'), 34.95);
select pg_temp.igual('extrato do caixa fecha', (select (e->'linhas'->-1->>'saldo')::numeric from fin_extrato(pg_temp.cx('BRL'),'2026-12-10','2026-12-28') e), 275.00);
select fin_aprovar_dia('{"dia":"2026-12-11","contas":[{"conta_id":1,"valor":45}]}');
select pg_temp.igual('banco: diferença não vai ao caixa', pg_temp.saldo(pg_temp.cx('BRL')), 275.00);
select pg_temp.falha('entrada de vendas não se cancela avulsa', $$select fin_cancelar((select max(id) from fin_lancamento where origem='VENDAS' and not cancelado),'teste')$$, 'Vendas PDV');
select pg_temp.falha('abertura travada com vendas aprovadas', $$select fin_abertura('{"data":"2026-12-10","saldos":[]}')$$, 'vendas confirmadas');
select pg_temp.falha('regra não aponta para o caixa', format('select fin_salvar_regra(1,%L,%s)','USD',pg_temp.cx('USD')), 'mesma moeda');
-- abertura do PDV entra sozinha e substitui o saldo, sem somar
insert into fin_pdv_bruto(tabela,id,dados) values
 ('caixa','901','{"DT_ABERTURA":"2026-12-13 08:00:00","DT_FECHAMENTO":"2026-12-13 18:00:00","STATUS_CAIXA":"FE"}'),
 ('caixa','902','{"DT_ABERTURA":"2026-12-13 19:00:00","DT_FECHAMENTO":"2026-12-13 19:00:00","STATUS_CAIXA":"AB"}'),
 ('entrada','901','{"ID_CAIXA_CHICA":901,"ID_MOEDA":3,"VL_ENTRADA":300,"OBSERVACAO":"APERTURADA CAJA CHICA: 901"}'),
 ('entrada','902','{"ID_CAIXA_CHICA":902,"ID_MOEDA":3,"VL_ENTRADA":352.05,"OBSERVACAO":"APERTURADA CAJA CHICA: 902"}'),
 ('entrada','903','{"ID_CAIXA_CHICA":902,"ID_MOEDA":3,"VL_ENTRADA":5,"OBSERVACAO":"TROCO"}');
select pg_temp.igual('PDV abre o caixa sozinho', fin_priv.saldo(pg_temp.cx('BRL'),'2026-12-13'), 300.00);
select pg_temp.igual('dia seguinte substitui, não soma', fin_priv.saldo(pg_temp.cx('BRL'),'2026-12-14'), 352.05);
select fin_informar_caixa(jsonb_build_object('data','2026-12-14','contas',jsonb_build_array(jsonb_build_object('conta_id',pg_temp.cx('BRL'),'valor',350))));
select pg_temp.igual('correção vale mais que o PDV', pg_temp.saldo(pg_temp.cx('BRL')), 350.00);
select pg_temp.igual('esperado é o dia anterior', (select (x->>'esperado')::numeric from jsonb_array_elements(fin_caixa()) x where x->>'dia'='2026-12-14' and x->>'moeda'='BRL'), 300.00);
select pg_temp.igual('extrato com aberturas fecha', (select (e->'linhas'->-1->>'saldo')::numeric - (e->>'final')::numeric from fin_extrato(pg_temp.cx('BRL'),'2026-12-10','2026-12-28') e), 0.00);
select fin_informar_caixa(jsonb_build_object('data','2026-12-14','contas',jsonb_build_array(jsonb_build_object('conta_id',pg_temp.cx('BRL'),'valor',null))));
select pg_temp.igual('apagar a correção volta ao PDV', pg_temp.saldo(pg_temp.cx('BRL')), 352.05);
delete from fin_pdv_bruto where id in ('901','902','903') and tabela in ('caixa','entrada');
-- destino com data de início (neste ponto o pix em real de 11/12 está aprovado na conta 1)
select pg_temp.falha('regra não muda dia aprovado', $$select fin_salvar_regra((select id_forma from fin_priv.pdv_dia where conta_id=1 limit 1),'BRL',2,'2026-12-11')$$, 'já foram aprovadas');
insert into fin_pdv_movimento(id_movimento,dt,tipo,valor,id_moeda,moeda,id_forma,forma,id_venda,cd_venda,venda_cancelada,origem,dados)
  select 990001,'2026-12-15','E',77,3,'REAL(IS)',id_forma,forma,990001,990001,false,'VENDA','{}' from fin_priv.pdv_dia where conta_id=1 limit 1;
select fin_salvar_regra((select id_forma from fin_priv.pdv_dia where conta_id=1 limit 1),'BRL',2,'2026-12-12');
select pg_temp.igual('antes da data fica na conta antiga', (select sum(valor) from fin_priv.pdv_dia where conta_id=1), 50.00);
select pg_temp.igual('da data em diante vai para a nova', (select sum(valor) from fin_priv.pdv_dia where conta_id=2), 77.00);
delete from fin_regra_pdv where conta_id=2; delete from fin_pdv_movimento where id_movimento=990001;
select fin_desfazer_confirmacao(id,'teste') from fin_confirmacao where not desfeita;
select pg_temp.igual('desfazer tira do saldo e do caixa', pg_temp.saldo(1) + pg_temp.saldo(4) + pg_temp.saldo(pg_temp.cx('BRL')), 23275.00);
delete from fin_confirmacao where desfeita; delete from fin_lancamento where origem='VENDAS';
select fin_aprovar_dia('{"dia":"2026-12-10","contas":[{"conta_id":4,"valor":70}]}'), fin_aprovar_dia('{"dia":"2026-12-12","contas":[{"conta_id":5,"valor":40000}]}');
select pg_temp.igual('aprova três contas', fin_aprovar_dia('{"dia":"2026-12-11","contas":[{"conta_id":1,"valor":50},{"conta_id":3,"valor":510000},{"conta_id":6,"valor":100}]}'), 3);
select pg_temp.igual('cofre real aprovado', pg_temp.saldo(4), 18070.00);
select pg_temp.igual('total de abertura em R$', (select round(sum(fin_priv.brl(saldo_inicial, moeda, '2026-12-10')),2) from fin_conta), 28000.00);
select pg_temp.igual('retirada do caixa aparece', jsonb_array_length(fin_painel()->'pdv_retiradas'), 1);
select fin_lancar('{"tipo":"SAIDA","data":"2026-12-14","conta_id":4,"valor":12,"categoria_id":15,"documento":"PDV-RET-50-BRL"}');
select pg_temp.igual('retirada lançada some', jsonb_array_length(fin_painel()->'pdv_retiradas'), 0);
select pg_temp.igual('regra manda dólar ao cofre', pg_temp.saldo(6), 200.00);
select pg_temp.falha('conta de outra moeda', $$select fin_salvar_regra(1,'USD',4)$$, 'mesma moeda');
select pg_temp.falha('cofre negativo', $$select fin_lancar('{"tipo":"SAIDA","data":"2026-12-15","conta_id":4,"valor":99999,"categoria_id":15}')$$, 'Saldo insuficiente');
select pg_temp.falha('data futura', $$select fin_lancar('{"tipo":"SAIDA","data":"2099-01-01","conta_id":4,"valor":1,"categoria_id":15}')$$, 'futura');
select pg_temp.falha('antes da abertura', $$select fin_lancar('{"tipo":"SAIDA","data":"2026-12-01","conta_id":4,"valor":1,"categoria_id":15}')$$, 'começa em');
select pg_temp.falha('guarani com centavos', $$select fin_lancar('{"tipo":"SAIDA","data":"2026-12-15","conta_id":5,"valor":1.5,"categoria_id":15}')$$, 'casas demais');
select pg_temp.falha('câmbio sem destino', $$select fin_transferir('{"data":"2026-12-15","origem_id":4,"destino_id":5,"valor_origem":100}')$$, 'quanto entrou');
select fin_transferir('{"data":"2026-12-15","origem_id":4,"destino_id":5,"valor_origem":100,"valor_destino":120000}');
select pg_temp.igual('câmbio origem', pg_temp.saldo(4), 17958.00);
select pg_temp.igual('câmbio destino', pg_temp.saldo(5), 660000.00);
select fin_lancar('{"tipo":"RETIRADA","data":"2026-12-15","conta_id":5,"valor":100000,"socio_id":1}');
select pg_temp.igual('retirada em guarani vira R$', (select valor_brl from fin_lancamento where conta_id=5 and tipo='RETIRADA'), 100.00);
select pg_temp.igual('retiradas no ano por sócio', (select (x->>'brl')::numeric from jsonb_array_elements(fin_painel('2026-12-28')->'retiradas_ano') x where x->>'id'='1'), -200.00);
select fin_cancelar((select id from fin_lancamento where tipo='TRANSF_SAIDA'), 'teste');
select pg_temp.igual('cancelar desfaz os dois lados', (select count(*) from fin_lancamento where cancelado), 2::bigint);
-- extrato
select pg_temp.igual('importa 3 linhas', fin_importar('{"conta_id":1,"arquivo":"e.pdf","linhas":[{"data":"2026-12-12","valor":-80,"descricao":"BOLETO LUZ","chave":"a"},{"data":"2026-12-12","valor":50,"descricao":"PIX RECEBIDO","chave":"b"},{"data":"2026-12-13","valor":-200,"descricao":"PIX X","chave":"c"}]}')->>'importadas', '3');
select pg_temp.igual('descrição inteira', (select descricao from fin_lancamento where chave_extrato='a'), 'BOLETO LUZ');
select pg_temp.falha('não importa de novo', $$select fin_importar('{"conta_id":1,"arquivo":"e.pdf","linhas":[{"data":"2026-12-12","valor":-80,"descricao":"BOLETO LUZ","chave":"a"}]}')$$, 'Nenhuma linha nova');
select fin_validar(jsonb_build_object('id',(select id from fin_lancamento where chave_extrato='b'),'acao','JA_NO_PDV'));
select fin_validar(jsonb_build_object('id',(select id from fin_lancamento where chave_extrato='a'),'acao','CONFIRMAR','categoria_id',9));
select fin_validar(jsonb_build_object('id',(select id from fin_lancamento where chave_extrato='c'),'acao','TRANSFERENCIA','conta_id',4));
select pg_temp.igual('Itaú após extrato', pg_temp.saldo(1), 4770.00);
select pg_temp.igual('contrapartida no cofre', pg_temp.saldo(4), 18258.00);
select fin_reabrir((select id from fin_lancamento where chave_extrato='c'));
select pg_temp.igual('reabrir desfaz contrapartida', pg_temp.saldo(4), 18058.00);
-- fechamento
select fin_fechar('{"data":"2026-12-20","observacao":"mês","contas":[{"conta_id":4,"contado":18060}]}');
select pg_temp.igual('fechado = contado', pg_temp.saldo(4), 18060.00);
update fin_pdv_movimento set valor = 150 where id_movimento = 1;
select pg_temp.igual('PDV mudado antes do fechamento não altera contado', pg_temp.saldo(4), 18060.00);
select pg_temp.igual('extrato termina no saldo', (fin_extrato(4,'2026-12-10','2026-12-28')->>'final')::numeric, 18060.00);
select pg_temp.falha('período fechado', $$select fin_lancar('{"tipo":"SAIDA","data":"2026-12-15","conta_id":4,"valor":1,"categoria_id":15}')$$, 'fechada por contagem');
select pg_temp.falha('refazer abertura com fechamento', $$select fin_abertura('{"data":"2026-12-10","saldos":[]}')$$, 'fechamento');
select fin_desfazer_fechamento((select max(id) from fin_fechamento), 'teste');
select pg_temp.igual('desfazer volta ao calculado', pg_temp.saldo(4), 18058.00);
select pg_temp.igual('venda alterada depois aparece no controle', (select (x->>'pdv_agora')::numeric-(x->>'valor_pdv')::numeric from jsonb_array_elements(fin_vendas()->'confirmacoes') x where x->>'conta_id'='4'), 50.00);
select pg_temp.igual('extrato soma igual ao saldo', (select (e->'linhas'->-1->>'saldo')::numeric from fin_extrato(4,'2026-12-10','2026-12-28') e), 18058.00);
select fin_movimentos('2026-12-01','2026-12-28'), fin_pendentes(), fin_retiradas(), fin_fechamentos(), fin_pdv_detalhe('2026-12-10',1,'BRL'), fin_cancelados('2026-12-01','2026-12-28'), fin_chaves_extrato(1), fin_caixa() \g /dev/null
-- acesso
set local role authenticated;
select pg_temp.falha('tabela fechada na API', 'select * from public.fin_lancamento', 'permission denied');
select set_config('t.uid','00000000-0000-0000-0000-000000000002',true);
select pg_temp.falha('viewer não vê', 'select public.fin_painel()', 'permissão');
set local role anon;
select pg_temp.falha('sem login não chama', 'select public.fin_painel()', 'permission denied');
rollback;
