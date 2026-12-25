# Jogo do Ou

Você prefere isso ou aquilo? Site estático (GitHub Pages) com banco no Supabase.

## Como funciona

- **Alternativas**: 737 no banco, sendo 437 da planilha do João e do Bruno (nota 1 a 5 =
  intensidade: quão boa ou quão ruim) e 300 escritas por IA, mais as que a galera
  sugerir no próprio jogo.
- **Pareamento**: sorteia a opção A e procura uma B de peso parecido, para o dilema
  ficar difícil (dá para desligar e jogar no aleatório puro).
  No jogo solo, "Pular" troca o par sem votar e sem mexer nas notas.
- **Três jogos**: boa ou boa, ruim ou ruim, e boa com ruim (cada lado vem com um
  prêmio e um castigo).
- **Dilema do dia**: o mesmo par para todo mundo, sorteado na primeira visita do dia (sem
  alternativas pesadas). Um voto por aparelho; mostra a porcentagem real dos votos e o
  resultado da véspera.
- **As notas aprendem com os votos** (modelo de Bradley-Terry):
  P(escolher A) = 1 / (1 + e^(-(U_A - U_B) / 0,8)), com U = nota da boa menos nota
  da ruim. Cada voto move as notas em 0,15 × (resultado − previsão).
- **Salas**: cada um vota no próprio celular; a rodada se revela quando todos os
  presentes votaram (quem some por 45 segundos deixa de contar). A partida tem 5, 10, 15
  ou 20 rodadas (dá para terminar antes).
- **Quem comanda a sala**: quem criou. Só essa pessoa começa, pula o dilema (sem gastar
  rodada), revela antes da hora, passa a rodada e troca de jogo, tudo na mesma sala. Se ela
  sair ou sumir, o comando passa para quem está há mais tempo.
- **Fim de jogo**: destaques da mesa (quem mais ficou na minoria, almas gêmeas, a
  rodada que mais rachou, unanimidades) e um cartão por pessoa, com perfil ("Do
  contra", "Maria vai com as outras", "Lobo solitário"...), os números e uma
  previsão no estilo horóscopo sorteada pelas próprias escolhas.
- **Nomes na sala**: cada nome pertence a um aparelho; quem chega com um nome já usado
  escolhe outro.
- **Sem graça**: sinalizações de três aparelhos diferentes tiram a alternativa do jogo
  (no máximo 20 por dia).
- **Limites de uso**: o banco limita votos, sugestões, sinalizações e salas por rede
  (função `_limitar`), com folga para uma festa inteira no mesmo Wi-Fi. Guarda só um
  resumo do IP, por dois dias.

## Arquivos

- `index.html`, `css/estilo.css`: a página.
- `js/pareamento.js`: montagem dos pares e regra do voto (funções puras, testadas).
- `js/resultado.js`: números, perfis, previsões e destaques do fim da partida
  (funções puras, testadas; todo celular da sala chega ao mesmo resultado).
- `js/api.js`: chamadas ao Supabase (REST, sem biblioteca).
- `js/app.js`: telas, jogo solo e salas.
- `js/config.js`: endereço do banco e chave publicável.
- `supabase/schema.sql`: tabelas, RLS e funções. O site só lê `alternativas`;
  tudo o que escreve passa pelas funções, que validam o que chega. É o retrato do
  banco em produção: toda mudança aplicada lá entra aqui também.
- `.github/workflows/manter-ativo.yml`: consulta o banco todo dia para o
  plano gratuito do Supabase não pausar o projeto.

## Testes

```bash
npm test
```
