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
| Pedidos | Base de datos del grupo en Supabase, con el volumen de cada producto (`productos.volumen_litros`). Un pedido va entero en un solo vehículo, como dice el enunciado. |
| Vehículos | Furgoneta (4 palés, 1 t), camión rígido (18 palés, 9,35 t) y tráiler frigorífico (33 palés, 25 t), con consumo, equipo de frío y coste por día. Editables. |
| Carreteras | Km y tiempo real del camión en cada tramo (OpenRouteService, perfil camión); nunca más de 90 km/h de media (límite de la DGT). |
| Tráfico | Hora punta en 22 áreas metropolitanas según la hora y el día (laborable, viernes, sábado, domingo o festivo). Calibrado con el TomTom Traffic Index 2025. |
| Tiempo | Previsión real hora a hora en cada provincia (Open-Meteo): lluvia, nieve, niebla y rachas de viento frenan a los camiones. |
| Conductores | Reglamento CE 561/2006 completo: 45 min de pausa cada 4,5 h; 9 h al día (10 h dos veces por semana); descanso de 11 h (9 h tres veces); jornada de 13 o 15 h; 56 h a la semana. |
| Paradas | Repostajes según la autonomía; carga y descarga según los palés; esperas si el cliente está cerrado (una espera larga sirve de descanso). |
| Almacén | Muelles de carga en Mataró: si se juntan muchas salidas, los vehículos hacen cola. |
| Clientes | Horario de recepción de cada centro (24 h, de lunes a sábado o solo por la mañana). |
| Incidencias | Accidentes, retenciones, obras y cortes de carretera que el plan no conocía; también se puede cortar una carretera pinchando en el mapa. Se compara el plan con lo que pasa de verdad. |
| Costes | Gasóleo según la carga (precio del día del Ministerio, sin IVA), equipo de frío, conductor, dietas, mantenimiento, peajes y vehículos. CO₂ a 2,68 kg por litro. |

En **Ajustes** hay un botón **"Como el enunciado"** que vuelve a las suposiciones del enunciado:
flota homogénea en unidades, velocidad media fija, sin tráfico ni incidencias y coste por km constante.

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
  vendor/                 mapbox-gl 3.36 y deck.gl 9.4
maqueta-3d/               versión anterior con three.js (funciona sin internet)
herramientas/
  descargar_supabase.py   Supabase → web/data/pedidos.json (volumen y peso incluidos)
  descargar_meteo.py      Open-Meteo → web/data/meteo.json
  descargar_precios.py    Ministerio (precio del gasóleo) → web/data/precios.json
  calcular_distancias.py  OpenRouteService → web/data/distancias.json
  parse_sql.py            volcado MySQL → pedidos.json (sin volumen)
pruebas/
  probar-motor.js         capacidad, cada pedido una vez, sin solapes y normativa de conducción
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
node pruebas/probar-motor.js [ruta/a/BDIADelivery_MySQL.sql]
```

## Algoritmos

No hay modelos de IA entrenados: el problema es de optimización de rutas (VRP) y se resuelve
con algoritmos de búsqueda heurística.

| Algoritmo | Idea |
|---|---|
| Un vehículo por pedido | Línea base: cada pedido es un viaje (lo que hace la subcontrata). |
| Vecino más cercano | Desde Mataró, ir siempre al pedido más cercano que quepa y llegue a tiempo. |
| Ahorros + mejora local | Clarke-Wright: unir los viajes que más km ahorran juntos; luego 2-opt y recolocación de pedidos entre viajes. |

Con flota por tipos, las rutas se construyen pensando en cada tamaño de vehículo; a cada ruta se
le pone el vehículo más barato que la lleva a tiempo, y se queda la alternativa más barata.
Después los viajes se reparten entre vehículos del mismo tipo (un vehículo que vuelve a Mataró
puede hacer otro viaje si llega a tiempo), se programan los muelles de carga y, por último,
se "ejecuta" el plan con las incidencias imprevistas.

## Supuestos que conviene saber

- Peso de los productos: la base de datos no lo trae; se estima por familia (por ejemplo, brik de 1 L ≈ 1,04 kg).
- Horarios de recepción: la base de datos no los trae; se asigna uno a cada centro, siempre el mismo.
- Caducidad: por defecto "fabricación sincronizada"; la fórmula literal del enunciado se puede activar en Ajustes.
- El dibujo de cada viaje usa el trazado de Mapbox (perfil coche); los km y tiempos del cálculo son los de OpenRouteService (perfil camión).
