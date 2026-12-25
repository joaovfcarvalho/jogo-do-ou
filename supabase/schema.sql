-- Jogo do Ou: esquema do banco (Supabase / Postgres).
-- O site só lê `alternativas`; toda escrita passa pelas funções abaixo
-- (security definer), que validam o que chega. As outras tabelas não têm
-- política de RLS e por isso ficam fechadas para acesso direto.

-- ---------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------

create table public.alternativas (
  id            bigint generated always as identity primary key,
  tipo          text not null check (tipo in ('boa', 'ruim')),
  texto         text not null check (char_length(texto) between 3 and 220),
  nota_inicial  numeric(3,1) not null,          -- média João/Bruno, ou palpite da IA
  fonte         text not null default 'planilha' check (fonte in ('planilha', 'ia', 'jogador')),
  adulto        boolean not null default false,
  rating        double precision not null,       -- intensidade aprendida com os votos (escala da nota)
  aparicoes     integer not null default 0,
  escolhas      integer not null default 0,      -- vezes em que a opção que a continha foi a escolhida
  sinalizacoes  integer not null default 0,      -- "sem graça"
  ativa         boolean not null default true,
  autor         text,
  criada_em     timestamptz not null default now(),
  unique (tipo, texto)
);

create table public.votos (
  id         bigint generated always as identity primary key,
  modo       text not null check (modo in ('boas', 'ruins', 'misto')),
  a_boa      bigint references public.alternativas(id),
  a_ruim     bigint references public.alternativas(id),
  b_boa      bigint references public.alternativas(id),
  b_ruim     bigint references public.alternativas(id),
  escolha    text not null check (escolha in ('a', 'b')),
  p_a        double precision not null,          -- chance de A prevista antes do voto
  jogador    text,
  sala       text,
  criado_em  timestamptz not null default now()
);

create table public.salas (
  codigo         text primary key,
  modo           text not null check (modo in ('boas', 'ruins', 'misto')),
  familia        boolean not null default false,
  anfitriao      text not null,
  rodada         integer not null default 0,
  opcao_a        jsonb,                          -- {"boa": id|null, "ruim": id|null}
  opcao_b        jsonb,
  revelada       boolean not null default false,
  p_a            double precision,               -- previsão do jogo no 1º voto da rodada
  total_rodadas  integer not null default 10 check (total_rodadas between 3 and 30),
  inicio_partida integer not null default 1,     -- 1ª rodada da partida atual
  encerrada      boolean not null default false, -- partida acabou: todo mundo vê o resultado
  puladas        integer not null default 0,     -- rodadas puladas na partida atual, que não contam no total
  atualizada_em  timestamptz not null default now(),
  criada_em      timestamptz not null default now()
);

create table public.sala_jogadores (
  sala      text not null references public.salas(codigo) on delete cascade,
  jogador   text not null,
  visto_em  timestamptz not null default now(),
  aparelho  text,                                -- quem é dono do nome (código sorteado no navegador)
  entrou_em timestamptz not null default now(),  -- quem está há mais tempo assume se o anfitrião sai
  primary key (sala, jogador)
);

-- Os pares de cada rodada, para o resultado da partida.
create table public.sala_rodadas (
  sala     text not null references public.salas(codigo) on delete cascade,
  rodada   integer not null,
  opcao_a  jsonb not null,
  opcao_b  jsonb not null,
  pulada   boolean not null default false,       -- fica fora do resultado
  primary key (sala, rodada)
);

create table public.sala_votos (
  sala       text not null references public.salas(codigo) on delete cascade,
  rodada     integer not null,
  jogador    text not null,
  escolha    text not null check (escolha in ('a', 'b')),
  criado_em  timestamptz not null default now(),
  primary key (sala, rodada, jogador)
);

-- Quem achou cada alternativa sem graça: um aparelho conta uma vez só.
create table public.sinalizacoes (
  alternativa  bigint not null references public.alternativas(id) on delete cascade,
  aparelho     text not null,
  criada_em    timestamptz not null default now(),
  primary key (alternativa, aparelho)
);

-- Quantas vezes cada rede usou cada função, para os limites de uso. A chave é um resumo
-- do IP, nunca o IP; as linhas somem depois de dois dias.
create table public.usos (
  acao    text not null,
  chave   text not null,
  janela  timestamptz not null,
  n       integer not null default 1,
  primary key (acao, chave, janela)
);

-- Dilema do dia: o mesmo par para todo mundo, um voto por aparelho.
create table public.dilemas_do_dia (
  dia     date primary key,
  modo    text not null check (modo in ('boas', 'ruins', 'misto')),
  a_boa   bigint references public.alternativas(id),
  a_ruim  bigint references public.alternativas(id),
  b_boa   bigint references public.alternativas(id),
  b_ruim  bigint references public.alternativas(id)
);

