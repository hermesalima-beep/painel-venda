-- A abertura do caixa no PDV entra direto como saldo inicial do Caixa em cada dia. Correção manual (fin_caixa_dia) vale mais que o PDV.

-- Dia da gaveta: o do fechamento. Aberta à noite e ainda não fechada: vale para o dia seguinte.
create or replace view fin_priv.pdv_gaveta as
  with b as (
    select id, (dados->>'DT_ABERTURA')::timestamp ab, left(coalesce(dados->>'DT_FECHAMENTO', dados->>'DT_ABERTURA'),10)::date fe, dados->>'STATUS_CAIXA' = 'AB' aberto
      from public.fin_pdv_bruto where tabela = 'caixa'),
  t as (select id, case when noite then ab::date + 1 else fe end dia, noite
          from (select b.*, coalesce(aberto and ab::date = fe and extract(hour from ab) >= 17, false) noite from b) z),
  cx as (select distinct on (dia) id, dia from t where dia is not null order by dia, noite, id)
  select cx.dia, case (e.dados->>'ID_MOEDA')::numeric::int when 1 then 'PYG' when 2 then 'USD' when 3 then 'BRL' end moeda, sum((e.dados->>'VL_ENTRADA')::numeric) valor
    from cx join public.fin_pdv_bruto e on e.tabela = 'entrada' and (e.dados->>'ID_CAIXA_CHICA')::numeric = cx.id
   where e.dados->>'OBSERVACAO' ilike 'APERTUR%' and coalesce(e.dados->>'BO_CANCELADO','false') not in ('true','1') group by 1,2;

create view fin_priv.caixa_inicio as
  with p as (select c.id conta_id, g.dia as data, g.valor from fin_priv.pdv_gaveta g join public.fin_conta c on c.moeda = g.moeda and c.tipo = 'CAIXA' and c.ativa)
  select coalesce(m.conta_id, p.conta_id) conta_id, coalesce(m.data, p.data) as data, coalesce(m.valor, p.valor)::numeric valor,
         m.data is not null manual, m.observacao, p.valor pdv
    from p full join public.fin_caixa_dia m on m.conta_id = p.conta_id and m.data = p.data;

create or replace function fin_priv.saldo(p_conta int, ate date) returns numeric language plpgsql stable set search_path = public, pg_temp as $$
declare base numeric; de date; ini date; f date := fin_priv.fechado_ate(p_conta, ate); s numeric; cx record;
begin
  select saldo_inicial, data_saldo_inicial into base, ini from fin_conta where id = p_conta;
  de := ini;
  if f is not null then
    select c.saldo_contado into base from fin_conferencia c join fin_fechamento x on x.id = c.fechamento_id
     where c.conta_id = p_conta and not x.desfeito and c.data = f order by c.id desc limit 1;
    de := f + 1;
  elsif ate < de then return 0;
  end if;
  -- Caixa: a abertura do dia substitui o saldo anterior, não soma
  if exists (select 1 from fin_conta where id = p_conta and tipo = 'CAIXA') then
    select i.data, i.valor into cx from fin_priv.caixa_inicio i where i.conta_id = p_conta and i.data between de and ate order by i.data desc limit 1;
    if cx.data is not null then base := cx.valor; de := cx.data; end if;
  end if;
  select coalesce(sum(valor),0) into s from fin_priv.mov where conta_id = p_conta and data between de and ate;
  return base + s;
end $$;

create or replace function public.fin_caixa() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform fin_priv.exigir(false);
  return (
    with ini as materialized (select * from fin_priv.caixa_inicio),
    mv as materialized (select m.conta_id, m.data, sum(m.valor) v from fin_priv.mov m join fin_conta c on c.id = m.conta_id and c.tipo = 'CAIXA' group by 1,2),
    d as (
      select g::date dia, c.id conta_id, c.nome, c.moeda, c.ordem, c.data_saldo_inicial, c.saldo_inicial, i.valor inicio, coalesce(i.manual, false) manual, i.observacao, i.pdv, coalesce(mv.v, 0) movimento,
             case when i.valor is not null then i.valor + coalesce(mv.v, 0) else fin_priv.saldo(c.id, g::date) end final
        from fin_conta c cross join generate_series(greatest(c.data_saldo_inicial, fin_priv.hoje() - 60), fin_priv.hoje(), interval '1 day') g
        left join ini i on i.conta_id = c.id and i.data = g::date left join mv on mv.conta_id = c.id and mv.data = g::date
       where c.tipo = 'CAIXA' and c.ativa)
    select coalesce(jsonb_agg(to_jsonb(x) - 'data_saldo_inicial' - 'saldo_inicial' order by x.dia desc, x.ordem),'[]')
      from (select d.*, coalesce(lag(final) over (partition by conta_id order by dia), case when dia = data_saldo_inicial then saldo_inicial end) esperado from d) x);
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
    union all select i.data, 0, null, 'caixa:' || case when i.manual then 'm' else 'p' end || i.data, i.valor, null from fin_priv.caixa_inicio i where i.conta_id = p_conta and i.data between p_ini and p_fim
    union all select q.data, 2, max(q.criado_em), 'fecha:' || q.data, (array_agg(q.saldo_contado order by q.id desc))[1], null
      from fin_conferencia q join fin_fechamento z on z.id = q.fechamento_id where q.conta_id = p_conta and not z.desfeito and q.data between p_ini and p_fim group by q.data
    order by 1, 2, 3, 4
  loop
    x := case when e.o = 1 then e.valor else e.valor - s end; s := s + x;
    if x >= 0 then cre := cre + x; else deb := deb - x; end if;
    linhas := linhas || (coalesce(e.l, jsonb_build_object('id', e.id, 'data', e.data, 'tipo', 'FECHAMENTO', 'origem', 'SISTEMA', 'moeda', c.moeda, 'valor', x,
      'descricao', case when e.id like 'caixa:m%' then 'Abertura do caixa, corrigida por você' when e.o = 0 then 'Abertura do caixa no PDV' when x = 0 then 'Fechado por contagem' else 'Fechado por contagem (algo mudou depois)' end)) || jsonb_build_object('saldo', s));
  end loop;
  return jsonb_build_object('conta', to_jsonb(c), 'inicio', p_ini, 'fim', p_fim, 'anterior', ant, 'creditos', cre, 'debitos', deb,
    'final', fin_priv.saldo(p_conta, p_fim), 'linhas', linhas,
    'conferencias', (select coalesce(jsonb_agg(to_jsonb(q) order by q.data desc, q.id desc),'[]') from fin_conferencia q where q.conta_id = p_conta
       and not exists (select 1 from fin_fechamento z where z.id = q.fechamento_id and z.desfeito)));
end $$;

revoke all on fin_priv.caixa_inicio from public, anon, authenticated;
