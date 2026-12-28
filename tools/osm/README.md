# Hidrografia OSM do Brasil

Fonte: [OpenStreetMap](https://www.openstreetmap.org/copyright), dados
dos colaboradores sob ODbL 1.0, extrato Brasil da [Geofabrik](https://download.geofabrik.de/south-america/brazil.html).
Os tiles derivados mantêm a licença ODbL. Para gerar localmente na raiz
(Git Bash, Python 3.10+):

```bash
mkdir -p data
python -m venv data/.venv
data/.venv/Scripts/python -m pip install osmium==4.4.0
curl -fLsS --retry 3 https://download.geofabrik.de/south-america/brazil/brazil-latest.osm.pbf -o data/brazil.osm.pbf
data/.venv/Scripts/python tools/osm/pack.py data/brazil.osm.pbf
cd web
node --test routing.test.mjs
npm run build
```

A primeira compilação precisa de espaço para o PBF nacional (cerca de
2 GB), temporários e a cópia do Vite. O deploy prepara uma nova base no
primeiro build do mês ou ao mudar o compilador. Os binários não são
versionados. O índice de `web/public/osm/v1` é publicado por último.

Cada chave `floor(lon)_floor(lat)` aponta para o hash de um arquivo `.bin`
(NDJSON comprimido com gzip). Uma linha por via `river` ou `stream` com nome:
`[id, nome, primeiroNó, últimoNó, [[lonE7, latE7], ...]]`. Vias que cruzam
células são armazenadas inteiras e deduplicadas no navegador por ID. Não
aplicar `Content-Encoding: gzip`: o leitor descomprime o corpo explicitamente.

A BHO6 determina a sequência e o sentido dos rios. A geometria segue as
vias OSM de mesmo nome conectadas por nós únicos, entre a entrada e a
saída projetadas. Ligações aos pontos fixos são contabilizadas à parte.
O campo `originRuns` contém pares `[índiceDoVérticeFinal, origem]` por
sequência de segmentos. O app avisa quando a cobertura OSM conhecida é
inferior a 90% da extensão total. Rotas antigas com ajustes OSM sem esse
campo não permitem inferir a cobertura e não recebem o aviso.

Se a base regional não estiver acessível, a consulta usa o cache do
navegador (até 20 respostas por 7 dias), depois dois servidores Overpass.
O botão de atualização verifica os tiles e, se não houver ajuste novo,
consulta os servidores sem usar o cache de respostas. Sem dados novos,
preserva a rota e o perfil existentes.
