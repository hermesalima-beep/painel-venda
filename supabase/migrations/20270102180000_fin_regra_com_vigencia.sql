-- Destino das vendas do PDV com data de início: a regra nova vale de uma data em diante e o que veio antes fica onde estava.
alter table public.fin_regra_pdv add column desde date not null default '2000-01-01';
alter table public.fin_regra_pdv drop constraint fin_regra_pdv_pkey, add primary key (id_forma, moeda, desde);

create function fin_priv.conta_pdv(p_forma int, forma text, m text, d date) returns int language sql stable set search_path = public, pg_temp as $$
  select case when r.id_forma is not null then r.conta_id
      when forma is null or fin_priv.nao_dinheiro(forma) then null
      when fin_priv.eh_efetivo(forma) and m = 'BRL' then 4
      when fin_priv.eh_efetivo(forma) and m = 'PYG' then 5
      when fin_priv.eh_efetivo(forma) then null
      when m = 'BRL' and forma ilike '%pix%' then 1
      when m = 'PYG' and (forma ilike '%pix%' or forma ilike '%tar%eta%' or forma ilike '%cart%' or forma ilike '%qr%') then 3
    end
    from (select 1) u left join lateral (select g.id_forma, g.conta_id from fin_regra_pdv g where g.id_forma = p_forma and g.moeda = m and g.desde <= d order by g.desde desc limit 1) r on true $$;

create or replace view fin_priv.pdv as
  select m.id_movimento, m.dia, m.dt, m.id_forma, coalesce(m.forma, 'SEM FORMA') forma, fin_priv.moeda_pdv(m.moeda) moeda,
         case m.tipo when 'E' then m.valor else -m.valor end valor, m.id_venda, m.cd_venda, m.origem,
         fin_priv.conta_pdv(m.id_forma, m.forma, fin_priv.moeda_pdv(m.moeda), m.dia) conta_id
    from public.fin_pdv_movimento m
   where m.origem in ('VENDA','RECEBIMENTO','DEVOLUCAO','CREDITO_CLIENTE') and not m.venda_cancelada;
drop function fin_priv.conta_pdv(int, text, text);

-- p_desde vazio = desde o início do controle. Nunca muda o destino de dia já aprovado.
drop function public.fin_salvar_regra(int, text, int);
create function public.fin_salvar_regra(p_forma int, p_moeda text, p_conta int, p_desde date default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare d date := coalesce(p_desde, (select pdv_desde from fin_config where id = 1)); k date;
begin
  perform fin_priv.exigir(true); perform fin_priv.travar();
  if d > fin_priv.hoje() then perform fin_priv.erro('A data de início não pode ser futura.'); end if;
  if p_conta is not null and not exists (select 1 from fin_conta where id = p_conta and moeda = p_moeda and ativa and tipo <> 'CAIXA') then
    perform fin_priv.erro('A conta precisa ser da mesma moeda do recebimento.');
  end if;
  select max(p.dia) into k from fin_priv.pdv_dia p join fin_confirmacao c on c.conta_id = p.conta_id and not c.desfeita and p.dia between c.de and c.ate
   where p.id_forma = p_forma and p.moeda = p_moeda and p.dia >= d and p.conta_id is distinct from p_conta;
  if k is not null then
    perform fin_priv.erro(format('As vendas de %s já foram aprovadas na conta atual. Escolha uma data posterior ou desfaça essa aprovação.', fin_priv.dt(k)));
  end if;
  delete from fin_regra_pdv where id_forma = p_forma and moeda = p_moeda and desde >= d;
  insert into fin_regra_pdv (id_forma, moeda, conta_id, desde) values (p_forma, p_moeda, p_conta, d);
end $$;
revoke all on function public.fin_salvar_regra(int, text, int, date) from public, anon;
grant execute on function public.fin_salvar_regra(int, text, int, date) to authenticated;
revoke all on function fin_priv.conta_pdv(int, text, text, date) from public, anon, authenticated;

do $mig$
declare def text := pg_get_functiondef('public.fin_painel(date)'::regprocedure);
  de text := 'exists (select 1 from fin_regra_pdv g where g.id_forma = p.id_forma and g.moeda = p.moeda) regra_propria';
  para text := 'exists (select 1 from fin_regra_pdv g where g.id_forma = p.id_forma and g.moeda = p.moeda and g.desde <= min(p.dia)) regra_propria,
             min(p.dia) de, fin_priv.conta_pdv(id_forma, forma, moeda, ref) conta_atual,
             (select max(g.desde) from fin_regra_pdv g where g.id_forma = p.id_forma and g.moeda = p.moeda and g.desde <= ref) regra_desde';
begin
  if (length(def) - length(replace(def, de, ''))) <> length(de) then raise exception 'trecho não encontrado uma única vez'; end if;
  execute replace(def, de, para);
end $mig$;
