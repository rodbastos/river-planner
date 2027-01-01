Eu acho que já temos evidências suficientes para começar a desenhar uma primeira versão do aplicativo. E a sua observação sobre os meandros é importante porque ajuda a definir qual base utilizar para cada finalidade.

Usamos a **BHO6** como base principal para o roteamento e a geometria dos rios e o **ALOS AW3D30** para a análise de elevação (substituiu o Copernicus DEM GLO-30, que saiu do pipeline).

Inclusive, o fato de a BHO6 ter produzido uma distância menor, mesmo apresentando uma geometria visualmente melhor, é interessante. Uma base derivada de uma grade de direção de fluxo pode introduzir pequenas irregularidades em zigue-zague que aumentam artificialmente o comprimento. Vale investigar isso comparando com seu traçado manual.

# 1. Como eu imagino o aplicativo

Eu faria uma aplicação web, prioritariamente para desktop, com uma experiência próxima à do Google Earth, mas especializada em planejamento de expedições fluviais.

O mapa seria o elemento central da aplicação.

A experiência básica seria:

1. Navegar pelo mapa em modo satélite.
2. Marcar o **Put-in**.
3. Marcar o **Take-out**.
4. Clicar em **Analisar percurso**.
5. Visualizar o traçado completo do rio.
6. Explorar o perfil de elevação sincronizado com o mapa.
7. Ajustar o percurso, se necessário.
8. Exportar o resultado para o Google Earth ou GPS.

Eu buscaria uma experiência na qual, depois de selecionar os dois pontos, em poucos segundos você já estivesse investigando o rio.

## Distribuição da interface

| Região | Conteúdo |
|---|---|
| Barra superior | Nome da expedição, salvar, importar e exportar |
| Painel lateral esquerdo | Put-in, take-out, métricas e configurações |
| Mapa central | Imagem de satélite, traçado, marcadores e quilometragem |
| Painel inferior expansível | Perfil longitudinal e curva de declividade |
| Controles flutuantes | Camadas, zoom, medição e edição do percurso |

O painel lateral e o gráfico poderiam ser recolhidos para que você tivesse a imagem de satélite ocupando toda a tela.

# 2. As funcionalidades da primeira versão

Eu dividiria em seis funcionalidades principais.

## 2.1. Seleção dos pontos de entrada e saída

Você poderia selecionar os pontos de três maneiras:

- Clicando diretamente no mapa.
- Colando coordenadas copiadas do Google Earth.
- Importando um arquivo KML ou GPX.

O aplicativo aceitaria diferentes formatos de coordenadas, inclusive o que você me passou:

```text
9°46'20.67"S 46°14'26.52"O
```

Ao selecionar um ponto, o sistema procuraria o trecho hidrográfico mais próximo na BHO6.

Mas eu incluiria uma funcionalidade importante: **a confirmação visual do encaixe do ponto no rio**.

Por exemplo, no teste que acabamos de fazer:

| Ponto | Distância até o eixo da BHO6 |
|---|---:|
| Put-in | 21 m |
| Take-out | 97 m |

Mostraria tanto o ponto original quanto o ponto utilizado no cálculo. Em uma região com vários afluentes ou meandros muito próximos, você poderia escolher manualmente outro segmento.

Isso evitaria que o aplicativo silenciosamente calculasse uma rota pelo afluente errado.

## 2.2. Cálculo automático do percurso

Aqui está uma das grandes vantagens da BHO6.

Ela já possui os atributos necessários para percorrer a rede hidrográfica seguindo o sentido da água.

Durante o nosso teste, utilizei efetivamente estes campos:

| Campo da BHO6 | Utilidade |
|---|---|
| `cotrecho` | Identificador do segmento |
| `nutrjus` | Identificador do próximo segmento a jusante |
| `noriocomp` | Nome do rio |
| `nucomptrec` | Comprimento do segmento |
| `nuareamont` | Área de drenagem a montante |
| `nustrahler` | Ordem do curso d'água |
| `cobacia` | Código da bacia |
| `geom` | Geometria do traçado |

O cálculo que fiz para você foi essencialmente seguir a sequência de segmentos conectados, recortar o primeiro e o último nos pontos selecionados e medir a geometria resultante.

Não precisamos de uma IA para descobrir o caminho do rio.

```mermaid
flowchart TD
    A[Put-in] --> B[Localizar segmento inicial]
    B --> C[Seguir segmento a jusante]
    C --> D{Chegou ao take-out?}
    D -->|Não| C
    D -->|Sim| E[Unir geometrias]
    E --> F[Recortar extremidades]
    F --> G[Medir percurso]
    G --> H[Extrair perfil de elevação]
```

