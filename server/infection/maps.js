import { createMapLoader } from '../engine/arena-maps.js';
import { pyramidDefense } from './pyramid-defense.js';
import { pyramidWalls } from './pyramid-walls.js';
export { clearLine, spawnFor } from '../engine/arena-world.js';

export const maps = {
  pyramid: {
    name: '日轮石室',
    lighting: 'skylight',
    walls: pyramidWalls(),
    defense: pyramidDefense,
    file: 'LostCities/Pyramid2/preview/Pyramid.glb',
    points: 'LostCities/Pyramid2/preview/points.json',
    ao: 'LostCities/Pyramid2/ao.txt',
    exclude: ['Vault'],
    ladders: [-11, 5.5].map((x, i) => ({
      id: i + 1,
      bottom: [x, 0, 11.425],
      top: [x, 3.7, 11.425],
      width: 1.08,
      normal: [0, -1],
      exits: [[x, 3.7, 12.2]],
    })),
    center: [-3, 6],
  },
  depot: {
    name: '训练仓',
    center: [0, 0],
    boxes: [
      [0, -0.5, 0, 36, 1, 36],
      [-18, 2, 0, 1, 5, 36],
      [18, 2, 0, 1, 5, 36],
      [0, 2, 18, 36, 5, 1],
      [0, 2, -18, 36, 5, 1],
      [-5, 1, 0, 3, 2, 7],
      [5, 1, 0, 3, 2, 7],
      [-5, 0.5, 4.5, 3, 1, 2],
      [5, 0.5, -4.5, 3, 1, 2],
      [0, 0.55, -8, 5, 1.1, 2],
      [0, 0.55, 8, 5, 1.1, 2],
    ],
    points: Array.from({ length: 20 }, (_, i) => [
      14 * Math.cos((i * Math.PI) / 10),
      0,
      14 * Math.sin((i * Math.PI) / 10),
    ]),
  },
};

export const loadMap = createMapLoader(maps, 16);
