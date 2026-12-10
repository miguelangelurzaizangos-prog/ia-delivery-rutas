# Proyecto 1 · Plataforma de distribución de mercancías perecederas

Simulador de rutas para IA DELIVERY SL (Mataró). Lee los pedidos de la base de datos del grupo
(Supabase), calcula las rutas de reparto con carreteras reales, la flota de vehículos frigoríficos
más barata que llega a tiempo, y lo enseña en un mapa de España con los camiones moviéndose hora a hora.

Con los datos actuales (133 pedidos, 829 m³, 538 t): **22 tráileres frigoríficos, 23 viajes,
unos 37.400 km y 50.000 €**, y los 133 pedidos llegan a tiempo.

## Cómo abrirlo (Windows)

Doble clic en **`abrir-mapa.bat`**. Se abre una ventana negra (el servidor) y el navegador
en http://localhost:8000. Deja la ventana negra abierta mientras uses el mapa.

A mano:

```
cd web
python -m http.server 8000
```

y abre http://localhost:8000 (no vale abrir el html con doble clic). Hace falta internet: el mapa,
la imagen de satélite, el trazado de las carreteras y el precio del gasóleo del día vienen de fuera.

## Qué simula

| Pieza | Cómo |
|---|---|
| Pedidos | Base de datos del grupo en Supabase. La ficha de cada pedido enseña sus productos con los litros por unidad (`productos.volumen_litros`). Un pedido va entero en un solo vehículo, como dice el enunciado. |
| Carga | En palés europeos: 1,4 m³ de producto por palé (1,2 × 0,8 m, 1,8 m de alto con la base, al 90 %). Cuentan los palés, el volumen y el peso máximo de cada vehículo. |
| Vehículos | Furgoneta (4 palés, 12 m³, 1 t), camión rígido (18 palés, 40 m³, 9,35 t) y tráiler frigorífico (33 palés, 85 m³, 25 t), con consumo, equipo de frío y coste por día. Valores fijos; en Ajustes solo se elige qué tipos se usan. |
| Carreteras | Km y tiempo real del camión en cada tramo (OpenRouteService, perfil camión): cada tramo va a la velocidad que permite esa vía, nunca a más de 90 km/h (límite de la DGT). No se puede cambiar. |
| Tráfico | Hora punta en 22 áreas metropolitanas según la hora y el día (laborable, viernes, sábado, domingo o festivo). Calibrado con el TomTom Traffic Index 2025. |
| Tiempo | Previsión real hora a hora en cada provincia (Open-Meteo): lluvia, nieve, niebla y rachas de viento frenan a los camiones. |
| Conductores | Reglamento CE 561/2006 completo: 45 min de pausa cada 4,5 h; 9 h al día (10 h dos veces por semana); descanso de 11 h (9 h tres veces); jornada de 13 o 15 h; 56 h a la semana. |
| Paradas | Repostajes según la autonomía; carga y descarga según los palés; esperas si el cliente está cerrado (una espera larga sirve de descanso). |
| Almacén | Muelles de carga en Mataró: si se juntan muchas salidas, los vehículos hacen cola. |
| Clientes | Horario de recepción de cada centro (24 h, de lunes a sábado o solo por la mañana). |
| Incidencias | Accidentes, retenciones, obras y cortes de carretera que el plan no conocía; también se puede cortar una carretera pinchando en el mapa. Se compara el plan con lo que pasa de verdad. |
| Costes | Gasóleo según la carga (precio del día de la API del Ministerio, sin IVA; se actualiza solo cada 30 min), equipo de frío, conductor y dietas del convenio de transporte de mercancías de Barcelona 2026 (21,97 €/h con la Seguridad Social y 59,02 € por noche fuera), mantenimiento y vehículos. Sin peajes. CO₂ a 2,68 kg por litro. Todo fijo. |

Solo hay un modo, el realista. En **Ajustes** se puede cambiar el algoritmo, qué tipos de vehículo
se usan, el tráfico, el tiempo, las incidencias, los muelles de carga y la vida útil que debe
quedar al entregar; el resto (velocidad, carga por palé, gasóleo, sueldos) son valores fijos.

## Estructura

