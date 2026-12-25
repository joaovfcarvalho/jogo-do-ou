// Telas, jogo solo e salas. Os dados vêm do Supabase (js/api.js) e os pares
// são montados por js/pareamento.js.
(function () {
  'use strict';

  var MODOS = { boas: 'Boa ou boa', ruins: 'Ruim ou ruim', misto: 'Boa com ruim' };
  var LEMBRAR = 80;          // ids recentes que não voltam logo
  var INTERVALO_SALA = 1500; // ms entre consultas da sala

  var estado = {
    jogador: ler('jogador', ''),
    aparelho: codigoDoAparelho(),
    familia: ler('familia', false),
    equilibrado: ler('equilibrado', true),
    lista: [],
    porId: new Map(),
    carregado: null,
    recentes: [],
    // solo
    modo: ler('modo', 'boas'), par: null, votando: false, votado: false,
    // sala
    dia: null,
    rodadas: ler('rodadas', 10),
    sala: null, salaCodigo: null, salaTimer: null, salaOcupada: false,
    salaRodada: -1, salaRevelada: false, salaMeuVoto: null, salaFim: null,
    // o que quem comanda escolheu para a próxima partida, e se está com essa tela aberta
    salaModo: null, salaTrocando: false
  };

  // ---------------------------------------------------------------- utilitários

  function $(sel) { return document.querySelector(sel); }

  function el(tag, classe, texto) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  }

  function ler(chave, padrao) {
    try {
      var v = localStorage.getItem('jdo:' + chave);
      return v === null ? padrao : JSON.parse(v);
    } catch (e) { return padrao; }
  }

  function gravar(chave, valor) {
    try { localStorage.setItem('jdo:' + chave, JSON.stringify(valor)); } catch (e) { /* modo privado */ }
  }

  // Código sorteado uma vez por navegador: separa duas pessoas com o mesmo nome.
  function codigoDoAparelho() {
    var cod = ler('aparelho', null);
    if (typeof cod !== 'string' || !cod) {
      cod = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
      gravar('aparelho', cod);
    }
    return cod;
  }

  function nomeEmUso(e) { return /nome em uso/.test(e.message); }

  // O banco limita o uso por rede; nesse caso conferir a internet não resolve.
  function explicar(e, padrao) {
    if (/muitas tentativas/.test(e.message)) return 'Muita coisa em pouco tempo nesta rede. Tente de novo mais tarde.';
    if (/só quem comanda/.test(e.message)) return 'Agora quem comanda a sala é outra pessoa.';
    if (/sala cheia/.test(e.message)) return 'Esta sala está cheia. Crie outra.';
    return padrao;
  }

  var avisoTimer = null;
  function avisar(msg, erro) {
    var a = $('#aviso');
    a.textContent = msg;
    a.classList.toggle('erro', !!erro);
    a.hidden = false;
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(function () { a.hidden = true; }, erro ? 5000 : 3000);
  }

  function pct(x) { return Math.round(x * 100) + '%'; }
  function numero(n) { return Number(n).toLocaleString('pt-BR'); }
  function plural(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }
  function nota(x) { return x.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
  function trecho(texto) {
    var palavras = texto.split(/\s+/);
    return '“' + (palavras.length <= 5 ? texto : palavras.slice(0, 5).join(' ') + '…') + '”';
  }

  // Como chamar um lado do dilema num texto: pelo começo da alternativa (a boa, no misto).
  // Sem a alternativa na lista (tirada do jogo depois), devolve null.
  function nomeDoLado(par, lado) {
    var o = par[lado];
    var alt = estado.porId.get(o.boa != null ? o.boa : o.ruim);
    return alt ? trecho(alt.texto) : null;
  }

  // O banco guarda as opções em JSON; os ids voltam como texto ou número.
  function parDaSala(opcaoA, opcaoB) {
    function ids(o) {
      return { boa: o.boa != null ? Number(o.boa) : null, ruim: o.ruim != null ? Number(o.ruim) : null };
    }
    return { a: ids(opcaoA), b: ids(opcaoB) };
  }

  // Botões lado a lado em que só um fica marcado.
  function marcarSegmento(sel, valor) {
    document.querySelectorAll(sel + ' button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.valor === String(valor)));
    });
  }

  function ligarSegmento(sel, aoEscolher) {
    document.querySelectorAll(sel + ' button').forEach(function (b) {
      b.addEventListener('click', function () { aoEscolher(b.dataset.valor); });
    });
  }

  // Versão do estado da sala, para ignorar respostas que chegam fora de ordem.
  function versaoSala(st) {
    return st.rodada * 100000 + (st.encerrada ? 20000 : 0) + (st.revelada ? 10000 : 0) + st.votos.length;
  }

  // ---------------------------------------------------------------- dados

  function carregar(forcar) {
    if (estado.carregado && !forcar) return estado.carregado;
    estado.carregado = Api.alternativas().then(function (lista) {
      estado.lista = lista;
      estado.porId = new Map(lista.map(function (a) { return [a.id, a]; }));
    }).catch(function (e) {
      estado.carregado = null;
      throw e;
    });
    return estado.carregado;
  }

  function pool(familia) {
    var boas = [], ruins = [];
    estado.lista.forEach(function (a) {
      if (familia && a.adulto) return;
      (a.tipo === 'boa' ? boas : ruins).push(a);
    });
    return { boas: boas, ruins: ruins };
  }

  function lembrar(par) {
    [par.a.boa, par.a.ruim, par.b.boa, par.b.ruim].forEach(function (id) {
      if (id != null) estado.recentes.push(id);
    });
    if (estado.recentes.length > LEMBRAR) estado.recentes = estado.recentes.slice(-LEMBRAR);
  }

  function atualizarNotas(ratings) {
    Object.keys(ratings || {}).forEach(function (id) {
      var a = estado.porId.get(Number(id));
      if (a) { a.rating = ratings[id]; a.aparicoes += 1; }
    });
  }

  function idsDoPar(par) {
    return [par.a.boa, par.a.ruim, par.b.boa, par.b.ruim].filter(function (id) { return id != null; });
  }

  // ---------------------------------------------------------------- o dilema

  // textos: id -> texto, quando o dilema já vem com eles (o do dia); senão usa a lista.
  function montarDilema(container, modo, par, aoEscolher, textos) {
    function texto(id) { return textos ? textos[id] : estado.porId.get(id).texto; }
    container.dataset.estado = 'votando';
    container.innerHTML = '';
    ['a', 'b'].forEach(function (lado, i) {
      if (i === 1) {
        var ou = el('div', 'ou', 'ou');
        ou.setAttribute('aria-hidden', 'true');
        container.appendChild(ou);
      }
      var opcao = par[lado];
      var botao = el('button', 'opcao opcao-' + lado);
      botao.type = 'button';
      botao.dataset.lado = lado;
      if (modo === 'misto') {
        var ganha = el('span', 'opcao-parte');
        ganha.appendChild(el('span', 'opcao-rotulo', 'Ganha'));
        ganha.appendChild(document.createTextNode(texto(opcao.boa)));
        var mas = el('span', 'opcao-parte');
        mas.appendChild(el('span', 'opcao-rotulo', 'Mas'));
        mas.appendChild(document.createTextNode(texto(opcao.ruim)));
        botao.appendChild(ganha);
        botao.appendChild(mas);
      } else {
        var id = opcao.boa != null ? opcao.boa : opcao.ruim;
        botao.appendChild(el('span', 'opcao-parte', texto(id)));
      }
      botao.appendChild(el('span', 'opcao-pct'));
      botao.appendChild(el('span', 'opcao-nomes'));
      botao.appendChild(el('span', 'marcador', 'Você'));
      botao.addEventListener('click', function () {
        if (container.dataset.estado === 'votando') aoEscolher(lado);
      });
      container.appendChild(botao);
    });
  }

  function marcarEscolha(container, lado) {
    container.querySelectorAll('.opcao').forEach(function (b) {
      b.classList.toggle('escolhida', b.dataset.lado === lado);
    });
  }

  // info: { pctA, escolha } e, na sala, { nomesA, nomesB }: aí mostra quem foi em cada lado.
  function revelarDilema(container, info) {
    var botoes = container.querySelectorAll('.opcao');
    botoes.forEach(function (b) {
      var lado = b.dataset.lado;
      var p = lado === 'a' ? info.pctA : 1 - info.pctA;
      b.style.setProperty('--pct', p.toFixed(3));
      var nomes = lado === 'a' ? info.nomesA : info.nomesB;
      b.querySelector('.opcao-pct').textContent = nomes ? '' : pct(p);
      var caixa = b.querySelector('.opcao-nomes');
      caixa.innerHTML = '';
      if (nomes) caixa.appendChild(el('span', 'opcao-votos', nomes.length));
      (nomes || []).forEach(function (n) { caixa.appendChild(el('span', 'opcao-nome', n)); });
      b.setAttribute('aria-disabled', 'true');
    });
    if (info.escolha) marcarEscolha(container, info.escolha);
    // Um quadro depois, para a barra animar a partir de zero.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { container.dataset.estado = 'revelado'; });
    });
  }

  // ---------------------------------------------------------------- telas

  var TELAS = ['inicio', 'jogo', 'dia', 'entrar', 'sala', 'ranking', 'sugerir'];

  function mostrar(nome) {
    TELAS.forEach(function (t) { $('#tela-' + t).hidden = t !== nome; });
    if (nome !== 'sala') pararSala();
    document.body.classList.toggle('na-sala', nome === 'sala');
    window.scrollTo(0, 0);
  }

  function rota() {
    var h = decodeURIComponent(location.hash.replace(/^#/, ''));
    var partes = h.split('/');
    if (partes[0] === 'jogo') return abrirJogo(MODOS[partes[1]] ? partes[1] : estado.modo);
    if (partes[0] === 'sala' && /^[A-Za-z]{4}$/.test(partes[1] || '')) return abrirSala(partes[1].toUpperCase());
    if (partes[0] === 'dia') return abrirDia();
    if (partes[0] === 'ranking') return abrirRanking();
    if (partes[0] === 'sugerir') return mostrar('sugerir');
    abrirInicio();
  }

  function abrirInicio() {
    mostrar('inicio');
    $('#nome').value = estado.jogador;
    $('#familia').checked = estado.familia;
    $('#equilibrado').checked = estado.equilibrado;
    Api.totais().then(function (t) {
      $('#totais').textContent = numero(t.alternativas) + ' alternativas e ' + numero(t.votos) +
        (t.votos === 1 ? ' voto' : ' votos') + ' até agora.';
    }).catch(function () {
      $('#totais').textContent = 'Sem conexão com o banco do jogo agora. Confira a internet.';
    });
  }

  // ---------------------------------------------------------------- solo

  async function abrirJogo(modo) {
    mostrar('jogo');
    estado.modo = MODOS[modo] ? modo : 'boas';
    gravar('modo', estado.modo);
    marcarSegmento('#modo-solo', estado.modo);
    $('#dilema-solo').innerHTML = '';
    $('#pular').hidden = true;
    $('#proxima').hidden = true;
    $('#resultado-solo').textContent = 'Carregando as alternativas…';
    try {
      await carregar();
    } catch (e) {
      $('#resultado-solo').textContent = 'Não deu para carregar as alternativas. Confira a internet e abra o jogo de novo.';
      return;
    }
    novoParSolo();
  }

  function novoParSolo() {
    var par = Pareamento.proximoPar(estado.modo, pool(estado.familia), estado.porId, {
      equilibrado: estado.equilibrado, recentes: new Set(estado.recentes)
    });
    var res = $('#resultado-solo');
    $('#proxima').hidden = true;
    $('#pular').hidden = !par;
    if (!par) {
      $('#dilema-solo').innerHTML = '';
      res.textContent = 'Não há alternativas suficientes neste modo. Desligue o modo família ou sugira novas.';
      return;
    }
    estado.par = par;
    estado.votado = false;
    lembrar(par);
    montarDilema($('#dilema-solo'), estado.modo, par, escolherSolo);
    res.textContent = '';
  }

  async function escolherSolo(lado) {
    if (estado.votando || estado.votado) return;
    estado.votando = true;
    var par = estado.par;
    marcarEscolha($('#dilema-solo'), lado);
    try {
      var r = await Api.votar(estado.modo, par, lado, estado.jogador || null);
      estado.votado = true;
      atualizarNotas(r.ratings);
      revelarDilema($('#dilema-solo'), { pctA: r.p_a, escolha: lado });
      escreverResultadoSolo(par, lado, r);
      $('#pular').hidden = true;
      $('#proxima').hidden = false;
      $('#proxima').focus({ preventScroll: true });
    } catch (e) {
      marcarEscolha($('#dilema-solo'), null);
      avisar(explicar(e, 'O voto não foi registrado. Confira a internet e toque de novo.'), true);
    } finally {
      estado.votando = false;
    }
  }

  // Troca o par sem votar: as notas não mudam e as alternativas demoram a voltar.
  function pularSolo() {
    if (estado.votando || estado.votado) return;
    novoParSolo();
  }

  function escreverResultadoSolo(par, lado, r) {
    var res = $('#resultado-solo');
    res.innerHTML = '';
    var p = lado === 'a' ? r.p_a : 1 - r.p_a;
    var frase;
    if (Math.abs(r.p_a - 0.5) < 0.07) frase = 'Dilema dos bons: as notas previam quase meio a meio.';
    else if (p < 0.3) frase = 'Contra a maré: pelas notas, só ' + pct(p) + ' iriam nessa.';
    else if (p > 0.7) frase = 'Com a maioria: pelas notas, ' + pct(p) + ' iriam nessa.';
    else frase = 'Pelas notas, ' + pct(p) + ' iriam nessa.';
    res.appendChild(el('p', null, frase));

    var h = r.historico || { total: 0, a: 0 };
    if (h.total > 0) {
      var iguais = (lado === 'a' ? h.a : h.total - h.a) + 1;
      res.appendChild(el('p', null, 'Neste mesmo par, ' + iguais + ' de ' + (h.total + 1) +
        ' pessoas escolheram igual a você.'));
    }

    var linha = el('p');
    linha.appendChild(document.createTextNode('Alguma sem graça? '));
    idsDoPar(par).forEach(function (id) {
      var alt = estado.porId.get(id);
      var b = el('button', 'sinalizar', trecho(alt.texto));
      b.type = 'button';
      b.title = alt.texto;
      b.addEventListener('click', function () {
        b.disabled = true;
        Api.sinalizar(id, estado.aparelho).then(function () {
          b.textContent = 'anotado';
        }).catch(function (e) {
          b.disabled = false;
          avisar(explicar(e, 'Não deu para anotar agora. Tente de novo.'), true);
        });
      });
      linha.appendChild(b);
    });
    res.appendChild(linha);
  }

  // ---------------------------------------------------------------- dilema do dia

  async function abrirDia() {
    mostrar('dia');
    estado.dia = null;
    $('#dilema-dia').innerHTML = '';
    $('#ontem').hidden = true;
    $('#convidar-dia').hidden = true;
    $('#resultado-dia').textContent = 'Carregando o dilema de hoje…';
    try {
      desenharDia(await Api.dilemaDoDia(estado.aparelho));
    } catch (e) {
      $('#resultado-dia').textContent = 'Não deu para carregar o dilema de hoje. Confira a internet e abra de novo.';
    }
  }

  function desenharDia(d) {
    estado.dia = d;
    var caixa = $('#dilema-dia');
    montarDilema(caixa, d.modo, parDaSala(d.opcao_a, d.opcao_b), votarNoDia, d.textos);
    $('#data-dia').textContent = d.dia.split('-').reverse().slice(0, 2).join('/');
    $('#convidar-dia').hidden = false;
    if (d.escolha) mostrarPlacarDia(d);
    else $('#resultado-dia').textContent = 'Vote para ver o que a galera escolheu.';

    var o = d.ontem;
    $('#ontem').hidden = !(o && o.placar.total);
    if (o && o.placar.total) {
      var par = parDaSala(o.opcao_a, o.opcao_b), t = o.placar.total, a = o.placar.a;
      var lado = a * 2 >= t ? 'a' : 'b';
      $('#ontem-texto').textContent = a * 2 === t
        ? textoDoLado(par.a, d.textos) + ' ou ' + textoDoLado(par.b, d.textos) + ': deu empate, com ' + plural(t, 'voto', 'votos') + '.'
        : pct(Math.max(a, t - a) / t) + ' foram de ' + textoDoLado(par[lado], d.textos) + ', contra ' +
          textoDoLado(par[lado === 'a' ? 'b' : 'a'], d.textos) + ' (' + plural(t, 'voto', 'votos') + ').';
    }
  }

  function textoDoLado(opcao, textos) {
    return [opcao.boa, opcao.ruim].filter(function (id) { return id != null; })
      .map(function (id) { return '“' + textos[id] + '”'; }).join(' com ');
  }

  function mostrarPlacarDia(d) {
    var total = d.placar.total, a = d.placar.a;
    var iguais = d.escolha === 'a' ? a : total - a;
    revelarDilema($('#dilema-dia'), { pctA: a / total, escolha: d.escolha });
    $('#resultado-dia').textContent = (total === 1 ? 'Você abriu a votação de hoje. Chame a galera.'
      : iguais === total ? 'Até agora, os ' + total + ' votos são iguais ao seu.'
      : iguais === 1 ? 'Só você foi nessa, entre ' + total + ' votos.'
      : iguais + ' de ' + total + ' votos são iguais ao seu.') + ' Amanhã tem outro.';
  }

  async function votarNoDia(lado) {
    var antes = estado.dia;
    if (!antes || antes.escolha || estado.votando) return;
    estado.votando = true;
    marcarEscolha($('#dilema-dia'), lado);
    try {
      var d = await Api.votarDia(antes.dia, lado, estado.aparelho, estado.jogador || null);
      if (d.dia !== antes.dia) {
        desenharDia(d);
        avisar('Virou o dia: este é o dilema novo.');
      } else {
        estado.dia = d;
        mostrarPlacarDia(d);
      }
    } catch (e) {
      marcarEscolha($('#dilema-dia'), null);
      avisar(explicar(e, 'O voto não foi registrado. Confira a internet e toque de novo.'), true);
    } finally {
      estado.votando = false;
    }
  }

  // ---------------------------------------------------------------- sala

  // Quem cria a sala ou chega pelo convite sem nome (ou com um já usado) escolhe um aqui.
  // Sem código, é para criar.
  function pedirNome(codigo, motivo) {
    mostrar('entrar');
    estado.salaPendente = codigo;
    $('#titulo-entrar').textContent = codigo ? 'Entrar na sala ' + codigo : 'Criar sala';
    $('#botao-entrar').textContent = codigo ? 'Entrar na sala' : 'Criar sala';
    $('#entrar-motivo').textContent = motivo || 'Escreva seu nome para a galera saber quem é você.';
    $('#nome-entrar').value = estado.jogador;
    $('#nome-entrar').focus();
  }

  async function criarSala() {
    if (!estado.jogador) { pedirNome(null); return; }
    var botoes = [$('#jogar-galera'), $('#botao-entrar')];
    botoes.forEach(function (b) { b.disabled = true; });
    try {
      var st = await Api.criarSala(estado.modo, estado.familia, estado.jogador, estado.aparelho);
      location.hash = '#sala/' + st.codigo;
    } catch (e) {
      avisar(explicar(e, 'Não deu para criar a sala. Confira a internet e tente de novo.'), true);
    } finally {
      botoes.forEach(function (b) { b.disabled = false; });
    }
  }

  async function abrirSala(codigo) {
    if (!estado.jogador) { pedirNome(codigo); return; }
    mostrar('sala');
    estado.salaRodada = -1;
    estado.salaRevelada = false;
    estado.salaMeuVoto = null;
    estado.salaVersao = -1;
    estado.salaFim = null;
    estado.sala = null;
    estado.salaModo = null;
    estado.salaTrocando = false;
    $('#sala-codigo').textContent = 'Sala ' + codigo;
    $('#dilema-sala').innerHTML = '';
    esconderControles();
    escreverPe('Entrando na sala…');
    try {
      await carregar();
      var st = await Api.entrarSala(codigo, estado.jogador, estado.aparelho);
      if (!st) {
        avisar('Sala ' + codigo + ' não encontrada. Confira o código.', true);
        location.hash = '#inicio';
        return;
      }
      estado.salaCodigo = st.codigo;
      await aplicarSala(st);
      pararSala();
      estado.salaTimer = setInterval(consultarSala, INTERVALO_SALA);
      manterAcesa();
    } catch (e) {
      if (nomeEmUso(e)) {
        pedirNome(codigo, 'Já tem ' + estado.jogador + ' nesta sala. Escolha outro nome.');
        return;
      }
      escreverPe(explicar(e, 'Não deu para entrar na sala. Confira a internet e abra o link de novo.'));
    }
  }

  function pararSala() {
    if (estado.salaTimer) clearInterval(estado.salaTimer);
    estado.salaTimer = null;
    if (telaAcesa) telaAcesa.release().catch(function () { /* já apagou */ });
    telaAcesa = null;
  }

  // Na sala a tela não apaga sozinha: celular apagado conta como ausente depois de 45
  // segundos. Onde o navegador não tem isso, o jogo segue igual.
  var telaAcesa = null;
  async function manterAcesa() {
    if (!navigator.wakeLock || document.hidden) return;
    try {
      var trava = await navigator.wakeLock.request('screen');
      if (estado.salaTimer) telaAcesa = trava; else trava.release();
    } catch (e) { /* bateria fraca ou sem permissão */ }
  }

  async function consultarSala() {
    if (document.hidden || estado.salaOcupada || !estado.salaCodigo) return;
    estado.salaOcupada = true;
    try {
      var st = await Api.estadoSala(estado.salaCodigo, estado.jogador);
      if (st) await aplicarSala(st);
    } catch (e) {
      /* tenta de novo na próxima volta */
    } finally {
      estado.salaOcupada = false;
    }
  }

  function escreverPe(texto) {
    var pe = $('#resultado-sala');
    if (pe.textContent !== texto) pe.textContent = texto; // sem repetir para o leitor de tela
  }

  var CONTROLES = ['#sala-comecar', '#sala-de-novo', '#sala-proxima', '#sala-ver',
    '#sala-pular', '#sala-revelar', '#sala-terminar', '#trocar-jogo', '#voltar-partida'];

  function esconderControles() {
    CONTROLES.concat('#sala-espera', '#sala-fim').forEach(function (s) { $(s).hidden = true; });
    $('#sair-sala').hidden = false;
  }

  async function aplicarSala(st) {
    if (versaoSala(st) < estado.salaVersao) return;
    var antes = estado.sala;
    if (st.rodada !== estado.salaRodada && st.rodada > 0) {
      // Alguém pode ter sugerido alternativas depois que esta tela carregou.
      var ids = idsDoPar(parDaSala(st.opcao_a, st.opcao_b));
      if (ids.some(function (id) { return !estado.porId.has(id); })) await carregar(true);
    }
    estado.salaVersao = versaoSala(st);
    estado.sala = st;
    if (antes) avisarMudancas(antes, st);
    if (st.rodada !== estado.salaRodada) novaRodadaNaTela(st);
    desenharSala();
  }

  // O que mudou por decisão de outra pessoa e não dá para entender só olhando a tela.
  function avisarMudancas(antes, st) {
    if (st.comanda !== antes.comanda && st.comanda === estado.jogador) avisar('Agora você comanda a sala.');
    if (st.comanda === estado.jogador) return;
    if (antes.rodada === 0 && st.rodada > 0) avisar('Valendo: ' + MODOS[st.modo] + '.');
    else if (st.modo !== antes.modo) avisar(st.comanda + ' trocou o jogo: ' + MODOS[st.modo] + '.');
    else if (st.puladas > antes.puladas) avisar(st.comanda + ' pulou o dilema.');
  }

  function novaRodadaNaTela(st) {
    estado.salaRodada = st.rodada;
    estado.salaRevelada = false;
    estado.salaMeuVoto = null;
    estado.salaTrocando = false;
    if (st.rodada === 0) return;
    var par = parDaSala(st.opcao_a, st.opcao_b);
    lembrar(par);
    montarDilema($('#dilema-sala'), st.modo, par, escolherSala);
    window.scrollTo(0, 0);
  }

  function desenharSala() {
    var st = estado.sala;
    var comando = st.comanda === estado.jogador;
    var votaram = new Set(st.votos.map(function (v) { return v.jogador; }));
    estado.salaJaVotei = votaram.has(estado.jogador);
    if (!comando) estado.salaTrocando = false;

    var inicio = st.rodada === 0;
    var fim = !inicio && st.encerrada;
    var escolhendo = inicio || estado.salaTrocando;
    var jogando = !escolhendo && !fim;
    var n = st.rodada - st.inicio_partida + 1 - st.puladas;
    var ultima = n >= st.total_rodadas;

    esconderControles();
    $('#sala-codigo').textContent = escolhendo ? (comando ? 'Você comanda' : st.comanda + ' comanda')
      : 'Sala ' + st.codigo + (fim ? '' : ' · ' + n + ' de ' + st.total_rodadas);
    $('#sair-sala').hidden = comando && !inicio && !fim && !estado.salaTrocando;
    $('#trocar-jogo').hidden = !comando || escolhendo;
    $('#voltar-partida').hidden = !estado.salaTrocando;
    $('#sala-espera').hidden = !escolhendo;
    $('#sala-fim').hidden = !fim || escolhendo;
    $('#dilema-sala').hidden = !jogando;

    if (escolhendo) {
      desenharEspera(st, comando);
      $('#sala-comecar').hidden = !comando;
      escreverPe(!comando ? 'Esperando ' + st.comanda + ' começar.'
        : inicio ? 'Comece quando todo mundo chegar.'
        : fim ? '' : 'A partida atual para aqui, sem resultado.');
    } else if (fim) {
      $('#sala-de-novo').hidden = !comando;
      escreverPe(comando ? '' : st.comanda + ' começa a próxima.');
      mostrarFim(st);
    } else if (st.revelada) {
      var frase = revelarNaSala(st);
      escreverPe(frase + (comando ? '' : ' ' + st.comanda + (ultima ? ' mostra o resultado.' : ' passa para a próxima.')));
      $('#sala-proxima').hidden = !comando || ultima;
      $('#sala-ver').hidden = !comando || !ultima;
      $('#sala-terminar').hidden = !comando || ultima;
    } else {
      var faltam = st.jogadores.filter(function (j) { return j.ativo && !votaram.has(j.nome); });
      escreverPe(Resultado.quemFalta(faltam.map(function (j) { return j.nome; }), estado.jogador));
      $('#sala-pular').hidden = !comando;
      $('#sala-revelar').hidden = !comando || !st.votos.length;
    }
  }

  function desenharEspera(st, comando) {
    $('#espera-codigo').textContent = st.codigo;
    $('#sala-chegaram').textContent = 'Na sala: ' + st.jogadores.filter(function (j) { return j.ativo; }).length;
    var lista = $('#sala-jogadores');
    lista.innerHTML = '';
    st.jogadores.forEach(function (j) { lista.appendChild(el('li', j.ativo ? null : 'ausente', j.nome)); });
    $('#sala-config').hidden = !comando;
    marcarSegmento('#sala-modo', estado.salaModo || st.modo);
    marcarSegmento('#sala-total', estado.rodadas);
  }

  // Mostra os votos (uma vez por rodada) e devolve a frase da rodada.
  function revelarNaSala(st) {
    function quem(lado) {
      return st.votos.filter(function (v) { return v.escolha === lado; }).map(function (v) { return v.jogador; });
    }
    var nomesA = quem('a'), nomesB = quem('b'), total = nomesA.length + nomesB.length;
    if (!estado.salaRevelada) {
      estado.salaRevelada = true;
      // Só marca o voto que o banco contou: o que chega depois de revelar não vale.
      var meu = st.votos.filter(function (v) { return v.jogador === estado.jogador; })[0];
      marcarEscolha($('#dilema-sala'), null);
      revelarDilema($('#dilema-sala'), {
        pctA: total ? nomesA.length / total : 0.5,
        escolha: meu && meu.escolha, nomesA: nomesA, nomesB: nomesB
      });
      if (estado.salaMeuVoto && !meu) avisar('Seu voto chegou depois que a rodada foi revelada e não contou.');
    }
    return Resultado.fraseDaRodada(nomesA, nomesB);
  }

  // ---------------------------------------------------------------- fim da partida

  async function mostrarFim(st) {
    var chave = st.codigo + ':' + st.inicio_partida;
    if (estado.salaFim === chave) return;
    estado.salaFim = chave;
    var caixa = $('#fim-conteudo');
    caixa.textContent = 'Somando os votos…';
    try {
      var rodadas = await Api.resultadoSala(st.codigo);
      var faltam = rodadas.some(function (r) {
        return idsDoPar(parDaSala(r.opcao_a, r.opcao_b)).some(function (id) { return !estado.porId.has(id); });
      });
      if (faltam) await carregar(true);
      desenharFim(caixa, rodadas, chave);
    } catch (e) {
      estado.salaFim = null; // tenta de novo na próxima consulta
      caixa.textContent = 'Não deu para somar os votos agora. Tentando de novo…';
    }
  }

  function desenharFim(caixa, rodadas, semente) {
    var res = Resultado.calcular(rodadas, {
      semente: semente,
      nomeDoLado: function (r, lado) { return nomeDoLado(parDaSala(r.opcao_a, r.opcao_b), lado); }
    });
    caixa.innerHTML = '';
    if (!res.jogadores.length) {
      caixa.appendChild(el('p', 'nota', 'Ninguém votou nesta partida.'));
      return;
    }
    caixa.appendChild(el('p', 'nota', plural(res.rodadas, 'rodada', 'rodadas') + ', ' +
      plural(res.jogadores.length, 'pessoa', 'pessoas') + '.'));

    // O seu cartão vem primeiro; depois os destaques e o resto da galera.
    var meus = res.jogadores.filter(function (j) { return j.nome === estado.jogador; });
    var outros = res.jogadores.filter(function (j) { return j.nome !== estado.jogador; });
    if (meus.length) caixa.appendChild(cartao(meus[0], true));

    if (res.destaques.length) {
      caixa.appendChild(el('h3', 'subtitulo', 'Destaques da mesa'));
      var ul = el('ul', 'destaques');
      res.destaques.forEach(function (d) {
        var li = el('li');
        li.appendChild(el('strong', null, d.titulo));
        li.appendChild(document.createTextNode(d.texto));
        ul.appendChild(li);
      });
      caixa.appendChild(ul);
    }

    if (outros.length) {
      caixa.appendChild(el('h3', 'subtitulo', meus.length ? 'A galera' : 'Perfis'));
      var grade = el('div', 'perfis');
      outros.forEach(function (j) { grade.appendChild(cartao(j, false)); });
      caixa.appendChild(grade);
    }
  }

  function cartao(j, meu) {
    var card = el('article', 'perfil' + (meu ? ' voce' : ''));
    var nome = el('p', 'perfil-nome', j.nome);
    if (meu) nome.appendChild(el('span', 'perfil-voce', 'Você'));
    card.appendChild(nome);
    card.appendChild(el('p', 'perfil-titulo', j.perfil.titulo));
    card.appendChild(el('p', 'perfil-frase', j.perfil.frase));
    var numeros = plural(j.votos, 'voto', 'votos');
    if (j.maioria || j.minoria) numeros += ': ' + j.maioria + ' com a maioria, ' + j.minoria + ' na minoria';
    card.appendChild(el('p', 'perfil-numeros', numeros + '.'));
    if (j.parecido && j.parecido.iguais * 2 > j.parecido.juntos) {
      card.appendChild(el('p', 'perfil-numeros', 'Vota igual a ' + j.parecido.nome + ': ' +
        j.parecido.iguais + ' de ' + j.parecido.juntos + ' rodadas.'));
    }
    var prev = el('p', 'perfil-previsao');
    prev.appendChild(el('span', 'perfil-rotulo', 'Previsão'));
    prev.appendChild(document.createTextNode(j.previsao));
    card.appendChild(prev);
    return card;
  }

  async function escolherSala(lado) {
    var st = estado.sala;
    if (!st || st.revelada || estado.salaMeuVoto || estado.salaJaVotei) return;
    estado.salaMeuVoto = lado;
    marcarEscolha($('#dilema-sala'), lado);
    try {
      var novo = await Api.votarSala(st.codigo, estado.salaRodada, estado.jogador, lado, estado.aparelho);
      if (novo) await aplicarSala(novo);
    } catch (e) {
      estado.salaMeuVoto = null;
      marcarEscolha($('#dilema-sala'), null);
      avisar(nomeEmUso(e) ? 'Outra pessoa entrou na sala com o seu nome. Saia e entre com outro.'
        : explicar(e, 'O voto não foi registrado. Toque de novo.'), true);
    }
  }

  // Sorteia um par do modo e manda para o banco (próxima rodada, pular ou partida nova).
  async function avancar(modo, pedir, erro) {
    var st = estado.sala;
    if (!st) return;
    var par = Pareamento.proximoPar(modo, pool(st.familia), estado.porId, {
      equilibrado: estado.equilibrado, recentes: new Set(estado.recentes)
    });
    if (!par) { avisar('Não há alternativas suficientes neste modo.', true); return; }
    var botoes = document.querySelectorAll('#sala-pe button');
    botoes.forEach(function (b) { b.disabled = true; });
    try {
      var novo = await pedir(st, par);
      if (novo) await aplicarSala(novo);
    } catch (e) {
      avisar(explicar(e, erro), true);
    } finally {
      botoes.forEach(function (b) { b.disabled = false; });
    }
  }

  function proximaRodada() {
    return avancar(estado.sala.modo, function (st, par) {
      return Api.novaRodada(st.codigo, st.rodada, par.a, par.b, estado.aparelho);
    }, 'Não deu para puxar a próxima. Tente de novo.');
  }

  function pularRodada() {
    return avancar(estado.sala.modo, function (st, par) {
      return Api.pularRodada(st.codigo, st.rodada, par.a, par.b, estado.aparelho);
    }, 'Não deu para pular. Tente de novo.');
  }

  function novaPartida() {
    var modo = estado.salaModo || estado.sala.modo;
    return avancar(modo, function (st, par) {
      return Api.novaPartida(st.codigo, st.rodada, modo, estado.rodadas, par.a, par.b, estado.aparelho);
    }, 'Não deu para começar a partida. Tente de novo.');
  }

  // Abre ou fecha a tela de escolher o jogo sem mexer na partida: ela só muda no "Começar".
  function trocarJogo(abrir) {
    estado.salaTrocando = abrir;
    estado.salaModo = null;
    desenharSala();
    window.scrollTo(0, 0);
  }

  async function pedirNaSala(pedir, erro) {
    var st = estado.sala;
    if (!st) return;
    try {
      var novo = await pedir(st.codigo, st.rodada, estado.aparelho);
      if (novo) await aplicarSala(novo);
    } catch (e) {
      avisar(explicar(e, erro), true);
    }
  }

  function encerrarPartida() { return pedirNaSala(Api.encerrar, 'Não deu para encerrar. Tente de novo.'); }
  function revelarAgora() { return pedirNaSala(Api.revelar, 'Não deu para revelar. Tente de novo.'); }

  // Sai de verdade: o nome some da lista de todo mundo. Sem conexão, fica como ausente.
  function sairSala() {
    var codigo = estado.salaCodigo;
    estado.salaCodigo = null;
    pararSala();
    if (codigo && estado.jogador) Api.sairSala(codigo, estado.jogador, estado.aparelho).catch(function () { /* fica como ausente */ });
    location.hash = '#inicio';
  }

  function convidar() { return compartilhar('#sala/' + estado.salaCodigo, 'Entra na sala ' + estado.salaCodigo); }

  function convidarDia() {
    var par = parDaSala(estado.dia.opcao_a, estado.dia.opcao_b);
    return compartilhar('#dia', 'Dilema do dia: ' + textoDoLado(par.a, estado.dia.textos) + ' ou ' +
      textoDoLado(par.b, estado.dia.textos) + '?');
  }

  async function compartilhar(ancora, texto) {
    var link = location.origin + location.pathname + ancora;
    if (navigator.share) {
      try { await navigator.share({ title: 'Jogo do Ou', text: texto, url: link }); return; }
      catch (e) { /* cancelou o compartilhamento: cai para copiar */ }
    }
    try {
      await navigator.clipboard.writeText(link);
      avisar('Link copiado. Cole no grupo da galera.');
    } catch (e) {
      avisar('Copie o link: ' + link);
    }
  }

  // ---------------------------------------------------------------- ranking e sugestões

  async function abrirRanking() {
    mostrar('ranking');
    var boas = $('#ranking-boas'), ruins = $('#ranking-ruins');
    boas.innerHTML = ''; ruins.innerHTML = '';
    try {
      await carregar(true);
    } catch (e) {
      boas.appendChild(el('li', null, 'Não deu para carregar o ranking. Confira a internet.'));
      return;
    }
    function preencher(ol, tipo) {
      estado.lista
        .filter(function (a) { return a.tipo === tipo && !(estado.familia && a.adulto); })
        .sort(function (x, y) { return y.rating - x.rating; })
        .slice(0, 15)
        .forEach(function (a) {
          var li = el('li');
          li.appendChild(document.createTextNode(a.texto + ' '));
          li.appendChild(el('span', 'nota-alt', 'nota ' + nota(a.rating)));
          if (a.aparicoes) li.appendChild(document.createTextNode(', em ' + a.aparicoes + (a.aparicoes === 1 ? ' voto' : ' votos')));
          ol.appendChild(li);
        });
    }
    preencher(boas, 'boa');
    preencher(ruins, 'ruim');
  }

  async function enviarSugestao(ev) {
    ev.preventDefault();
    var form = ev.target;
    var texto = $('#texto-sugestao').value.trim();
    if (texto.length < 3) { avisar('Escreva a alternativa antes de enviar.', true); return; }
    var tipo = form.querySelector('input[name="tipo"]:checked').value;
    var botao = form.querySelector('button[type="submit"]');
    botao.disabled = true;
    try {
      var nova = await Api.sugerir(tipo, texto, $('#adulto-sugestao').checked, estado.jogador || null);
      if (estado.carregado) {
        estado.lista.push(nova);
        estado.porId.set(nova.id, nova);
      }
      form.reset();
      avisar('Alternativa enviada. Já pode aparecer no jogo.');
    } catch (e) {
      avisar(/duplicate|unique/i.test(e.message) ? 'Essa alternativa já existe no jogo.' : explicar(e, 'Não deu para enviar. Tente de novo.'), true);
    } finally {
      botao.disabled = false;
    }
  }

  // ---------------------------------------------------------------- ligações

  function salvarNome() {
    estado.jogador = $('#nome').value.trim().slice(0, 20);
    gravar('jogador', estado.jogador);
  }

  $('#nome').addEventListener('change', salvarNome);
  $('#form-nome-entrar').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var nome = $('#nome-entrar').value.trim().slice(0, 20);
    if (!nome) { avisar('Escreva seu nome para entrar.', true); return; }
    estado.jogador = nome;
    gravar('jogador', nome);
    if (estado.salaPendente) abrirSala(estado.salaPendente);
    else criarSala();
  });
  $('#familia').addEventListener('change', function (e) { estado.familia = e.target.checked; gravar('familia', estado.familia); });
  $('#equilibrado').addEventListener('change', function (e) { estado.equilibrado = e.target.checked; gravar('equilibrado', estado.equilibrado); });
  $('#jogar-galera').addEventListener('click', function () { salvarNome(); criarSala(); });
  ligarSegmento('#modo-solo', function (modo) { if (modo !== estado.modo) location.hash = '#jogo/' + modo; });
  ligarSegmento('#sala-modo', function (modo) { estado.salaModo = modo; marcarSegmento('#sala-modo', modo); });
  ligarSegmento('#sala-total', function (total) {
    estado.rodadas = Number(total);
    gravar('rodadas', estado.rodadas);
    marcarSegmento('#sala-total', total);
  });
  $('#form-entrar').addEventListener('submit', function (ev) {
    ev.preventDefault();
    salvarNome();
    var cod = $('#codigo').value.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(cod)) { avisar('O código da sala tem 4 letras.', true); return; }
    location.hash = '#sala/' + cod;
  });
  $('#pular').addEventListener('click', pularSolo);
  $('#proxima').addEventListener('click', novoParSolo);
  $('#sair-sala').addEventListener('click', sairSala);
  $('#convidar').addEventListener('click', convidar);
  $('#convidar-dia').addEventListener('click', convidarDia);
  $('#sala-comecar').addEventListener('click', novaPartida);
  $('#sala-de-novo').addEventListener('click', novaPartida);
  $('#sala-proxima').addEventListener('click', proximaRodada);
  $('#sala-ver').addEventListener('click', encerrarPartida);
  $('#sala-terminar').addEventListener('click', encerrarPartida);
  $('#sala-revelar').addEventListener('click', revelarAgora);
  $('#sala-pular').addEventListener('click', pularRodada);
  $('#trocar-jogo').addEventListener('click', function () { trocarJogo(true); });
  $('#voltar-partida').addEventListener('click', function () { trocarJogo(false); });
  $('#form-sugerir').addEventListener('submit', enviarSugestao);

  // Teclado no jogo solo: A/B ou setas para escolher, Enter para a próxima.
  document.addEventListener('keydown', function (ev) {
    if ($('#tela-jogo').hidden || /input|textarea|select/i.test(ev.target.tagName)) return;
    var dilema = $('#dilema-solo');
    if (dilema.dataset.estado === 'votando') {
      if (ev.key === 'a' || ev.key === 'A' || ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') escolherSolo('a');
      if (ev.key === 'b' || ev.key === 'B' || ev.key === 'ArrowRight' || ev.key === 'ArrowDown') escolherSolo('b');
    } else if (ev.key === 'Enter' && !$('#proxima').hidden && ev.target === document.body) {
      novoParSolo();
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !estado.salaTimer) return;
    consultarSala();
    manterAcesa();
  });

  window.addEventListener('hashchange', rota);
  rota();
})();
