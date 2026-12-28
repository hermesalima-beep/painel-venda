-- Vendas do PDV deixam de mexer nos saldos. Viram um controle paralelo por conta;
-- só entram no saldo quando alguém confirma o valor (normalmente no fim do mês).
-- Também corrige os UPDATE sem WHERE, que o Supabase recusa em chamadas da API (safeupdate).

alter table public.fin_lancamento drop constraint fin_lancamento_origem_check;
alter table public.fin_lancamento add constraint fin_lancamento_origem_check check (origem in ('MANUAL','EXTRATO','LEGADO','VENDAS'));

create table public.fin_confirmacao (
  id bigint generated always as identity primary key,
  conta_id int not null references public.fin_conta,
  de date not null, ate date not null,                     -- dias de venda cobertos, sempre dentro de um mês
  valor_pdv numeric(18,2) not null,                        -- o que o PDV dizia na hora
  valor_confirmado numeric(18,2) not null check (valor_confirmado >= 0),
  lancamento_id bigint references public.fin_lancamento,   -- null quando o valor confirmado foi zero
  observacao text,
  desfeita boolean not null default false, desfeita_em timestamptz, motivo_desfeita text,
  criado_em timestamptz not null default now(), criado_por uuid default auth.uid(),
  check (de <= ate)
);
create index fin_confirmacao_conta on public.fin_confirmacao (conta_id, ate) where not desfeita;
alter table public.fin_confirmacao enable row level security;
revoke all on public.fin_confirmacao from anon, authenticated;

create or replace view fin_priv.mov as
  select l.id::text id, l.data, l.tipo, l.conta_id, l.moeda, l.valor::numeric valor, l.valor_brl::numeric valor_brl, l.socio_id, l.categoria_id, l.descricao, l.documento,
         l.motivo, l.transferencia_id, l.status, l.origem, l.descricao_banco, l.criado_em, 1 ordem
    from public.fin_lancamento l where l.afeta_saldo and not l.cancelado;

-- Dias de venda ainda não cobertos por confirmação
create view fin_priv.pdv_aberto as
  select p.* from fin_priv.pdv_dia p
   where p.conta_id is not null
     and not exists (select 1 from public.fin_confirmacao k where k.conta_id = p.conta_id and not k.desfeita and p.dia between k.de and k.ate);

create function fin_priv.a_confirmar(p_conta int, p_ate date) returns numeric language sql stable set search_path = public, pg_temp as $$
  select coalesce(sum(valor),0) from fin_priv.pdv_aberto where conta_id = p_conta and dia <= p_ate $$;

-- O dinheiro das vendas ainda não confirmadas já está no cofre de verdade: conta para o limite, não para o saldo.
create or replace function fin_priv.exigir_saldo(p_conta int, d date, delta numeric) returns void language plpgsql stable set search_path = public, pg_temp as $$
declare c fin_conta; menor numeric; pdv numeric;
begin
  select * into c from fin_conta where id = p_conta;
  if delta >= 0 or c.tipo <> 'COFRE' then return; end if;
  menor := least(fin_priv.saldo(p_conta, d), fin_priv.saldo(p_conta, greatest(d, fin_priv.hoje())));
  pdv := greatest(fin_priv.a_confirmar(p_conta, fin_priv.hoje()), 0);
  if menor + pdv + delta < 0 then
    perform fin_priv.erro(format('Saldo insuficiente em "%s": tem %s, mais %s de vendas a confirmar, e o movimento é de %s. Confira a contagem antes de lançar.', c.nome, menor, pdv, -delta));
  end if;
end $$;

-- Contar antes de confirmar as vendas somaria o mesmo dinheiro duas vezes.
create or replace function fin_priv.contar(p_conta int, d date, contado numeric, obs text, p_fech bigint) returns void language plpgsql set search_path = public, pg_temp as $$
declare c fin_conta; sis numeric; dif numeric; aj bigint;
begin
  c := fin_priv.validar_mov(p_conta, d);
  if contado is null then perform fin_priv.erro(format('Informe o valor contado em "%s".', c.nome)); end if;
  if fin_priv.a_confirmar(p_conta, d) <> 0 then
    perform fin_priv.erro(format('Antes de contar "%s", confirme as vendas do PDV até %s. Sem isso, o mesmo dinheiro entraria duas vezes.', c.nome, fin_priv.dt(d)));
  end if;
  contado := fin_priv.arred(contado, c.moeda);
  if c.tipo = 'COFRE' and contado < 0 then perform fin_priv.erro('Cofre não pode ser negativo.'); end if;
  sis := fin_priv.saldo(p_conta, d); dif := contado - sis;
  if dif <> 0 then
    insert into fin_lancamento (data, tipo, conta_id, moeda, valor, descricao, motivo)
    values (d, 'AJUSTE', p_conta, c.moeda, dif, 'Ajuste por contagem (' || case when dif > 0 then 'para mais' else 'para menos' end || ')', obs) returning id into aj;
  end if;
  insert into fin_conferencia (conta_id, data, saldo_sistema, saldo_contado, diferenca, ajuste_id, observacao, fechamento_id)
  values (p_conta, d, sis, contado, dif, aj, obs, p_fech);
