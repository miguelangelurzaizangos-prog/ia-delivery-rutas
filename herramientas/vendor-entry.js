// Empaqueta three.js y los módulos de ejemplo que usa el mapa en un único fichero.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
window.THREE = Object.assign({}, THREE, { OrbitControls, Line2, LineMaterial, LineGeometry });