```
abrir-mapa.bat            abre el mapa con un doble clic
web/                      VERSIÓN PRINCIPAL (Mapbox + deck.gl)
  index.html              página: paneles, línea de tiempo, tablas
  app.js                  el mapa: capas, satélite, tiempo, incidencias, fichas, ajustes, animación
  config.js               tu token público de Mapbox
  motor-rutas.js          el motor de rutas y la simulación (sin dependencias, navegador y Node)
  carreteras.js           pide a Mapbox el trazado por carretera de cada viaje
  data/pedidos.json       pedidos y destinos (de Supabase, con volumen y peso)
  data/distancias.json    km y horas por carretera (perfil camión) entre todos los puntos
  data/meteo.json         previsión del tiempo guardada (la página puede actualizarla)
  data/precios.json       precio del gasóleo guardado (la página pide el de hoy al abrirse)
  data/trazados.json      trazados de carretera ya descargados
  data/geo.json           provincias de España
  ia-rutas.js             la red neuronal de rutas en el navegador
  data/ia-modelo.json     pesos de la red entrenada
  data/ortools.json       rutas de Google OR-Tools
  vendor/                 mapbox-gl 3.36 y deck.gl 9.4
maqueta-3d/               versión anterior con three.js (funciona sin internet)
herramientas/
  descargar_supabase.py   Supabase → web/data/pedidos.json (volumen y peso incluidos)
  descargar_meteo.py      Open-Meteo → web/data/meteo.json
  descargar_precios.py    Ministerio (precio del gasóleo) → web/data/precios.json
  calcular_distancias.py  OpenRouteService → web/data/distancias.json
  parse_sql.py            volcado MySQL → pedidos.json (sin volumen)
ia/                       la IA propia de rutas y la comparación con Google OR-Tools (ver más abajo)
pruebas/
  probar-motor.js         capacidad, cada pedido una vez, sin solapes y normativa (también IA y OR-Tools)
  probar-carretera.js     compara distancias reales con la línea recta
```

## Regenerar los datos

Copia `.env.example` como `.env` y rellena la conexión a Supabase (la misma `SUPABASE_DB_URL`
que usa el resto del grupo). Después:

```
pip install "psycopg[binary]"
python herramientas/descargar_supabase.py     # pedidos con volumen y peso
python herramientas/descargar_meteo.py        # previsión para los días del reparto
python herramientas/descargar_precios.py      # precio del gasóleo de hoy
python herramientas/calcular_distancias.py    # solo si cambian los destinos (pide la clave de OpenRouteService)
```

## Pruebas

```
node pruebas/probar-motor.js [ruta/a/BDIADelivery_MySQL.sql]   # motor, también con la IA y OR-Tools
node pruebas/probar-carretera.js                               # distancias reales frente a línea recta
python pruebas/probar-ia.py                                    # la red da las mismas rutas en Python y en el navegador
```

## Algoritmos

El problema es de rutas de vehículos con capacidad y plazos (VRP). Se resuelve de tres formas,
y las tres pasan por el mismo simulador, así que la comparación es justa. Un vehículo por pedido
(lo que hace hoy la subcontrata) se calcula siempre como punto de partida, pero no se elige como
algoritmo:

| Algoritmo | Tipo | Idea |
|---|---|---|
| Ahorros + mejora local | Búsqueda heurística | Clarke-Wright: unir los viajes que más km ahorran juntos; luego 2-opt y recolocación de pedidos entre viajes. |
| **IA propia** | **Red neuronal + aprendizaje por refuerzo** | Red de atención (como un Transformer) que construye las rutas destino a destino. Aprende sola: cada reparto que hace se puntúa con sus km. |
| Google OR-Tools | Solver profesional | Referencia de la industria (búsqueda local guiada). Se resuelve antes en Python; en la web se comprueban sus viajes. |

### La IA propia

```
ia/
  modelo.py               la red (codificador de atención + decodificador) y las reglas del reparto
  datos_ia.py             repartos de entrenamiento con los 1.500 destinos reales de la BD
  entrenar.py             entrenamiento por refuerzo (REINFORCE con base POMO)
  exportar_escenario.js   exporta los 133 pedidos reales tal como los ve el motor
  exportar_pesos.py       pesos entrenados → web/data/ia-modelo.json
  resolver_ortools.py     Google OR-Tools con las mismas reglas → web/data/ortools.json
  validar_rutas.js        comprueba con el simulador completo los viajes de OR-Tools
  comparar.js             tabla comparativa, incertidumbre (10 tiradas) y generalización
  modelo/registro.csv     curva de entrenamiento
  resultados/             resultados de la comparación
web/ia-rutas.js           la misma red funcionando en el navegador (sin librerías)
```

