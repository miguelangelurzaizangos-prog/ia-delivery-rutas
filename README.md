# Proyecto 1 · Plataforma de distribución de mercancías perecederas

Simulador de rutas para IA DELIVERY SL (Mataró). Lee los pedidos de la base de datos
BDIADelivery, calcula las rutas de reparto con distancias reales por carretera, la flota
mínima de camiones propios y lo enseña en un mapa interactivo con los camiones moviéndose.

## Cómo abrirlo (Windows)

Doble clic en **`abrir-mapa.bat`**. Se abre una ventana negra (el servidor) y el navegador
en http://localhost:8000. Deja la ventana negra abierta mientras uses el mapa.

Si prefieres hacerlo a mano:

```
cd web
python -m http.server 8000
```

y abre http://localhost:8000 (no vale abrir el html con doble clic).
Hace falta internet: el mapa de fondo y las carreteras vienen de Mapbox.

## Estructura

```
abrir-mapa.bat          abre el mapa con un doble clic
web/                    VERSIÓN PRINCIPAL (Mapbox + deck.gl)
  index.html            página: paneles, línea de tiempo, tablas
  app.js                el mapa: capas, cámara, selección, animación
  config.js             tu token público de Mapbox
  motor-rutas.js        el motor de rutas (sin dependencias, navegador y Node)
  carreteras.js         pide a Mapbox el trazado por carretera de cada viaje
  data/pedidos.json     pedidos y destinos extraídos de la BD
  data/distancias.json  km por carretera (perfil camión) entre todos los puntos
  data/trazados.json    trazados ya descargados (para no volver a pedirlos)
  data/geo.json         provincias de España
  vendor/               mapbox-gl 3.36 y deck.gl 9.4
maqueta-3d/             versión anterior con three.js (funciona sin internet)
herramientas/
  parse_sql.py          volcado MySQL → web/data/pedidos.json
  calcular_distancias.py  OpenRouteService → web/data/distancias.json
  vendor-entry.js       entrada de esbuild para la maqueta three.js
pruebas/
  probar-motor.js       pruebas del motor (cada pedido una vez, capacidad, sin solapes…)
  probar-carretera.js   compara distancias reales con la línea recta
```

## Regenerar los datos

```
python herramientas/parse_sql.py BDIADelivery_MySQL.sql web/data/pedidos.json
python herramientas/calcular_distancias.py      # pide tu clave de OpenRouteService
```

`calcular_distancias.py` usa la dirección nueva de la API (`api.heigit.org/openrouteservice`):
la antigua `api.openrouteservice.org` dejó de funcionar el 24-11-2026.

## Pruebas

```
cd pruebas
node probar-motor.js ruta/a/BDIADelivery_MySQL.sql
node probar-carretera.js
```

## Algoritmos

| Algoritmo | Idea |
|---|---|
| Un camión por pedido | Línea base: cada pedido es un viaje (lo que hace la subcontrata). |
| Vecino más cercano | Desde Mataró, ir siempre al pedido más cercano que quepa y llegue a tiempo. |
| Ahorros + mejora local | Clarke-Wright: unir los viajes que más km ahorran juntos; luego 2-opt y recolocación de pedidos entre viajes. |

Después, los viajes se reparten entre camiones: un camión que vuelve a Mataró puede hacer
otro viaje si los pedidos siguen llegando antes de su fecha límite. Eso da la flota mínima.

## Supuestos

- Distancias reales por carretera con perfil camión (OpenRouteService).
- Tiempo de cada tramo: el que tarda un camión por esas carreteras según OpenRouteService, sin pasar
  de 90 km/h de media (límite de la DGT para camiones en autovía; 80 en carretera convencional).
  Se puede cambiar a "velocidad media fija" (km ÷ velocidad), como dice el enunciado.
- Hora punta: al cruzar 22 áreas metropolitanas (Madrid, Barcelona, Valencia, Sevilla…) el camión va
  más lento según la hora y el día (laborable, viernes, sábado, domingo o festivo). En pleno pico,
  cruzar Madrid, Barcelona o Valencia cuesta un 85 % más. Calibrado con el TomTom Traffic Index 2025.
  El tiempo en atasco cuenta como conducción para el tacógrafo.
- Coste por km constante; flota homogénea.
- Un conductor por viaje con descansos de la normativa europea (4,5 h + 45 min, 9 h/día + 11 h).
- Caducidad: por defecto "fabricación sincronizada" (ver notas del proyecto); la fórmula
  literal del enunciado se puede activar desde la interfaz.
- El dibujo de cada viaje usa el trazado de Mapbox (perfil coche); los km del cálculo son los de
  OpenRouteService (perfil camión).