create table public.votos_do_dia (
  dia        date not null references public.dilemas_do_dia(dia) on delete cascade,
  aparelho   text not null,
  escolha    text not null check (escolha in ('a', 'b')),
  criado_em  timestamptz not null default now(),
  primary key (dia, aparelho)
);

create index votos_par_idx on public.votos (a_boa, a_ruim, b_boa, b_ruim);

alter table public.alternativas   enable row level security;
alter table public.votos          enable row level security;
alter table public.salas          enable row level security;
alter table public.sala_jogadores enable row level security;
alter table public.sala_rodadas   enable row level security;
alter table public.sala_votos     enable row level security;
alter table public.sinalizacoes   enable row level security;
alter table public.dilemas_do_dia enable row level security;
alter table public.votos_do_dia   enable row level security;

alter table public.usos           enable row level security;

-- Além do RLS, o acesso direto às tabelas só existe para ler as alternativas.
revoke all on all tables in schema public from anon, authenticated;
grant select on public.alternativas to anon, authenticated;

create policy "leitura das alternativas ativas" on public.alternativas
  for select to anon, authenticated using (ativa);

-- ---------------------------------------------------------------------------
-- Funções internas
-- ---------------------------------------------------------------------------

-- Utilidade de uma opção: quanto vale a parte boa menos quanto pesa a ruim.
create function public._utilidade(p_boa bigint, p_ruim bigint)
returns double precision language sql stable set search_path = '' as $$
  select coalesce((select a.rating from public.alternativas a where a.id = p_boa), 0)
       - coalesce((select a.rating from public.alternativas a where a.id = p_ruim), 0)
$$;

-- A opção tem a composição que o modo pede e aponta para alternativas ativas do tipo certo?
create function public._opcao_valida(p_modo text, p_boa bigint, p_ruim bigint)
returns boolean language sql stable set search_path = '' as $$
  select case p_modo
           when 'boas'  then p_boa is not null and p_ruim is null
           when 'ruins' then p_boa is null and p_ruim is not null
           when 'misto' then p_boa is not null and p_ruim is not null
           else false
         end
     and (p_boa  is null or exists (select 1 from public.alternativas a where a.id = p_boa  and a.tipo = 'boa'  and a.ativa))
     and (p_ruim is null or exists (select 1 from public.alternativas a where a.id = p_ruim and a.tipo = 'ruim' and a.ativa))
$$;

create function public._nome(p text)
returns text language sql immutable set search_path = '' as $$
  select nullif(left(btrim(coalesce(p, '')), 20), '')
$$;

create function public._aparelho(p text)
returns text language sql immutable set search_path = '' as $$
  select nullif(left(btrim(coalesce(p, '')), 64), '')
$$;

revoke execute on function public._aparelho(text) from public, anon, authenticated;
-- Soma um uso na janela de tempo atual e devolve o total dela.
create function public._contar(p_acao text, p_chave text, p_janela interval)
returns integer language plpgsql set search_path = '' as $$
declare
  total integer;
begin
  insert into public.usos as u (acao, chave, janela)
  values (p_acao, p_chave, date_bin(p_janela, now(), timestamptz '2026-01-01'))
  on conflict (acao, chave, janela) do update set n = u.n + 1
  returning u.n into total;
  if total = 1 then
    delete from public.usos where janela < now() - interval '2 days';
  end if;
  return total;
end $$;

-- De que rede veio o pedido, como um resumo do IP (no IPv6 vale o bloco /64, porque cada
-- casa tem um inteiro). Fora da API, por exemplo no painel, devolve null.
create function public._rede()
returns text language plpgsql stable set search_path = '' as $$
declare
  cab json;
  ip  inet;
begin
  cab := nullif(current_setting('request.headers', true), '')::json;
  ip := btrim(coalesce(cab->>'cf-connecting-ip', split_part(cab->>'x-forwarded-for', ',', 1)))::inet;
  if family(ip) = 6 then
    ip := network(set_masklen(ip, 64));
  end if;
  return md5(ip::text);
exception when others then
  return null;
end $$;

-- Conta mais um uso desta rede e diz se ela passou do limite. Os limites são folgados
-- porque uma festa inteira no mesmo Wi-Fi conta como uma rede só.
create function public._passou(p_acao text, p_maximo integer, p_janela interval)
returns boolean language plpgsql set search_path = '' as $$
declare
  rede text := public._rede();
begin
  return rede is not null and public._contar(p_acao, rede, p_janela) > p_maximo;
end $$;