Para volver a entrenar (necesita Python 3.11+, `pip install torch ortools`):

```
node ia/exportar_escenario.js
python ia/entrenar.py --minutos 90 --hilos 1              # fase general
python ia/entrenar.py --minutos 30 --hilos 1 --continuar --especializar   # ajuste al reparto real
python ia/exportar_pesos.py
python ia/resolver_ortools.py --segundos 45
node ia/comparar.js
```

`--hilos 1` importa: con dos hilos en un ordenador ocupado, PyTorch va decenas de veces más lento.

### Resultados (10 de diciembre de 2026)

La red tiene 694.528 parámetros (3 capas de atención × 8 cabezas, vectores de 128). Entrenó
57 minutos en un núcleo de CPU: 16.000 días de reparto simulados, primero generales (1.500
destinos reales) y después especializándose en variaciones de los 133 pedidos reales. Cifras del
plan, antes de las incidencias (`node ia/comparar.js`):

**Plan con las 133 entregas**

| Método | Vehículos | Viajes | Km (plan) | vs Clarke-Wright | Coste (plan) | A tiempo | Cálculo |
|---|---:|---:|---:|---:|---:|---:|---:|
| Ahorros + mejora local | 22 | 23 | 37.394 | +0.0 % | 50.402 € | 133/133 | 0.1 s |
| Google OR-Tools | 23 | 23 | 37.749 | +0.9 % | 51.542 € | 133/133 | 360 s (Python) |
| IA propia (red neuronal) | 23 | 23 | 39.059 | +4.5 % | 52.787 € | 133/133 | 4.1 s |
| IA + mejora local (híbrido) | 23 | 23 | 38.079 | +1.8 % | 51.852 € | 133/133 | 2.1 s |
| Un vehículo por pedido | 85 | 133 | 184.937 | +394.6 % | 177.308 € | 129/133 | 0.1 s |

**Incertidumbre** (10 tiradas de incidencias "muchas"): pedidos tarde de media

- Ahorros + mejora local: 0.6 de media, 4 en el peor caso
- IA propia (red neuronal): 0.7 de media, 3 en el peor caso
- Google OR-Tools: 0.8 de media, 2 en el peor caso

**Generalización** (escenarios que la IA no vio al entrenar)

| Escenario | Clarke-Wright | IA propia | Diferencia |
|---|---:|---:|---:|
| Realista, sin tráileres (solo rígidos) | 49 veh · 96.694 km | 48 veh · 96.134 km | -0.6 % |
| Realista, la mitad de los pedidos | 11 veh · 19.639 km | 12 veh · 20.729 km | +5.6 % |
| Realista, vida residual exigida 80 % | 24 veh · 37.801 km | 25 veh · 40.446 km | +7.0 % |
| Realista, solo 2 muelles de carga | 22 veh · 37.394 km | 23 veh · 39.059 km | +4.5 % |

![Curva de aprendizaje](ia/graficos/curva_aprendizaje_es.png)

Con flota por tipos, las rutas se construyen pensando en cada tamaño de vehículo; a cada ruta se
le pone el vehículo más barato que la lleva a tiempo, y se queda la alternativa más barata.
Después los viajes se reparten entre vehículos del mismo tipo (un vehículo que vuelve a Mataró
puede hacer otro viaje si llega a tiempo), se programan los muelles de carga y, por último,
se "ejecuta" el plan con las incidencias imprevistas.

## Supuestos que conviene saber

- Peso de los productos: la base de datos no lo trae; se estima por familia (por ejemplo, brik de 1 L ≈ 1,04 kg).
- Horarios de recepción: la base de datos no los trae; se asigna uno a cada centro, siempre el mismo.
- Caducidad: "fabricación sincronizada" (todo el pedido termina el mismo día y la vida útil cuenta desde ahí); con la fórmula literal del enunciado todos los pedidos llegarían caducados.
- Coste: depende del precio del gasóleo del día, así que cambia un poco de un día a otro. Las cifras de este README son con el precio guardado del 3 de diciembre de 2026 (1,429 €/L sin IVA).
- El dibujo de cada viaje usa el trazado de Mapbox (perfil coche); los km y tiempos del cálculo son los de OpenRouteService (perfil camión).