Naturalmente, o sistema também verificaria se existe conectividade, se os pontos estão invertidos, se há ciclos ou se a rede termina antes de alcançar o destino.

## 2.3. Informações gerais do percurso

Eu faria um painel com os seguintes dados, utilizando o exemplo que acabamos de analisar.

### Riozinho → Parnaibinha → Parnaíba

| Indicador | Resultado |
|---|---:|
| **Extensão total** | **118,36 km** |
| **Desnível total estimado** | **76,3 m** |
| **Declividade média** | **0,645 m/km** |
| Altitude do put-in | 346,3 m |
| Altitude do take-out | 270,0 m |
| Distância em linha reta | 79,45 km |
| Índice de sinuosidade | 1,49 |
| Área de drenagem inicial | 1.020 km² |
| Área de drenagem final | 12.786 km² |

Eu também disponibilizaria uma divisão automática pelos nomes dos rios.

| Rio | Início | Fim | Extensão aproximada |
|---|---:|---:|---:|
| Riozinho | 0 km | 39,6 km | 39,6 km |
| Parnaibinha | 39,6 km | 94,7 km | 55,1 km |
| Parnaíba | 94,7 km | 118,4 km | 23,7 km |

Essas informações são relativamente baratas de produzir depois que temos a geometria.

# 3. A funcionalidade mais importante — gráfico sincronizado com o mapa

Eu investiria bastante nessa parte.

O gráfico que produzimos no teste já é um bom ponto de partida.



Mas imagino esse gráfico completamente interativo.

### Interações que eu consideraria essenciais

- Ao passar o mouse sobre o gráfico, um marcador acompanha o rio no mapa.
- Ao passar o mouse sobre o traçado no mapa, uma linha vertical indica a posição no gráfico.
- Ao selecionar uma região do gráfico com o mouse, o mapa enquadra aquele trecho.
- Ao selecionar dois pontos do percurso, todas as métricas são recalculadas para o intervalo.
- Ao clicar em um ponto do gráfico, é possível adicionar uma anotação georreferenciada.
- Possibilidade de expandir o gráfico para tela cheia.

Imagine que você identifica uma mudança de inclinação entre os quilômetros 60 e 80.

Você seleciona esse intervalo e imediatamente vê:

| Métrica do intervalo selecionado | Resultado aproximado |
|---|---:|
| Distância | 20 km |
| Desnível | 19,2 m |
| Declividade média | 0,96 m/km |
| Altitude inicial | 305,5 m |
| Altitude final | 286,3 m |

Simultaneamente, o mapa apresenta exatamente aqueles 20 km de rio.

É nesse momento que você começa a olhar as imagens de satélite com mais atenção.

Essa interação, para mim, seria uma das maiores economias de tempo em relação ao processo manual que você faz hoje.

## 3.1. Dois gráficos diferentes

Eu disponibilizaria pelo menos duas visualizações.

### A. Perfil de elevação

- Eixo X — distância fluvial acumulada.
- Eixo Y — altitude em metros.
- Opção de visualizar os dados brutos.
- Opção de visualizar os dados tratados.

### B. Declividade local

- Eixo X — distância fluvial acumulada.
- Eixo Y — metros de descida por quilômetro.

Com um controle para escolher a janela de cálculo:

| Janela | Finalidade |
|---|---|
| 500 m | Investigar pequenas concentrações de desnível |
| 1 km | Investigar trechos localizados |
| 2 km | Identificar sequências de maior inclinação |
| 5 km | Caracterizar trechos intermediários |
| 10 km | Caracterizar grandes regiões do rio |
| 20 km | Planejar etapas mais longas |

Eu começaria com 5 km como padrão, permitindo reduzir a janela com um aviso sobre a incerteza crescente das estimativas.

## 3.2. Colorir o próprio rio pela declividade

Outra funcionalidade que teria bastante valor para você seria representar o gradiente diretamente sobre a imagem de satélite.

Por exemplo, com uma escala de cores configurável:

| Cor | Declividade ilustrativa |
|---|---:|
| 🟦 Azul | 0–0,5 m/km |
| 🟩 Verde | 0,5–1 m/km |
| 🟨 Amarelo | 1–2 m/km |
| 🟧 Laranja | 2–5 m/km |
| 🟥 Vermelho | Acima de 5 m/km |

Essas faixas seriam apenas uma convenção visual para representar o gradiente, sem qualquer equivalência com as classes de dificuldade de corredeiras.

Também permitiria uma escala relativa ao próprio rio. Isso seria especialmente interessante para o Riozinho, onde quase todo o percurso ficaria concentrado nas primeiras cores da escala absoluta.

# 4. Eu incluiria desde o início a edição manual do traçado

