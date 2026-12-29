-- Conta Caixa (gaveta da loja, com troco) e aprovação das vendas do PDV por dia.
-- vendido - lançado = o que ficou na gaveta: vai na hora para o Caixa da mesma moeda.

alter table public.fin_conta drop constraint fin_conta_tipo_check;
alter table public.fin_conta add constraint fin_conta_tipo_check check (tipo in ('BANCO','COFRE','CAIXA'));
insert into public.fin_conta (nome, tipo, moeda, data_saldo_inicial, ordem)
select n, 'CAIXA', m, (select data_abertura from public.fin_config where id = 1), o
  from (values ('Caixa em Real','BRL',50),('Caixa em Guaranis','PYG',51),('Caixa em Dólar','USD',52)) v(n,m,o);
create unique index fin_conta_um_caixa_por_moeda on public.fin_conta (moeda) where tipo = 'CAIXA' and ativa;

-- Quanto havia na gaveta no COMEÇO do dia. É valor absoluto: o saldo do Caixa recomeça dele.
create table public.fin_caixa_dia (
  conta_id int not null references public.fin_conta, data date not null,
  valor numeric(18,2) not null check (valor >= 0), observacao text,
  atualizado_em timestamptz not null default now(), atualizado_por uuid default auth.uid(),
  primary key (conta_id, data)
);
alter table public.fin_caixa_dia enable row level security;
revoke all on public.fin_caixa_dia from anon, authenticated;

alter table public.fin_confirmacao add column caixa_lancamento_id bigint references public.fin_lancamento;
create unique index fin_confirmacao_dia on public.fin_confirmacao (conta_id, de) where not desfeita;

create or replace function fin_priv.saldo(p_conta int, ate date) returns numeric language plpgsql stable set search_path = public, pg_temp as $$
declare base numeric; de date; ini date; f date := fin_priv.fechado_ate(p_conta, ate); s numeric; cx fin_caixa_dia;
begin
  select saldo_inicial, data_saldo_inicial into base, ini from fin_conta where id = p_conta;
  de := ini;
  if f is not null then
    select c.saldo_contado into base from fin_conferencia c join fin_fechamento x on x.id = c.fechamento_id
     where c.conta_id = p_conta and not x.desfeito and c.data = f order by c.id desc limit 1;
    de := f + 1;
  elsif ate < de then return 0;
  end if;
  select * into cx from fin_caixa_dia where conta_id = p_conta and data between de and ate order by data desc limit 1;
  if cx.conta_id is not null then base := cx.valor; de := cx.data; end if;
  select coalesce(sum(valor),0) into s from fin_priv.mov where conta_id = p_conta and data between de and ate;
  return base + s;
end $$;

create function fin_priv.caixa_de(m text) returns int language sql stable set search_path = public, pg_temp as $$
  select id from fin_conta where tipo = 'CAIXA' and ativa and moeda = m $$;

create function fin_priv.desfazer_conf(k public.fin_confirmacao, p_motivo text) returns void language plpgsql set search_path = public, pg_temp as $$
declare l fin_lancamento;
begin
  update fin_confirmacao set desfeita = true, desfeita_em = now(), motivo_desfeita = left(p_motivo,200) where id = k.id;
  for l in select * from fin_lancamento where id in (k.lancamento_id, k.caixa_lancamento_id) and not cancelado loop
    if l.data <= fin_priv.fechado_ate(l.conta_id) then perform fin_priv.erro('O período já foi fechado por contagem. Desfaça o fechamento antes.'); end if;
    if exists (select 1 from fin_conferencia q join fin_lancamento a on a.id = q.ajuste_id where q.conta_id = l.conta_id and q.data >= l.data and not a.cancelado) then
      perform fin_priv.erro('Há uma contagem com ajuste depois deste dia. Cancele o ajuste antes.');
    end if;
    update fin_lancamento set cancelado = true, cancelado_em = now(), cancelado_por = auth.uid(), motivo_cancelamento = left(p_motivo,200) where id = l.id;
  end loop;
end $$;