end $$;

-- j: {ate, observacao, contas:[{conta_id, valor}]}. Cobre do primeiro dia do mês (ou do seguinte à última confirmação) até "ate".
create function public.fin_confirmar_vendas(j jsonb) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; c fin_conta; d date := (j->>'ate')::date; de0 date; v numeric; p numeric; lid bigint; n int := 0; o text := nullif(trim(j->>'observacao'),'');
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  if jsonb_array_length(coalesce(j->'contas','[]')) = 0 then perform fin_priv.erro('Escolha pelo menos uma conta.'); end if;
  for r in select * from jsonb_array_elements(j->'contas') loop
    c := fin_priv.validar_mov((r->>'conta_id')::int, d);
    select greatest(date_trunc('month', d)::date, (select pdv_desde from fin_config where id = 1), max(k.ate) + 1) into de0
      from fin_confirmacao k where k.conta_id = c.id and not k.desfeita;
    if de0 > d then perform fin_priv.erro(format('As vendas de "%s" até %s já foram confirmadas.', c.nome, fin_priv.dt(d))); end if;
    if exists (select 1 from fin_priv.pdv_aberto where conta_id = c.id and dia < de0) then
      perform fin_priv.erro(format('Confirme primeiro o mês anterior de "%s".', c.nome));
    end if;
    begin v := (r->>'valor')::numeric; exception when others then v := null; end;
    if v is null or v < 0 or v > 1e13 then perform fin_priv.erro(format('Informe quanto entrou em "%s" (pode ser zero).', c.nome)); end if;
    if v <> fin_priv.arred(v, c.moeda) then perform fin_priv.erro('Valor com casas demais para a moeda da conta.'); end if;
    select coalesce(sum(valor),0) into p from fin_priv.pdv_dia where conta_id = c.id and dia between de0 and d;
    lid := null;
    if v > 0 then
      insert into fin_lancamento (data, tipo, conta_id, moeda, valor, descricao, motivo, origem)
      values (d, 'ENTRADA', c.id, c.moeda, v, format('Vendas confirmadas de %s a %s', to_char(de0,'DD/MM'), fin_priv.dt(d)), o, 'VENDAS') returning id into lid;
    end if;
    insert into fin_confirmacao (conta_id, de, ate, valor_pdv, valor_confirmado, lancamento_id, observacao) values (c.id, de0, d, p, v, lid, o);
    n := n + 1;
  end loop;
  return n;
end $$;

