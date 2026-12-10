import fs from 'node:fs';

const source = JSON.parse(fs.readFileSync('public/world-countries.geojson', 'utf8'));

function project([longitude, latitude]) {
  return [
    ((longitude + 180) / 360 * 720).toFixed(1),
    ((90 - latitude) / 180 * 350).toFixed(1)
  ];
}

function ringPath(ring) {
  let path = '';
  let previousLongitude = null;
  for (let index = 0; index < ring.length; index += 1) {
    const [longitude, latitude] = ring[index];
    const [x, y] = project([longitude, latitude]);
    if (index === 0 || (previousLongitude !== null && Math.abs(longitude - previousLongitude) > 180)) {
      path += `M${x},${y} `;
    } else {
      path += `L${x},${y} `;
    }
    previousLongitude = longitude;
  }
  return `${path}Z `;
}

function geometryPath(geometry) {
  if (geometry.type === 'Polygon') {
    return geometry.coordinates.map(ringPath).join('');
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.flatMap((polygon) => polygon.map(ringPath)).join('');
  }
  return '';
}

const countryPaths = source.features
  .map((feature) => `<path d="${geometryPath(feature.geometry)}"/>`)
  .join('');

fs.writeFileSync(
  'public/world-map.svg',
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 350"><g fill="#edf1f5" stroke="#d6dee7" stroke-width="0.7" stroke-linejoin="round">${countryPaths}</g></svg>`,
  'utf8'
);
