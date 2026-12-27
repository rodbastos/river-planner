# BHO6 local

Python 3.10+ na raiz do projeto, com `data/geoft_bho_trecho_drenagem.gpkg`
da ANA (BHO6 6.2.4, EPSG:4674). A base abre somente para leitura.
O motor calcula a geometria; a elevacao continua no Copernicus DEM GLO-30
via `functions/dem.py`, sem chamadas de rede nestes comandos.

```bash
python -m pip install -r tools/bho/requirements.txt
python tools/bho/diagnose.py
python tools/bho/route.py
python -m unittest discover -s tools/bho -v
```

`route.py` aceita `--kml caminho.kml` (pontos `Embarque` e `Desembarque`)
e `--output data/rota.geojson` (cria um arquivo novo, sem sobrescrever).
Usa o candidato mais proximo em 300 m e lista as alternativas no JSON.
Uma linha `BHO6` opcional serve apenas para comparar o resultado.
O primeiro acesso a um trecho com `fid != cotrecho` pode exigir uma
varredura completa. O motor rejeita lacunas em vez de ligar rios por retas.

No diagnostico nacional, 5.503.393 trechos nao apresentaram ciclos nem
referencias a jusante ausentes. Houve 1.192 divergencias entre `nodestino`
e `noorigem` do sucessor, a investigar antes de generalizar o roteamento.
As estimativas por celula contam apenas os bytes de geometria, sem indices
ou atributos, com uma copia por trecho no centro do retangulo envolvente.

## Firebase Hosting

Para preparar uma maquina nova, instale as dependencias Python acima e
execute na raiz (Node 20+):

```bash
python tools/bho/pack.py
npm --prefix web ci
npm --prefix web run build
node tools/bho/check-build.mjs
```

O compilador gera `web/public/bho6/v1/` localmente. O Vite copia os dados
para `web/dist` no build. Nao versionar o GeoPackage nem os binarios.
O predeploy de Hosting valida o manifesto e executa o worker empacotado.
Para atualizar a base, use um novo identificador de versao no compilador,
worker, verificador e regras de cache do Hosting: os arquivos sao imutaveis.

O navegador baixa apenas as celulas necessarias. Os dados de 0,5 grau
incluem os trechos de fronteira e uma margem de busca. As grades de 2 e 10
graus sao simplificadas e usadas apenas para visualizacao. O roteamento
usa `nutrjus` na grade detalhada e interrompe o calculo em descontinuidades,
ciclos, mais de 20 trocas para novas celulas ou mais de 100 mil vertices.