Essa é uma decisão de produto que considero importante, especialmente depois do que você falou sobre os meandros.

Por melhor que seja a BHO6, haverá situações em que você olhará a imagem de satélite e perceberá que a linha está errada.

Eu gostaria que você pudesse:

- Arrastar um vértice da linha.
- Inserir novos vértices.
- Apagar vértices.
- Redesenhar somente um trecho entre dois pontos.
- Escolher outro canal em uma ilha.
- Restaurar a geometria original.
- Recalcular automaticamente a extensão e a curva.

E manteria três geometrias distintas, quando disponíveis:

| Geometria | Origem |
|---|---|
| Original | BHO6 |
| Importada | Seu KML ou GPX |
| Editada | Ajustes feitos dentro do aplicativo |

Isso permitiria, inclusive, que você começasse com um percurso inteiramente desenhado no Google Earth e utilizasse apenas as funcionalidades de análise altimétrica.

**Eu trataria a importação de um KML desenhado manualmente como uma funcionalidade central da primeira versão.**

No seu caso, isso permitiria aproveitar todo o trabalho que você já fez em expedições anteriores e ainda gerar dados de validação das bases hidrográficas.

# 5. Como eu trataria a altimetria

Essa é a parte na qual eu investiria mais tempo de pesquisa técnica.

O experimento que fizemos já demonstra que é possível obter uma curva útil. Entretanto, eu evitaria tornar o método empregado naquele teste definitivo.

Desenvolveria três níveis de processamento.

| Perfil | Método | Finalidade |
|---|---|---|
| Bruto | Elevação diretamente sobre o traçado | Inspecionar os dados originais |
| Corrigido | Busca de elevações próximas ao leito e remoção de anomalias | Reduzir interferência das margens |
| Hidrologicamente consistente | Ajuste monotônico e suavização | Estimar a tendência longitudinal |

O usuário poderia alternar entre os três.

Uma melhoria que faria em relação ao nosso teste seria investigar se é possível usar **perfis transversais ao rio**, em vez de simplesmente procurar a altitude mínima dentro de um círculo.

Em um rio com muitos meandros, uma busca circular pode encontrar uma parte do próprio rio que está centenas de metros adiante no percurso.

A busca transversal, limitada pelo contexto do vale e pela proximidade de outros segmentos do rio, pode reduzir esse problema.

Também armazenaria os dados brutos de cada amostra. Assim, quando descobrirmos um algoritmo melhor de tratamento, poderemos reprocessar as expedições antigas sem precisar baixar novamente todas as elevações.

# 6. Arquitetura que eu recomendo

Considerando sua experiência desenvolvendo o Cardus, eu aproveitaria boa parte das tecnologias com as quais você já trabalha.

Minha preferência seria por **uma aplicação web em TypeScript, com um serviço geoespacial em Python**.

## Stack sugerido

| Componente | Tecnologia | Justificativa |
|---|---|---|
| Frontend | React + TypeScript + Vite | SPA relativamente simples e interativa |
| Interface | Tailwind + shadcn/ui | Velocidade de desenvolvimento |
| Mapa | MapLibre GL JS | Controle sobre camadas, linhas e interações |
| Imagem de satélite | MapTiler Satellite ou Mapbox Satellite | Integração com mapas interativos |
| Gráficos | Apache ECharts | Zoom, seleção de intervalos e sincronização |
| Backend | Python + FastAPI | Ecossistema geoespacial |
| Geometria | Shapely + PyProj | Medições, recortes e transformações |
| Dados raster | Rasterio + GDAL | Leitura do Copernicus DEM |
| Processamento numérico | NumPy + SciPy | Tratamento de elevação e declividade |
| Hidrografia | GeoPackage + SQLite inicialmente | Consulta espacial da BHO6 |
| Autenticação | Firebase Auth | Familiaridade e integração |
| Expedições salvas | Firestore | Dados pessoais e configurações |
| Arquivos | Cloud Storage | KML, GPX e resultados completos |
| Hospedagem frontend | Firebase Hosting | Familiaridade |
| Hospedagem backend | Firebase Functions | Execução do serviço Python |

Para as imagens de satélite, eu faria uma comparação visual de cobertura nos rios brasileiros antes de escolher definitivamente o fornecedor. Essa escolha tem um peso grande no seu caso de uso.

## Arquitetura geral

```mermaid
flowchart TD
    A["Aplicação web<br/>React + TypeScript"] --> B[Mapa interativo]
    A --> C[Gráficos interativos]
    A --> D[Serviço Python]
    A --> E[Firebase]
    B --> F[Imagens de satélite]
    D --> G[BHO6]
    D --> H[Copernicus DEM]
    D --> I[Processamento geoespacial]
    E --> J[Expedições salvas]
    E --> K[Arquivos KML e GPX]
```

