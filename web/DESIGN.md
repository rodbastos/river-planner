# River Planner · Guia de interface

O mapa é a área de trabalho. Mantenha as ações da rota no topo do painel,
os dados geográficos logo abaixo e os controles de análise junto ao gráfico.
Não cubra o trecho selecionado com instruções ou caixas de diálogo.

## Fundamentos

Use as variáveis de `src/index.css` em vez de criar uma paleta por tela.

| Token | Uso |
| --- | --- |
| `--base`, `--surface`, `--raised` | Painel, campo e realce sob o ponteiro |
| `--line` | Separadores e contornos |
| `--ink`, `--muted` | Texto principal e informação auxiliar |
| `--river` | Ação primária, put-in, elevação tratada |
| `--sun` | Take-out |
| `--mono` | Coordenadas e valores comparáveis |

Manrope 600 para leitura, 700 para ações e 800 para títulos. IBM Plex Mono
para medições. Na interface, escreva `12,5 km`; nos campos geográficos,
use `longitude, latitude` com ponto decimal ou aceite graus, minutos e segundos.
Não diferencie pontos apenas pela cor: mantenha nome e posição na sequência.

## Componentes

- `.primary`: uma ação principal por contexto. Na abertura, criar uma rota ou abrir uma salva. A importação é opcional após iniciar uma rota.
- `.btn`: ações secundárias com texto e ícone Lucide. Use `aria-pressed` em modos alternáveis.
- `.icon`: ação compacta com nome acessível. `.floating`: controle sobre a imagem.
- `.field`: entrada com ação contextual. Mantenha a confirmação por teclado.
- `section` + `h2`: agrupe por tarefa, com 24 px de margem interna no desktop.
- `dl`: métricas da rota ou do trecho. Exiba `—` quando faltar uma medida.

Até 760 px, o painel fica abaixo do mapa ou sobre ele quando o gráfico está aberto.
Teste a abertura, a rota importada, o erro de elevação e a seleção de trecho.
Futuras ações de roteamento devem distinguir marcadores de referência de
pontos já validados na rede hidrográfica.