create function public._limitar(p_acao text, p_maximo integer, p_janela interval)
returns void language plpgsql set search_path = '' as $$
begin
  if public._passou(p_acao, p_maximo, p_janela) then
    raise exception 'muitas tentativas';
  end if;
end $$;

-- Só os ids da opção: o que mais vier no JSON não é guardado.
create function public._opcao(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('boa', (p->>'boa')::bigint, 'ruim', (p->>'ruim')::bigint)
$$;

revoke execute on function public._utilidade(bigint, bigint) from public, anon, authenticated;
revoke execute on function public._opcao_valida(text, bigint, bigint) from public, anon, authenticated;
revoke execute on function public._nome(text) from public, anon, authenticated;
revoke execute on function public._contar(text, text, interval) from public, anon, authenticated;
revoke execute on function public._rede() from public, anon, authenticated;
revoke execute on function public._passou(text, integer, interval) from public, anon, authenticated;
revoke execute on function public._limitar(text, integer, interval) from public, anon, authenticated;
revoke execute on function public._opcao(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Voto (modelo de Bradley-Terry com atualização online)
-- P(escolher A) = 1 / (1 + exp(-(U_A - U_B) / s)); cada voto move as notas
-- das alternativas envolvidas em k * (resultado - previsão).
-- ---------------------------------------------------------------------------

create function public.votar(
  p_modo text, p_a_boa bigint, p_a_ruim bigint, p_b_boa bigint, p_b_ruim bigint,
  p_escolha text, p_jogador text default null, p_sala text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  k  constant double precision := 0.15;
  s  constant double precision := 0.8;
  ua double precision; ub double precision; pa double precision; d double precision;
  y  integer;
  hist_total integer; hist_a integer;
begin
  if p_escolha not in ('a', 'b')
     or not public._opcao_valida(p_modo, p_a_boa, p_a_ruim)
     or not public._opcao_valida(p_modo, p_b_boa, p_b_ruim) then
    raise exception 'voto inválido';
  end if;
  perform public._limitar('votar', 1500, '1 hour');

  ua := public._utilidade(p_a_boa, p_a_ruim);
  ub := public._utilidade(p_b_boa, p_b_ruim);
  pa := 1 / (1 + exp(-(ua - ub) / s));
  y  := case when p_escolha = 'a' then 1 else 0 end;
  d  := k * (y - pa);
  -- Depois de 40 votos da mesma rede numa alternativa no dia, o voto conta, mas não
  -- mexe mais nas notas: uma rede sozinha não leva a nota para onde quiser.
  if (select bool_or(public._passou('votar:' || x.id, 40, '1 day'))
        from (select id from unnest(array[p_a_boa, p_a_ruim, p_b_boa, p_b_ruim]) id
               where id is not null order by id) x) then
    d := 0;
  end if;

  -- Histórico deste mesmo par (nas duas ordens), antes do voto atual.
  select count(*),
         count(*) filter (where (v.escolha = 'a') = (v.a_boa is not distinct from p_a_boa and v.a_ruim is not distinct from p_a_ruim))
    into hist_total, hist_a
    from public.votos v
   where v.modo = p_modo
     and ((v.a_boa is not distinct from p_a_boa and v.a_ruim is not distinct from p_a_ruim
           and v.b_boa is not distinct from p_b_boa and v.b_ruim is not distinct from p_b_ruim)
       or (v.a_boa is not distinct from p_b_boa and v.a_ruim is not distinct from p_b_ruim
           and v.b_boa is not distinct from p_a_boa and v.b_ruim is not distinct from p_a_ruim));

  update public.alternativas set rating = least(5.5, greatest(0.5, rating + d)) where id = p_a_boa;
  update public.alternativas set rating = least(5.5, greatest(0.5, rating - d)) where id = p_a_ruim;
  update public.alternativas set rating = least(5.5, greatest(0.5, rating - d)) where id = p_b_boa;
  update public.alternativas set rating = least(5.5, greatest(0.5, rating + d)) where id = p_b_ruim;
  update public.alternativas set aparicoes = aparicoes + 1
   where id in (p_a_boa, p_a_ruim, p_b_boa, p_b_ruim);
  update public.alternativas set escolhas = escolhas + 1
   where id in (case when y = 1 then p_a_boa else p_b_boa end, case when y = 1 then p_a_ruim else p_b_ruim end);

  insert into public.votos (modo, a_boa, a_ruim, b_boa, b_ruim, escolha, p_a, jogador, sala)
  values (p_modo, p_a_boa, p_a_ruim, p_b_boa, p_b_ruim, p_escolha, pa, public._nome(p_jogador), left(p_sala, 4));

  return jsonb_build_object(
    'p_a', pa,
    'historico', jsonb_build_object('total', hist_total, 'a', hist_a),
    'ratings', (select jsonb_object_agg(a.id, a.rating) from public.alternativas a
                 where a.id in (p_a_boa, p_a_ruim, p_b_boa, p_b_ruim)));
end $$;

-- "Sem graça": sinalizações de três aparelhos diferentes tiram a alternativa do jogo.
create function public.sinalizar(p_id bigint, p_aparelho text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  n        integer;
  continua boolean;
begin
  perform public._limitar('sinalizar', 40, '1 day');
  select ativa into continua from public.alternativas where id = p_id for update;
  if not found then
    return;
  end if;
  insert into public.sinalizacoes (alternativa, aparelho)
  values (p_id, coalesce(public._aparelho(p_aparelho), 'desconhecido'))
  on conflict do nothing;
  select count(*) into n from public.sinalizacoes where alternativa = p_id;
  -- No máximo 20 saem por dia, para ninguém esvaziar o jogo; passando disso, a
  -- alternativa sai na próxima sinalização de outro dia.
  if continua and n >= 3 then
    continua := public._contar('retirar', 'todos', '1 day') > 20;
  end if;
  update public.alternativas set sinalizacoes = n, ativa = continua where id = p_id;
end $$;

-- Alternativa nova sugerida por um jogador: entra na média do tipo e os votos acertam a nota.
create function public.sugerir(p_tipo text, p_texto text, p_adulto boolean, p_autor text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  media double precision;
  nova  public.alternativas;
begin
  if p_tipo not in ('boa', 'ruim') or char_length(btrim(coalesce(p_texto, ''))) not between 3 and 220 then
    raise exception 'sugestão inválida';
  end if;
  perform public._limitar('sugerir', 40, '1 day');
  select coalesce(avg(a.rating), 3) into media from public.alternativas a where a.tipo = p_tipo and a.ativa;
  insert into public.alternativas (tipo, texto, nota_inicial, fonte, adulto, rating, autor)
  values (p_tipo, btrim(p_texto), round(media::numeric, 1), 'jogador', coalesce(p_adulto, false), media, public._nome(p_autor))
  returning * into nova;
  return to_jsonb(nova);
end $$;

-- Totais para a tela inicial (e para o keep-alive do projeto gratuito).
create function public.ping()
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'alternativas', (select count(*) from public.alternativas where ativa),
    'votos', (select count(*) from public.votos))
$$;

-- ---------------------------------------------------------------------------
-- Dilema do dia (vira à meia-noite do Rio)
-- ---------------------------------------------------------------------------

-- Alternativa para o dilema de um dia: nunca uma pesada, e de preferência uma que não
-- saiu nos últimos 60 dias. Com p_perto, procura uma de nota parecida com a dele.
create function public._sortear_do_dia(p_dia date, p_tipo text, p_perto bigint default null)
returns bigint language sql volatile set search_path = '' as $$
  select a.id
    from public.alternativas a
    left join public.alternativas perto on perto.id = p_perto
   where a.tipo = p_tipo and a.ativa and not a.adulto and a.id is distinct from p_perto
   order by exists (select 1 from public.dilemas_do_dia d
                     where d.dia > p_dia - 60 and a.id in (d.a_boa, d.a_ruim, d.b_boa, d.b_ruim)),
            coalesce(abs(a.rating - perto.rating), 0) + random() * 0.25
   limit 1
$$;
revoke execute on function public._sortear_do_dia(date, text, bigint) from public, anon, authenticated;

-- O dilema de hoje (sorteado na primeira visita do dia) e o resultado de ontem. O
-- placar de hoje só aparece para quem já votou.
create function public.dilema_do_dia(p_aparelho text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  hoje  date := (now() at time zone 'America/Sao_Paulo')::date;
  apar  text := public._aparelho(p_aparelho);
  d     public.dilemas_do_dia;
  o     public.dilemas_do_dia;
  meu   text;
begin
  select * into d from public.dilemas_do_dia where dia = hoje;
  if not found then
    d.dia := hoje;
    d.modo := (array['boas', 'ruins', 'misto'])[1 + (hoje - date '2026-01-01') % 3];
    if d.modo <> 'ruins' then
      d.a_boa := public._sortear_do_dia(hoje, 'boa');
      d.b_boa := public._sortear_do_dia(hoje, 'boa', d.a_boa);
    end if;
    if d.modo <> 'boas' then
      d.a_ruim := public._sortear_do_dia(hoje, 'ruim');
      d.b_ruim := public._sortear_do_dia(hoje, 'ruim', d.a_ruim);
    end if;
    insert into public.dilemas_do_dia select d.* on conflict do nothing;
    select * into d from public.dilemas_do_dia where dia = hoje;
  end if;
  select v.escolha into meu from public.votos_do_dia v where v.dia = hoje and v.aparelho = apar;
  select * into o from public.dilemas_do_dia where dia = hoje - 1;
  return jsonb_build_object(
    'dia', d.dia, 'modo', d.modo,
    'opcao_a', jsonb_build_object('boa', d.a_boa, 'ruim', d.a_ruim),
    'opcao_b', jsonb_build_object('boa', d.b_boa, 'ruim', d.b_ruim),
    'textos', (select jsonb_object_agg(a.id, a.texto) from public.alternativas a
                where a.id in (d.a_boa, d.a_ruim, d.b_boa, d.b_ruim, o.a_boa, o.a_ruim, o.b_boa, o.b_ruim)),
    'escolha', meu,
    'placar', case when meu is not null then public._placar_do_dia(hoje) end,
    'ontem', case when o.dia is not null then jsonb_build_object(
      'opcao_a', jsonb_build_object('boa', o.a_boa, 'ruim', o.a_ruim),
      'opcao_b', jsonb_build_object('boa', o.b_boa, 'ruim', o.b_ruim),
      'placar', public._placar_do_dia(o.dia)) end);
end $$;

create function public._placar_do_dia(p_dia date)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('total', count(*), 'a', count(*) filter (where escolha = 'a'))
    from public.votos_do_dia where dia = p_dia
$$;
revoke execute on function public._placar_do_dia(date) from public, anon, authenticated;

-- Um voto por aparelho; conta também para as notas. Se o dia virou enquanto a página
-- estava aberta, o voto não vale e volta o dilema novo.
create function public.votar_dia(p_dia date, p_escolha text, p_aparelho text, p_jogador text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d    public.dilemas_do_dia;
  apar text := public._aparelho(p_aparelho);
  n    integer;
begin
  if apar is null or p_escolha is null or p_escolha not in ('a', 'b') then
    raise exception 'voto inválido';
  end if;
  select * into d from public.dilemas_do_dia
   where dia = p_dia and dia = (now() at time zone 'America/Sao_Paulo')::date;
  if found and not exists (select 1 from public.votos_do_dia v where v.dia = d.dia and v.aparelho = apar) then
    -- O aparelho é só um código do navegador: sem limite por rede, dava para inventar votos.
    perform public._limitar('votar_dia', 200, '1 day');
    insert into public.votos_do_dia (dia, aparelho, escolha) values (d.dia, apar, p_escolha)
    on conflict do nothing;
    get diagnostics n = row_count;
    -- Alternativa tirada do jogo no meio do dia não mexe mais nas notas.
    if n = 1 and public._opcao_valida(d.modo, d.a_boa, d.a_ruim) and public._opcao_valida(d.modo, d.b_boa, d.b_ruim) then
      perform public.votar(d.modo, d.a_boa, d.a_ruim, d.b_boa, d.b_ruim, p_escolha, p_jogador);
    end if;
  end if;
  return public.dilema_do_dia(apar);
end $$;

-- ---------------------------------------------------------------------------
-- Salas (vários celulares no mesmo dilema)
-- ---------------------------------------------------------------------------

-- Quem comanda a sala: quem criou. Se essa pessoa sumir por 45 segundos, assume quem
-- está presente há mais tempo, até ela voltar.
create function public._comandante(p_codigo text)
returns text language sql stable set search_path = '' as $$
  select coalesce(
    (select j.jogador from public.sala_jogadores j
      where j.sala = s.codigo and j.visto_em > now() - interval '45 seconds'
      order by j.jogador = s.anfitriao desc, j.entrou_em, j.jogador limit 1),
    s.anfitriao)
    from public.salas s where s.codigo = p_codigo
$$;

-- Só quem comanda revela, pula, passa a rodada, troca de jogo ou encerra. Sem o aparelho
-- (página aberta antes desta regra existir), vale como antes: qualquer pessoa pode.
create function public._exigir_comando(p_codigo text, p_aparelho text)
returns void language plpgsql set search_path = '' as $$
declare
  apar text := public._aparelho(p_aparelho);
begin
  if apar is null then
    return;
  end if;
  update public.sala_jogadores set visto_em = now() where sala = p_codigo and aparelho = apar;
  if not exists (select 1 from public.sala_jogadores j
                  where j.sala = p_codigo and j.jogador = public._comandante(p_codigo)
                    and (j.aparelho is null or j.aparelho = apar)) then
    raise exception 'só quem comanda';
  end if;
end $$;

revoke execute on function public._comandante(text) from public, anon, authenticated;
revoke execute on function public._exigir_comando(text, text) from public, anon, authenticated;

-- Além de devolver o estado, revela a rodada quando todos os presentes já votaram. Como
-- todo celular consulta a sala, quem fecha o jogo sem votar não prende a rodada.
create function public.estado_sala(p_codigo text, p_jogador text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.salas;
begin
  select * into s from public.salas where codigo = upper(p_codigo);
  if not found then
    return null;
  end if;
  if public._nome(p_jogador) is not null then
    update public.sala_jogadores set visto_em = now()
     where sala = s.codigo and jogador = public._nome(p_jogador);
  end if;
  if s.rodada > 0 and not s.revelada
     and exists (select 1 from public.sala_votos v where v.sala = s.codigo and v.rodada = s.rodada)
     and not exists (
       select 1 from public.sala_jogadores j
        where j.sala = s.codigo and j.visto_em > now() - interval '45 seconds'
          and not exists (select 1 from public.sala_votos v
                           where v.sala = s.codigo and v.rodada = s.rodada and v.jogador = j.jogador)) then
    update public.salas set revelada = true, atualizada_em = now()
     where codigo = s.codigo and rodada = s.rodada;
    select * into s from public.salas where codigo = s.codigo;
  end if;
  return jsonb_build_object(
    'codigo', s.codigo, 'modo', s.modo, 'familia', s.familia, 'anfitriao', s.anfitriao,
    'rodada', s.rodada, 'opcao_a', s.opcao_a, 'opcao_b', s.opcao_b,
    'revelada', s.revelada, 'p_a', s.p_a,
    'total_rodadas', s.total_rodadas, 'inicio_partida', s.inicio_partida, 'encerrada', s.encerrada,
    'puladas', s.puladas, 'comanda', public._comandante(s.codigo),
    'jogadores', coalesce((select jsonb_agg(jsonb_build_object(
                     'nome', j.jogador, 'ativo', j.visto_em > now() - interval '45 seconds') order by j.jogador)
                   from public.sala_jogadores j where j.sala = s.codigo), '[]'::jsonb),
    'votos', coalesce((select jsonb_agg(jsonb_build_object(
                     'jogador', v.jogador, 'escolha', case when s.revelada then v.escolha end) order by v.criado_em)
                   from public.sala_votos v where v.sala = s.codigo and v.rodada = s.rodada), '[]'::jsonb));
end $$;

create function public.criar_sala(p_modo text, p_familia boolean, p_jogador text, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cod  text;
  nome text := public._nome(p_jogador);
begin
  if nome is null or p_modo not in ('boas', 'ruins', 'misto') then
    raise exception 'sala inválida';
  end if;
  perform public._limitar('criar_sala', 40, '1 hour');
  delete from public.salas where atualizada_em < now() - interval '2 days';
  loop
    cod := '';
    for i in 1..4 loop
      cod := cod || substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + floor(random() * 24)::int, 1);
    end loop;
    exit when not exists (select 1 from public.salas where codigo = cod);
  end loop;
  insert into public.salas (codigo, modo, familia, anfitriao) values (cod, p_modo, coalesce(p_familia, false), nome);
  insert into public.sala_jogadores (sala, jogador, aparelho) values (cod, nome, public._aparelho(p_aparelho));
  return public.estado_sala(cod, nome);
end $$;

-- Um nome por aparelho em cada sala. Quem saiu do ar há mais de 45 segundos perde
-- a reserva do nome, para a pessoa poder voltar por outro navegador.
create function public.entrar_sala(p_codigo text, p_jogador text, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  nome text := public._nome(p_jogador);
  apar text := public._aparelho(p_aparelho);
begin
  -- Trava a sala, para dois nomes iguais não entrarem no mesmo instante.
  perform 1 from public.salas where codigo = upper(p_codigo) for update;
  if nome is null or not found then
    return null;
  end if;
  if exists (select 1 from public.sala_jogadores j
              where j.sala = upper(p_codigo) and lower(j.jogador) = lower(nome)
                and j.aparelho is not null and j.aparelho is distinct from apar
                and j.visto_em > now() - interval '45 seconds') then
    raise exception 'nome em uso';
  end if;
  perform public._limitar('entrar_sala', 400, '1 hour');
  if (select count(*) from public.sala_jogadores j where j.sala = upper(p_codigo) and j.jogador <> nome) >= 50 then
    raise exception 'sala cheia';
  end if;
  insert into public.sala_jogadores (sala, jogador, aparelho) values (upper(p_codigo), nome, apar)
  on conflict (sala, jogador) do update
     set visto_em = now(), aparelho = coalesce(excluded.aparelho, public.sala_jogadores.aparelho);
  return public.estado_sala(p_codigo, nome);
end $$;

-- Sai da sala: some da lista de todo mundo. Só o aparelho dono do nome consegue tirá-lo.
create function public.sair_sala(p_codigo text, p_jogador text, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.salas;
begin
  select * into s from public.salas where codigo = upper(p_codigo) for update;
  if not found then
    return null;
  end if;
  delete from public.sala_jogadores j
   where j.sala = s.codigo and j.jogador = public._nome(p_jogador)
     and (j.aparelho is null or j.aparelho = public._aparelho(p_aparelho));
  if not found then
    return public.estado_sala(s.codigo);
  end if;
  -- Quem comandava e saiu passa a sala para quem está há mais tempo.
  update public.salas set anfitriao = coalesce(
      (select j.jogador from public.sala_jogadores j where j.sala = s.codigo
        order by j.visto_em > now() - interval '45 seconds' desc, j.entrou_em, j.jogador limit 1), anfitriao)
   where codigo = s.codigo and anfitriao = public._nome(p_jogador);
  return public.estado_sala(s.codigo);
end $$;

-- Só avança a partir de uma rodada revelada, se ninguém avançou antes (p_rodada é a rodada que o cliente estava vendo)
-- e se a partida ainda não chegou ao total de rodadas.
-- p_a/p_b vão qualificados com o nome da função porque salas também tem a coluna p_a.
create function public.nova_rodada(p_codigo text, p_rodada integer, p_a jsonb, p_b jsonb, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.salas;
begin
  select * into s from public.salas where codigo = upper(p_codigo) for update;
  if not found then
    return null;
  end if;
  perform public._exigir_comando(s.codigo, p_aparelho);
  if s.rodada = p_rodada
     and not s.encerrada
     and (s.rodada = 0 or (s.revelada and s.rodada - s.inicio_partida + 1 - s.puladas < s.total_rodadas))
     and public._opcao_valida(s.modo, (nova_rodada.p_a->>'boa')::bigint, (nova_rodada.p_a->>'ruim')::bigint)
     and public._opcao_valida(s.modo, (nova_rodada.p_b->>'boa')::bigint, (nova_rodada.p_b->>'ruim')::bigint) then
    perform public._limitar('rodada', 600, '1 hour');
    update public.salas
       set rodada = rodada + 1, opcao_a = public._opcao(nova_rodada.p_a), opcao_b = public._opcao(nova_rodada.p_b),
           revelada = false, p_a = null, atualizada_em = now()
     where codigo = s.codigo;
    insert into public.sala_rodadas (sala, rodada, opcao_a, opcao_b)
    values (s.codigo, s.rodada + 1, public._opcao(nova_rodada.p_a), public._opcao(nova_rodada.p_b));
  end if;
  return public.estado_sala(s.codigo);
end $$;

-- Começa uma partida com o número de rodadas escolhido. Com p_modo, troca o jogo da sala, e
-- vale também no meio de uma partida, que fica para trás.
create function public.nova_partida(p_codigo text, p_rodada integer, p_total integer, p_a jsonb, p_b jsonb,
  p_modo text default null, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.salas;
  modo_novo text;
begin
  select * into s from public.salas where codigo = upper(p_codigo) for update;
  if not found then
    return null;
  end if;
  modo_novo := coalesce(p_modo, s.modo);
  perform public._exigir_comando(s.codigo, p_aparelho);
  if s.rodada = p_rodada
     and (s.rodada = 0 or s.encerrada or p_modo is not null)
     and modo_novo in ('boas', 'ruins', 'misto')
     and p_total between 3 and 30
     and public._opcao_valida(modo_novo, (nova_partida.p_a->>'boa')::bigint, (nova_partida.p_a->>'ruim')::bigint)
     and public._opcao_valida(modo_novo, (nova_partida.p_b->>'boa')::bigint, (nova_partida.p_b->>'ruim')::bigint) then
    perform public._limitar('rodada', 600, '1 hour');
    update public.salas
       set rodada = rodada + 1, inicio_partida = rodada + 1, total_rodadas = p_total, encerrada = false,
           modo = modo_novo, puladas = 0,
           opcao_a = public._opcao(nova_partida.p_a), opcao_b = public._opcao(nova_partida.p_b),
           revelada = false, p_a = null, atualizada_em = now()
     where codigo = s.codigo;
    insert into public.sala_rodadas (sala, rodada, opcao_a, opcao_b)
    values (s.codigo, s.rodada + 1, public._opcao(nova_partida.p_a), public._opcao(nova_partida.p_b));
  end if;
  return public.estado_sala(s.codigo);
end $$;

-- Troca o dilema de uma rodada ainda não revelada. A pulada ganha outro número de rodada, para
-- um voto atrasado nela não cair no dilema novo, mas não conta no total nem no resultado.
create function public.pular_rodada(p_codigo text, p_rodada integer, p_a jsonb, p_b jsonb, p_aparelho text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.salas;
begin
  select * into s from public.salas where codigo = upper(p_codigo) for update;
  if not found then
    return null;
  end if;
  perform public._exigir_comando(s.codigo, p_aparelho);
  if s.rodada = p_rodada and s.rodada > 0 and not s.revelada and not s.encerrada
     and public._opcao_valida(s.modo, (pular_rodada.p_a->>'boa')::bigint, (pular_rodada.p_a->>'ruim')::bigint)
     and public._opcao_valida(s.modo, (pular_rodada.p_b->>'boa')::bigint, (pular_rodada.p_b->>'ruim')::bigint) then
    perform public._limitar('rodada', 600, '1 hour');
    update public.sala_rodadas set pulada = true where sala = s.codigo and rodada = s.rodada;
    update public.salas
       set rodada = rodada + 1, puladas = puladas + 1,
           opcao_a = public._opcao(pular_rodada.p_a), opcao_b = public._opcao(pular_rodada.p_b),
           p_a = null, atualizada_em = now()
     where codigo = s.codigo;
    insert into public.sala_rodadas (sala, rodada, opcao_a, opcao_b)
    values (s.codigo, s.rodada + 1, public._opcao(pular_rodada.p_a), public._opcao(pular_rodada.p_b));
  end if;
  return public.estado_sala(s.codigo);
end $$;

-- Voto dentro da sala: vale um por jogador por rodada, conta também no placar geral,
-- e a rodada se revela sozinha quando todos os presentes votaram (estado_sala). Depois de revelada
-- a rodada não aceita mais voto.
create function public.votar_sala(p_codigo text, p_rodada integer, p_jogador text, p_escolha text, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s    public.salas;
  nome text := public._nome(p_jogador);
  r    jsonb;
  n    integer;
begin
  select * into s from public.salas where codigo = upper(p_codigo) for update;
  if not found or nome is null or s.rodada <> p_rodada or s.opcao_a is null or s.revelada
     or p_escolha not in ('a', 'b') then
    return public.estado_sala(p_codigo, nome);
  end if;
  if exists (select 1 from public.sala_jogadores j
              where j.sala = s.codigo and j.jogador = nome
                and j.aparelho <> public._aparelho(p_aparelho)) then
    raise exception 'nome em uso';
  end if;
  insert into public.sala_votos (sala, rodada, jogador, escolha) values (s.codigo, s.rodada, nome, p_escolha)
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 1 then
    r := public.votar(s.modo, (s.opcao_a->>'boa')::bigint, (s.opcao_a->>'ruim')::bigint,
                      (s.opcao_b->>'boa')::bigint, (s.opcao_b->>'ruim')::bigint, p_escolha, nome, s.codigo);
    update public.salas set p_a = coalesce(p_a, (r->>'p_a')::double precision), atualizada_em = now()
     where codigo = s.codigo;
  end if;
  return public.estado_sala(s.codigo, nome);
end $$;

create function public.revelar(p_codigo text, p_rodada integer, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public._exigir_comando(upper(p_codigo), p_aparelho);
  update public.salas set revelada = true, atualizada_em = now()
   where codigo = upper(p_codigo) and rodada = p_rodada;
  return public.estado_sala(p_codigo);
end $$;

-- Fecha a partida depois de uma rodada revelada: todo mundo vai para o resultado.
create function public.encerrar(p_codigo text, p_rodada integer, p_aparelho text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public._exigir_comando(upper(p_codigo), p_aparelho);
  update public.salas set encerrada = true, atualizada_em = now()
   where codigo = upper(p_codigo) and rodada = p_rodada and rodada > 0 and revelada;
  return public.estado_sala(p_codigo);
end $$;

-- Rodadas da partida atual com os votos na ordem em que chegaram (a rodada em
-- andamento só entra depois de revelada).
create function public.resultado_sala(p_codigo text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'rodada', r.rodada, 'opcao_a', r.opcao_a, 'opcao_b', r.opcao_b,
           'votos', coalesce((select jsonb_agg(jsonb_build_object('jogador', v.jogador, 'escolha', v.escolha) order by v.criado_em)
                              from public.sala_votos v where v.sala = r.sala and v.rodada = r.rodada), '[]'::jsonb))
         order by r.rodada), '[]'::jsonb)
    from public.salas s
    join public.sala_rodadas r on r.sala = s.codigo
   where s.codigo = upper(p_codigo)
     and r.rodada >= s.inicio_partida
     and not r.pulada
     and (r.rodada < s.rodada or s.revelada)
$$;