-- j: {dia, observacao, contas:[{conta_id, valor}]}. Aprovar de novo o mesmo dia substitui o valor anterior.
-- Só efetivo (cofre) leva a diferença para o Caixa. Em pix e cartão ela fica apenas registrada (decisão do dono, 29/12/2026).
create function public.fin_aprovar_dia(j jsonb) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; c fin_conta; d date := (j->>'dia')::date; v numeric; p numeric; dif numeric; cx int; lid bigint; cid bigint; n int := 0;
        o text := nullif(trim(j->>'observacao'),''); k fin_confirmacao;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  if jsonb_array_length(coalesce(j->'contas','[]')) = 0 then perform fin_priv.erro('Escolha pelo menos uma conta.'); end if;
  if d < (select pdv_desde from fin_config where id = 1) then perform fin_priv.erro('Este dia é anterior ao início do controle de vendas.'); end if;
  for r in select * from jsonb_array_elements(j->'contas') loop
    c := fin_priv.validar_mov((r->>'conta_id')::int, d);
    if c.tipo = 'CAIXA' then perform fin_priv.erro('As vendas vão para banco ou cofre; o Caixa recebe só a diferença.'); end if;
    begin v := (r->>'valor')::numeric; exception when others then v := null; end;
    if v is null or v < 0 or v > 1e13 then perform fin_priv.erro(format('Informe quanto entrou em "%s" (pode ser zero).', c.nome)); end if;
    if v <> fin_priv.arred(v, c.moeda) then perform fin_priv.erro('Valor com casas demais para a moeda da conta.'); end if;
    for k in select * from fin_confirmacao where conta_id = c.id and not desfeita and d between de and ate loop
      perform fin_priv.desfazer_conf(k, 'Valor alterado');
    end loop;
    select coalesce(sum(valor),0) into p from fin_priv.pdv_dia where conta_id = c.id and dia = d;
    dif := p - v; lid := null; cid := null;
    if v > 0 then
      insert into fin_lancamento (data, tipo, conta_id, moeda, valor, descricao, motivo, origem)
      values (d, 'ENTRADA', c.id, c.moeda, v, 'Vendas do dia ' || fin_priv.dt(d), o, 'VENDAS') returning id into lid;
    end if;
    if dif <> 0 and c.tipo = 'COFRE' then
      cx := fin_priv.caixa_de(c.moeda);
      if cx is null then perform fin_priv.erro('Não há conta Caixa ativa nesta moeda.'); end if;
      perform fin_priv.validar_mov(cx, d);
      insert into fin_lancamento (data, tipo, conta_id, moeda, valor, descricao, motivo, origem)
      values (d, case when dif > 0 then 'ENTRADA' else 'SAIDA' end, cx, c.moeda, dif, 'Diferença das vendas de ' || fin_priv.dt(d) || ' · ' || c.nome, o, 'VENDAS') returning id into cid;
    end if;
    insert into fin_confirmacao (conta_id, de, ate, valor_pdv, valor_confirmado, lancamento_id, caixa_lancamento_id, observacao) values (c.id, d, d, p, v, lid, cid, o);
    n := n + 1;
  end loop;
  return n;
end $$;
drop function public.fin_confirmar_vendas(jsonb);