create function public.fin_desfazer_confirmacao(p_id bigint, p_motivo text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare k fin_confirmacao;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  select * into k from fin_confirmacao where id = p_id;
  if k.id is null or k.desfeita then perform fin_priv.erro('Confirmação não encontrada ou já desfeita.'); end if;
  if length(trim(coalesce(p_motivo,''))) < 3 then perform fin_priv.erro('Escreva o motivo.'); end if;
  if exists (select 1 from fin_confirmacao x where x.conta_id = k.conta_id and not x.desfeita and x.ate > k.ate) then perform fin_priv.erro('Desfaça primeiro a confirmação mais recente desta conta.'); end if;
  if k.ate <= fin_priv.fechado_ate(k.conta_id) then perform fin_priv.erro('O período já foi fechado por contagem. Desfaça o fechamento antes.'); end if;
  if exists (select 1 from fin_conferencia q join fin_lancamento a on a.id = q.ajuste_id where q.conta_id = k.conta_id and q.data >= k.ate and not a.cancelado) then
    perform fin_priv.erro('Há uma contagem com ajuste depois desta confirmação. Cancele o ajuste antes.');
  end if;
  update fin_confirmacao set desfeita = true, desfeita_em = now(), motivo_desfeita = left(trim(p_motivo),200) where id = p_id;
  if k.lancamento_id is not null then
    perform fin_priv.exigir_saldo(k.conta_id, k.ate, -k.valor_confirmado);
    update fin_lancamento set cancelado = true, cancelado_em = now(), cancelado_por = auth.uid(), motivo_cancelamento = left('Confirmação desfeita: ' || trim(p_motivo),200) where id = k.lancamento_id;
  end if;
end $$;

-- Controle paralelo: vendas do PDV por mês, conta e forma, com o que já foi confirmado
create function public.fin_vendas() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(false);
  return jsonb_build_object(
    'linhas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.mes desc, x.conta_id nulls last, x.valor desc),'[]') from (
      select date_trunc('month', p.dia)::date mes, p.conta_id, p.id_forma, p.forma, p.moeda, fin_priv.nao_dinheiro(p.forma) nao_dinheiro, sum(p.valor) valor, sum(p.vendas) vendas,
             coalesce(sum(p.valor) filter (where not exists (select 1 from fin_confirmacao k where k.conta_id = p.conta_id and not k.desfeita and p.dia between k.de and k.ate)),0) aberto
        from fin_priv.pdv_dia p group by 1,2,3,4,5) x),
    'confirmacoes', (select coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object('mes', date_trunc('month', k.ate)::date,
        'pdv_agora', (select coalesce(sum(p.valor),0) from fin_priv.pdv_dia p where p.conta_id = k.conta_id and p.dia between k.de and k.ate)) order by k.ate desc, k.id desc),'[]')
      from fin_confirmacao k where not k.desfeita));
end $$;

create function public.fin_vendas_dias(p_mes date, p_conta int) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(false);
  return (select coalesce(jsonb_agg(to_jsonb(p) order by p.dia desc, p.forma),'[]') from fin_priv.pdv_dia p
           where p.conta_id = p_conta and p.dia >= date_trunc('month', p_mes) and p.dia < date_trunc('month', p_mes) + interval '1 month');
end $$;

-- ───────────────────────── funções existentes, ajustadas

create or replace function public.fin_salvar_inicio_pdv(p_data date) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(true);
  if p_data is null or p_data < (select data_abertura from fin_config) then perform fin_priv.erro('As vendas não podem entrar antes da data do saldo de abertura.'); end if;
  if exists (select 1 from fin_fechamento where not desfeito) then perform fin_priv.erro('Já existe um fechamento. Desfaça antes de mudar o início.'); end if;
  if exists (select 1 from fin_confirmacao where not desfeita) then perform fin_priv.erro('Já há vendas confirmadas. Desfaça a confirmação antes de mudar o início.'); end if;
  update fin_config set pdv_desde = p_data where id = 1;
end $$;

create or replace function public.fin_abertura(j jsonb) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare d date := (j->>'data')::date; r jsonb; s jsonb; c fin_conta; v numeric;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  if exists (select 1 from fin_fechamento where not desfeito) then perform fin_priv.erro('Já existe um fechamento: desfaça-o antes de refazer a abertura.'); end if;
  if exists (select 1 from fin_confirmacao where not desfeita) then perform fin_priv.erro('Já há vendas confirmadas: desfaça a confirmação antes de refazer a abertura.'); end if;
  if d is null or d > fin_priv.hoje() then perform fin_priv.erro('Data de abertura inválida.'); end if;
  if exists (select 1 from fin_lancamento where not cancelado and afeta_saldo and origem <> 'LEGADO' and data < d) then
    perform fin_priv.erro('Há lançamentos anteriores a essa data. Cancele-os antes.');
  end if;
  update fin_config set data_abertura = d, pdv_desde = coalesce((j->>'pdv_desde')::date, d), abertura_em = now() where id = 1;
  update fin_conta set data_saldo_inicial = d, saldo_inicial = 0 where id > 0;
  for s in select * from jsonb_array_elements(j->'saldos') loop
    select * into c from fin_conta where id = (s->>'conta_id')::int;
    v := fin_priv.arred(coalesce((s->>'valor')::numeric,0), c.moeda);
    if c.tipo = 'COFRE' and v < 0 then perform fin_priv.erro('Cofre não pode abrir negativo.'); end if;
    update fin_conta set saldo_inicial = v where id = c.id;
  end loop;
  if j->>'pyg' is not null then perform public.fin_cotar(d, 'PYG', (j->>'pyg')::numeric); end if;
  if j->>'usd' is not null then perform public.fin_cotar(d, 'USD', (j->>'usd')::numeric); end if;
  delete from fin_lancamento where origem = 'LEGADO';
  for r in select * from jsonb_array_elements(coalesce(j->'retiradas','[]')) loop
    v := round((r->>'valor_brl')::numeric, 2);
    if (r->>'conta_id') is null then
      insert into fin_lancamento (data, tipo, moeda, valor, valor_brl, socio_id, descricao, afeta_saldo, origem)
      values ((r->>'data')::date, 'RETIRADA', 'BRL', -v, v, (r->>'socio_id')::int, r->>'descricao', false, 'LEGADO');
    else
      select * into c from fin_conta where id = (r->>'conta_id')::int;
      if c.moeda <> 'BRL' then perform fin_priv.erro('Retirada da abertura: use conta em R$.'); end if;
      insert into fin_lancamento (data, tipo, conta_id, moeda, valor, valor_brl, socio_id, descricao, origem)
      values ((r->>'data')::date, 'RETIRADA', c.id, 'BRL', -v, v, (r->>'socio_id')::int, r->>'descricao', 'LEGADO');
    end if;
  end loop;
