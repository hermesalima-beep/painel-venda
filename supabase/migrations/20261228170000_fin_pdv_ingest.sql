-- Financeiro, parte 1: espelho do caixa do PDV (somente o que o agente envia).
create table if not exists public.fin_pdv_bruto (
  tabela text not null,
  id bigint not null,
  dados jsonb not null,
  atualizado_em timestamptz not null default now(),
  primary key (tabela, id)
);

create table if not exists public.fin_pdv_movimento (
  id_movimento bigint primary key,
  id_caixa bigint,
  dt timestamp not null,            -- hora local da loja, como o PDV grava
  dia date generated always as (dt::date) stored,
  tipo char(1) not null check (tipo in ('E','S')),
  valor numeric(18,3) not null,
  id_moeda int not null,
  moeda text,
  id_forma int,
  forma text,
  id_venda bigint,
  cd_venda bigint,
  venda_cancelada boolean not null default false,
  origem text not null,             -- VENDA, DEVOLUCAO, RECEBIMENTO, GASTO, RETIRADA, ENTRADA, ARQUEO...
  dados jsonb not null,
  sincronizado_em timestamptz not null default now()
);
create index if not exists fin_pdv_movimento_dia on public.fin_pdv_movimento (dia);
create index if not exists fin_pdv_movimento_venda on public.fin_pdv_movimento (id_venda);

alter table public.fin_pdv_bruto enable row level security;
alter table public.fin_pdv_movimento enable row level security;
create policy "admin le fin_pdv_bruto" on public.fin_pdv_bruto for select to authenticated using (public.is_admin());
create policy "admin le fin_pdv_movimento" on public.fin_pdv_movimento for select to authenticated using (public.is_admin());

create or replace function public.fin_ingest(p_token text, p_lote jsonb)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  tipo text := p_lote->>'tipo';
  d jsonb := coalesce(p_lote->'dados', '[]'::jsonb);
  desde date;
  ids bigint[];
  existentes int; sobrando int; n int := 0;
begin
  if not exists (select 1 from pdv_priv.agente_token
                  where token_hash = encode(extensions.digest(coalesce(p_token,''), 'sha256'), 'hex')) then
    raise exception 'token invalido' using errcode = '42501';
  end if;
  if jsonb_typeof(d) <> 'array' or jsonb_array_length(d) > 1000 then
    raise exception 'lote invalido (maximo 1000 registros)';
  end if;

  if tipo = 'ping' then
    return jsonb_build_object('ok', true, 'servidor', now());

  elsif tipo = 'bruto' then
    insert into fin_pdv_bruto (tabela, id, dados)
    select p_lote->>'tabela', pdv_priv.n(x->(p_lote->>'chave'))::bigint, x from jsonb_array_elements(d) x
    on conflict (tabela, id) do update set dados = excluded.dados, atualizado_em = now();
    get diagnostics n = row_count;

  elsif tipo = 'movimentos' then
    insert into fin_pdv_movimento (id_movimento, id_caixa, dt, tipo, valor, id_moeda, moeda, id_forma, forma,
                                   id_venda, cd_venda, venda_cancelada, origem, dados)
    select pdv_priv.n(x->'ID_MOVIMENTO_CAIXA_CHICA')::bigint, pdv_priv.n(x->'ID_CAIXA_CHICA')::bigint,
           left(pdv_priv.t(x->'DT_REF'),19)::timestamp, upper(left(pdv_priv.t(x->'TP_MOVIMENTO_CAIXA'),1)),
           coalesce(pdv_priv.n(x->'VL_MOVIMENTO_CAIXA'),0), pdv_priv.n(x->'ID_MOEDA')::int, pdv_priv.t(x->'DS_MOEDA'),
           pdv_priv.n(x->'ID_FORMA_RECEBIMENTO')::int, pdv_priv.t(x->'DS_FORMA'),
           pdv_priv.n(x->'ID_VENDA_REF')::bigint, pdv_priv.n(x->'CD_VENDA_REF')::bigint,
           coalesce(pdv_priv.b(x->'VENDA_CANCELADA'), false),
           case when pdv_priv.n(x->'ID_FECHAMENTO_CAIXA_CHICA') is not null then 'ARQUEO'
                when pdv_priv.n(x->'ID_RETIRADA_CAIXA_CHICA')   is not null then 'RETIRADA'
                when pdv_priv.n(x->'ID_ENTRADA_CAIXA_CHICA')    is not null then 'ENTRADA'
                when pdv_priv.n(x->'ID_TRANS_CAIXA_CHICA')      is not null then 'TRANSFERENCIA'
                when pdv_priv.n(x->'ID_DEVOLUCAO')              is not null then 'DEVOLUCAO'
                when pdv_priv.n(x->'ID_GASTO')                  is not null then 'GASTO'
                when pdv_priv.n(x->'ID_PAGAMENTO')              is not null
                  or pdv_priv.n(x->'ID_CONTA_PAGAR')            is not null then 'PAGAMENTO'
                when pdv_priv.n(x->'ID_CREDITO_CLIENTE')        is not null then 'CREDITO_CLIENTE'
                when pdv_priv.n(x->'ID_VENDA_REF')              is not null then 'VENDA'
                when pdv_priv.n(x->'ID_RECEBIMENTO')            is not null then 'RECEBIMENTO'
                else 'OUTRO' end,
           x
      from jsonb_array_elements(d) x
    on conflict (id_movimento) do update set id_caixa=excluded.id_caixa, dt=excluded.dt, tipo=excluded.tipo,
      valor=excluded.valor, id_moeda=excluded.id_moeda, moeda=excluded.moeda, id_forma=excluded.id_forma,
      forma=excluded.forma, id_venda=excluded.id_venda, cd_venda=excluded.cd_venda,
      venda_cancelada=excluded.venda_cancelada, origem=excluded.origem, dados=excluded.dados, sincronizado_em=now();
    get diagnostics n = row_count;

  elsif tipo = 'conferir' then
    -- O PDV APAGA movimentos quando a venda é refeita/cancelada: remove aqui o que sumiu lá.
    desde := (p_lote->>'desde')::date;
    select coalesce(array_agg(v::bigint), '{}') into ids from jsonb_array_elements_text(p_lote->'ids') v;
    select count(*), count(*) filter (where id_movimento <> all(ids)) into existentes, sobrando
      from fin_pdv_movimento where dia >= desde;
    if sobrando > 30 and sobrando * 2 > existentes then
      raise exception 'conferencia recusada: % de % movimentos sumiriam', sobrando, existentes;
    end if;
    delete from fin_pdv_movimento where dia >= desde and id_movimento <> all(ids);
    get diagnostics n = row_count;
    insert into sync_state (chave, valor, atualizado_em)
    values ('financeiro', jsonb_build_object('versao', p_lote->>'versao', 'host', p_lote->>'host',
            'desde', desde, 'movimentos', coalesce(array_length(ids,1),0), 'removidos', n), now())
    on conflict (chave) do update set valor = excluded.valor, atualizado_em = now();
  else
    raise exception 'tipo de lote desconhecido: %', tipo;
  end if;
  return jsonb_build_object('ok', true, 'tipo', tipo, 'gravados', n);
end $$;
revoke all on function public.fin_ingest(text, jsonb) from public;
grant execute on function public.fin_ingest(text, jsonb) to anon, authenticated;