## 6.1. Por que Python no backend?

Porque foi precisamente o que utilizei para calcular o percurso que você me passou.

As bibliotecas já resolveram satisfatoriamente:

- Leitura da base da ANA.
- Localização dos segmentos mais próximos.
- Conectividade hidrográfica.
- Recorte de linhas.
- Medição geodésica.
- Leitura das imagens de elevação.
- Tratamento das curvas.
- Exportação para KML.

Não vejo vantagem em reimplementar toda essa capacidade em JavaScript neste momento.

## 6.2. Por que eu não colocaria a BHO6 no Firestore?

Durante o teste, baixei o arquivo nacional de trechos de drenagem da BHO6.

Ele possui aproximadamente **4,06 GB**.

É um volume perfeitamente administrável para um serviço geoespacial moderno. E o arquivo já está em GeoPackage, um formato baseado em SQLite com suporte a índices espaciais.

Eu começaria utilizando a própria base disponível para download, com uma preparação prévia para otimizar as consultas.

| Tipo de dado | Armazenamento sugerido |
|---|---|
| Rede hidrográfica nacional | GeoPackage |
| Índice de conectividade dos rios | SQLite ou estrutura em memória |
| Elevações do terreno | GeoTIFF / COG |
| Expedições pessoais | Firestore |
| Preferências e configurações | Firestore |
| Geometrias extensas | Cloud Storage |
| Perfis de elevação completos | Cloud Storage |

Se o aplicativo crescer e receber muitos usuários simultâneos, aí avaliaria PostgreSQL com PostGIS.

Para um aplicativo que inicialmente será utilizado por você, eu evitaria essa complexidade.

# 7. Como acessar o Copernicus sem armazenar o Brasil inteiro

Essa foi outra descoberta prática do nosso teste.

Consegui obter diretamente os arquivos do Copernicus DEM necessários para a sua rota, através do armazenamento público da AWS.

Para o exemplo do Riozinho, precisei de apenas dois arquivos.

| Arquivo geográfico | Tamanho aproximado |
|---|---:|
| S10 W047 | 41 MB |
| S10 W046 | 41 MB |
| **Total** | **82 MB** |

Esses arquivos são organizados em quadrículas geográficas de um grau e disponibilizados no formato Cloud Optimized GeoTIFF.

Isso permite investigar uma estratégia bastante econômica:

1. Identificar quais quadrículas contêm o percurso.
2. Verificar quais já estão armazenadas localmente.
3. Obter somente os dados necessários.
4. Extrair as altitudes.
5. Manter um cache para consultas futuras.

Não precisamos começar baixando todos os dados de elevação do Brasil.

Também investigaria a leitura parcial dos arquivos COG, que pode reduzir ainda mais a transferência.

# 8. Como eu organizaria o desenvolvimento

Eu faria uma sequência de quatro versões pequenas, cada uma entregando algo que você já consegue utilizar.

## Versão 0.1 — Analisador de trajetos importados

**Objetivo:** pegar um KML que você já desenhou e produzir todas as informações altimétricas.

- Importar KML e GPX.
- Visualizar sobre imagem de satélite.
- Medir extensão geodésica.
- Extrair elevações do Copernicus.
- Calcular desnível e declividade.
- Mostrar gráfico sincronizado com o mapa.
- Selecionar e analisar intervalos.

Essa versão já teria utilidade imediata para você.

## Versão 0.2 — Roteamento hidrográfico automático

**Objetivo:** eliminar o trabalho de desenhar o rio manualmente.

- Incorporar a BHO6.
- Selecionar o put-in e o take-out.
- Encontrar o percurso conectado.
- Mostrar nomes dos rios.
- Calcular área de drenagem.
- Comparar traçado automático com traçado importado.

## Versão 0.3 — Planejamento e refinamento

- Editar geometrias.
- Colorir o rio pela declividade.
- Adicionar marcadores e observações.
- Mostrar quilometragem a cada 5 ou 10 km.
- Salvar expedições.
- Exportar KML e GPX.
- Comparar diferentes métodos de extração de elevação.

## Versão 0.4 — Investigação de trechos críticos

- Identificar concentrações de desnível.
- Calcular confinamento do vale.
- Investigar estreitamentos.
- Comparar imagens de diferentes datas.
- Identificar obstáculos cadastrados.

Deixaria para versões posteriores a integração com estações fluviométricas, sazonalidade, previsão de vazão, identificação automática de corredeiras e planejamento de acampamentos.

Aproveitaria o fato de você já possuir vários trajetos desenhados manualmente.

Criaria uma pequena coleção de rios de referência, com características diferentes.

| Rio ou característica | O que queremos validar |