end $$;

create or replace function public.fin_cancelar(p_id bigint, p_motivo text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare l fin_lancamento; g fin_lancamento;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  if length(trim(coalesce(p_motivo,''))) < 3 then perform fin_priv.erro('Escreva o motivo do cancelamento.'); end if;
  select * into l from fin_lancamento where id = p_id;
  if l.id is null or l.cancelado then perform fin_priv.erro('Lançamento não encontrado ou já cancelado.'); end if;
  if l.origem = 'VENDAS' then perform fin_priv.erro('Esta entrada veio da confirmação das vendas. Desfaça em Vendas PDV.'); end if;
  if l.tipo = 'AJUSTE' and exists (select 1 from fin_conferencia c join fin_fechamento f on f.id=c.fechamento_id where c.ajuste_id = l.id and not f.desfeito) then
    perform fin_priv.erro('Este ajuste é de um fechamento. Desfaça o fechamento.');
  end if;
  for g in select * from fin_lancamento where not cancelado and (id = p_id or transferencia_id = l.transferencia_id) loop
    if g.origem = 'EXTRATO' and g.status = 'CONFIRMADO' then perform fin_priv.erro('Linha de extrato já validada: use Reabrir.'); end if;
    if g.afeta_saldo and g.data <= fin_priv.fechado_ate(g.conta_id) then
      perform fin_priv.erro(format('Este lançamento está num período fechado em %s. Desfaça o fechamento antes.', fin_priv.dt(fin_priv.fechado_ate(g.conta_id))));
    end if;
    if g.afeta_saldo then perform fin_priv.exigir_saldo(g.conta_id, g.data, -g.valor); end if;
    update fin_lancamento set cancelado = true, cancelado_em = now(), cancelado_por = auth.uid(), motivo_cancelamento = left(trim(p_motivo),200) where id = g.id;
  end loop;
end $$;

create or replace function public.fin_painel(p_ref date default null) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ref date := coalesce(p_ref, fin_priv.hoje()); ini date := date_trunc('month', ref)::date; cfg fin_config; r jsonb;
begin
  perform fin_priv.exigir(false);
  select * into cfg from fin_config;
  select jsonb_build_object(
    'ref', ref, 'hoje', fin_priv.hoje(), 'pode_editar', (select pode_editar from fin_acesso where user_id = auth.uid()),
    'config', to_jsonb(cfg),
    'sync', (select jsonb_build_object('em', atualizado_em, 'info', valor) from sync_state where chave = 'financeiro'),
    'contas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.ordem, x.id),'[]') from (
      select c.*, s.saldo, fin_priv.brl(s.saldo, c.moeda, ref) saldo_brl, fin_priv.fechado_ate(c.id) fechado_ate,
        (select max(data) from fin_priv.mov m where m.conta_id = c.id and m.data <= ref) ultimo_mov,
        (select max(data) from fin_conferencia k where k.conta_id = c.id and k.data <= ref) ultima_contagem,
        (select count(*) from fin_lancamento l where l.conta_id = c.id and l.status = 'PENDENTE' and not l.cancelado) pendentes,
        exists (select 1 from fin_priv.pdv_dia p where p.conta_id = c.id) recebe_pdv, fin_priv.a_confirmar(c.id, ref) a_confirmar,
        fin_priv.brl(fin_priv.a_confirmar(c.id, ref), c.moeda, ref) a_confirmar_brl
      from fin_conta c cross join lateral (select fin_priv.saldo(c.id, ref) saldo) s) x),
    'socios', (select jsonb_agg(to_jsonb(s) order by id) from fin_socio s where ativo),
    'categorias', (select jsonb_agg(to_jsonb(k) order by natureza, id) from fin_categoria k where ativa),
    'cotacoes', (select coalesce(jsonb_agg(to_jsonb(q) order by data desc, moeda),'[]') from (select * from fin_cotacao order by data desc limit 60) q),
    'cotacao_pdv', (select jsonb_build_object('data', dia, 'pyg', cot_guarani, 'usd', round(1/nullif(cot_dolar,0),2)) from pos_venda
                     where not bo_cancelado and cot_guarani > 0 and cot_dolar > 0 order by dt_venda desc limit 1),
    'mes', (select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
      select moeda, tipo, origem = 'VENDAS' pdv, sum(valor) valor, sum(fin_priv.brl(valor, moeda, ref)) brl from fin_priv.mov
       where data between ini and ref group by 1,2,3) x),
    'despesas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.brl desc),'[]') from (
      select coalesce(k.nome,'Sem categoria') nome, sum(-fin_priv.brl(m.valor, m.moeda, ref)) brl from fin_priv.mov m left join fin_categoria k on k.id = m.categoria_id
       where m.tipo = 'SAIDA' and m.data between ini and ref group by 1) x),
    'retiradas_ano', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]') from (
      select s.id, s.nome, coalesce(sum(l.valor_brl),0) brl, count(l.id) n from fin_socio s left join fin_lancamento l on l.socio_id = s.id and l.tipo = 'RETIRADA'
         and not l.cancelado and l.data between date_trunc('year', ref)::date and ref group by 1,2) x),
    'fluxo', (select jsonb_agg(to_jsonb(x) order by x.mes) from (
      select g::date mes, coalesce(sum(fin_priv.brl(m.valor, m.moeda, ref)) filter (where m.tipo='ENTRADA'),0) entradas,
             coalesce(-sum(fin_priv.brl(m.valor, m.moeda, ref)) filter (where m.tipo='SAIDA'),0) saidas,
             coalesce(-sum(fin_priv.brl(m.valor, m.moeda, ref)) filter (where m.tipo='RETIRADA'),0) retiradas
        from generate_series(ini - interval '5 months', ini, interval '1 month') g
        left join fin_priv.mov m on m.data >= g and m.data < g + interval '1 month' and m.data <= ref group by 1) x),
    'pdv_formas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.moeda, x.valor desc),'[]') from (
      select id_forma, forma, moeda, conta_id, sum(valor) valor, sum(vendas) vendas, sum(valor) filter (where dia = ref) valor_dia,
             fin_priv.brl(sum(valor), moeda, ref) brl,
             fin_priv.nao_dinheiro(forma) nao_dinheiro,
             exists (select 1 from fin_regra_pdv g where g.id_forma = p.id_forma and g.moeda = p.moeda) regra_propria
        from fin_priv.pdv_dia p where dia <= ref group by 1,2,3,4) x),
    -- dinheiro tirado do caixa da loja no PDV e ainda não lançado aqui (o PDV não diz se foi despesa ou retirada de sócio)
    'pdv_retiradas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.data desc),'[]') from (
      select 'PDV-RET-' || b.id || '-' || v.m documento, left(b.dados->>'DT_RETIRADA',10)::date as data, v.m moeda, v.valor, b.dados->>'OBSERVACAO' obs
        from fin_pdv_bruto b cross join lateral (values ('BRL',(b.dados->>'VL_RETIRADA_REAL')::numeric), ('PYG',(b.dados->>'VL_RETIRADA_GUARANI')::numeric),
             ('USD',(b.dados->>'VL_RETIRADA_DOLAR')::numeric)) v(m, valor)
       where b.tabela = 'retirada' and v.valor > 0 and coalesce(b.dados->>'BO_CANCELADO','false') not in ('true','1')
         and left(b.dados->>'DT_RETIRADA',10)::date between cfg.pdv_desde and ref
         and not exists (select 1 from fin_lancamento l where l.documento = 'PDV-RET-' || b.id || '-' || v.m and not l.cancelado)) x)
  ) into r;
  return r;
end $$;


do $$ declare f text; begin
  foreach f in array array['fin_confirmar_vendas(jsonb)','fin_desfazer_confirmacao(bigint,text)','fin_vendas()','fin_vendas_dias(date,int)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
revoke all on function fin_priv.a_confirmar(int,date) from public, anon, authenticated;