create or replace function public.fin_desfazer_confirmacao(p_id bigint, p_motivo text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare k fin_confirmacao;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  select * into k from fin_confirmacao where id = p_id;
  if k.id is null or k.desfeita then perform fin_priv.erro('Aprovação não encontrada ou já desfeita.'); end if;
  if length(trim(coalesce(p_motivo,''))) < 3 then perform fin_priv.erro('Escreva o motivo.'); end if;
  perform fin_priv.desfazer_conf(k, 'Aprovação desfeita: ' || trim(p_motivo));
end $$;

-- j: {data, observacao, contas:[{conta_id, valor}]}; valor null apaga o que foi informado no dia
create function public.fin_informar_caixa(j jsonb) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; c fin_conta; d date := (j->>'data')::date; v numeric; n int := 0;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  for r in select * from jsonb_array_elements(coalesce(j->'contas','[]')) loop
    c := fin_priv.validar_mov((r->>'conta_id')::int, d);
    if c.tipo <> 'CAIXA' then perform fin_priv.erro('Só a conta Caixa recebe o valor do dia.'); end if;
    if r->>'valor' is null then delete from fin_caixa_dia where conta_id = c.id and data = d;
    else
      v := (r->>'valor')::numeric;
      if v < 0 or v > 1e13 or v <> fin_priv.arred(v, c.moeda) then perform fin_priv.erro('Valor inválido para ' || c.nome || '.'); end if;
      insert into fin_caixa_dia (conta_id, data, valor, observacao) values (c.id, d, v, nullif(trim(j->>'observacao'),''))
      on conflict (conta_id, data) do update set valor = excluded.valor, observacao = excluded.observacao, atualizado_em = now(), atualizado_por = auth.uid();
    end if;
    n := n + 1;
  end loop;
  if n = 0 then perform fin_priv.erro('Informe pelo menos um valor.'); end if;
  return n;
end $$;

-- Abertura da gaveta registrada no PDV. O caixa pode ser aberto na noite anterior: vale o dia em que ele fecha.
create view fin_priv.pdv_gaveta as
  with cx as (
    select distinct on (dia) id, dia from (select id, left(coalesce(dados->>'DT_FECHAMENTO', dados->>'DT_ABERTURA'),10)::date dia from public.fin_pdv_bruto where tabela = 'caixa') t
     where dia is not null order by dia, id)
  select cx.dia, case (e.dados->>'ID_MOEDA')::numeric::int when 1 then 'PYG' when 2 then 'USD' when 3 then 'BRL' end moeda, sum((e.dados->>'VL_ENTRADA')::numeric) valor
    from cx join public.fin_pdv_bruto e on e.tabela = 'entrada' and (e.dados->>'ID_CAIXA_CHICA')::numeric = cx.id
   where e.dados->>'OBSERVACAO' ilike 'APERTUR%' and coalesce(e.dados->>'BO_CANCELADO','false') not in ('true','1') group by 1,2;

create function public.fin_caixa() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(false);
  return (select coalesce(jsonb_agg(to_jsonb(x) order by x.dia desc, x.ordem),'[]') from (
    select g::date dia, c.id conta_id, c.nome, c.moeda, c.ordem, i.valor informado, i.observacao, p.valor pdv,
           case when g::date = c.data_saldo_inicial then c.saldo_inicial else fin_priv.saldo(c.id, g::date - 1) end esperado,
           (select coalesce(sum(m.valor),0) from fin_priv.mov m where m.conta_id = c.id and m.data = g::date) movimento,
           fin_priv.saldo(c.id, g::date) final
      from fin_conta c cross join generate_series(greatest(c.data_saldo_inicial, fin_priv.hoje() - 60), fin_priv.hoje(), interval '1 day') g
      left join fin_caixa_dia i on i.conta_id = c.id and i.data = g::date
      left join fin_priv.pdv_gaveta p on p.dia = g::date and p.moeda = c.moeda
     where c.tipo = 'CAIXA' and c.ativa) x);
end $$;

drop function public.fin_vendas_dias(date, int);
create or replace function public.fin_vendas() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(false);
  return jsonb_build_object(
    'linhas', (select coalesce(jsonb_agg(to_jsonb(x) order by x.conta_id nulls last, x.valor desc),'[]') from (
      select date_trunc('month', p.dia)::date mes, p.conta_id, p.id_forma, p.forma, p.moeda, fin_priv.nao_dinheiro(p.forma) nao_dinheiro, sum(p.valor) valor, sum(p.vendas) vendas
        from fin_priv.pdv_dia p where p.dia >= date_trunc('month', fin_priv.hoje()) group by 1,2,3,4,5) x),
    'dias', (select coalesce(jsonb_agg(to_jsonb(x) order by x.dia desc, x.conta_id nulls last, x.forma),'[]') from (
      select p.dia, p.conta_id, coalesce(p.id_forma,0) id_forma, p.forma, p.moeda, p.valor, p.vendas, fin_priv.nao_dinheiro(p.forma) nao_dinheiro, a.dia is not null aberto
        from fin_priv.pdv_dia p left join (select distinct dia, conta_id from fin_priv.pdv_aberto) a on a.dia = p.dia and a.conta_id = p.conta_id
       where p.dia >= fin_priv.hoje() - 92 or a.dia is not null) x),
    'confirmacoes', (select coalesce(jsonb_agg(to_jsonb(k) || jsonb_build_object(
        'dif_caixa', (select l.valor from fin_lancamento l where l.id = k.caixa_lancamento_id),
        'pdv_agora', (select coalesce(sum(p.valor),0) from fin_priv.pdv_dia p where p.conta_id = k.conta_id and p.dia between k.de and k.ate)) order by k.ate desc, k.id desc),'[]')
      from fin_confirmacao k where not k.desfeita and k.ate >= fin_priv.hoje() - 92));
end $$;

create or replace function public.fin_extrato(p_conta int, p_ini date, p_fim date) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c fin_conta; s numeric; ant numeric; e record; linhas jsonb := '[]'; cre numeric := 0; deb numeric := 0; x numeric;
begin
  perform fin_priv.exigir(false);
  select * into c from fin_conta where id = p_conta;
  p_ini := greatest(p_ini, c.data_saldo_inicial);
  s := case when p_ini <= c.data_saldo_inicial then c.saldo_inicial else fin_priv.saldo(p_conta, p_ini - 1) end; ant := s;
  -- valores absolutos (caixa do dia no começo, fechamento no fim) mostram a diferença em relação ao calculado
  for e in
    select m.data, 1 o, m.criado_em, m.id, m.valor, fin_priv.linha(m) l from fin_priv.mov m where m.conta_id = p_conta and m.data between p_ini and p_fim
    union all select data, 0, atualizado_em, 'caixa:' || data, valor, null from fin_caixa_dia where conta_id = p_conta and data between p_ini and p_fim
    union all select q.data, 2, max(q.criado_em), 'fecha:' || q.data, (array_agg(q.saldo_contado order by q.id desc))[1], null
      from fin_conferencia q join fin_fechamento z on z.id = q.fechamento_id where q.conta_id = p_conta and not z.desfeito and q.data between p_ini and p_fim group by q.data
    order by 1, 2, 3, 4
  loop
    x := case when e.o = 1 then e.valor else e.valor - s end; s := s + x;
    if x >= 0 then cre := cre + x; else deb := deb - x; end if;
    linhas := linhas || (coalesce(e.l, jsonb_build_object('id', e.id, 'data', e.data, 'tipo', 'FECHAMENTO', 'origem', 'SISTEMA', 'moeda', c.moeda, 'valor', x,
      'descricao', case when e.o = 0 then 'Caixa do dia informado' when x = 0 then 'Fechado por contagem' else 'Fechado por contagem (algo mudou depois)' end)) || jsonb_build_object('saldo', s));
  end loop;
  return jsonb_build_object('conta', to_jsonb(c), 'inicio', p_ini, 'fim', p_fim, 'anterior', ant, 'creditos', cre, 'debitos', deb,
    'final', fin_priv.saldo(p_conta, p_fim), 'linhas', linhas,
    'conferencias', (select coalesce(jsonb_agg(to_jsonb(q) order by q.data desc, q.id desc),'[]') from fin_conferencia q where q.conta_id = p_conta
       and not exists (select 1 from fin_fechamento z where z.id = q.fechamento_id and z.desfeito)));
end $$;

-- Trocas pontuais em funções existentes
do $mig$
declare e record; def text;
begin
  for e in select * from (values
    (1,'fin_priv','contar','confirme as vendas do PDV até','aprove as vendas do PDV até'),
    (2,'public','fin_salvar_regra','  if p_conta is not null and not exists (select 1 from fin_conta where id = p_conta and moeda = p_moeda) then','  if p_conta is not null and not exists (select 1 from fin_conta where id = p_conta and moeda = p_moeda and tipo <> ''CAIXA'') then'),
    (3,'public','fin_painel','where m.tipo = ''SAIDA'' and m.data','where m.tipo = ''SAIDA'' and m.origem <> ''VENDAS'' and m.data'),
    (4,'public','fin_painel','filter (where m.tipo=''ENTRADA'')','filter (where m.tipo=''ENTRADA'' or m.origem=''VENDAS'')'),
    (5,'public','fin_painel','filter (where m.tipo=''SAIDA'')','filter (where m.tipo=''SAIDA'' and m.origem<>''VENDAS'')')
  ) t(ord,s,f,de,para) order by ord loop
    select pg_get_functiondef(p.oid) into def from pg_proc p where p.proname = e.f and p.pronamespace = e.s::regnamespace;
    if (length(def) - length(replace(def, e.de, ''))) <> length(e.de) then raise exception 'trecho % não encontrado uma única vez', e.ord; end if;
    execute replace(def, e.de, e.para);
  end loop;
end $mig$;

do $$ declare f text; begin
  foreach f in array array['public.fin_aprovar_dia(jsonb)','public.fin_informar_caixa(jsonb)','public.fin_caixa()'] loop
    execute 'revoke all on function ' || f || ' from public, anon'; execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
end $$;
revoke all on function fin_priv.caixa_de(text), fin_priv.desfazer_conf(public.fin_confirmacao, text) from public, anon, authenticated;
