import * as THREE from 'three';
import http from 'node:http';

const data = await new Promise<any>((resolve, reject) => {
  http
    .get('http://127.0.0.1:3300/api/map/markers', (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    })
    .on('error', reject);
});
const markers = data.snapshot.markers.filter(
  (m: any) => m.label === '临东金融中心(LFC)' || m.label === '怒江商务港',
);
for (const m of markers) {
  const g = m.geometry;
  const polys =
    g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  for (const rings of polys) {
    const contour = rings[0].map(([x, z]: number[]) => new THREE.Vector2(x, z));
    const holes = rings
      .slice(1)
      .map((r: number[][]) => r.map(([x, z]) => new THREE.Vector2(x, z)));
    const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
    const pts = [contour, ...holes].flat();
    let maxEdge = 0;
    let maxIdx = 0;
    let outOfRange = 0;
    for (const t of tris) {
      for (const i of t) {
        maxIdx = Math.max(maxIdx, i);
        if (i < 0 || i >= pts.length) outOfRange += 1;
      }
      for (let k = 0; k < 3; k += 1) {
        const a = pts[t[k]];
        const b = pts[t[(k + 1) % 3]];
        if (a && b) maxEdge = Math.max(maxEdge, a.distanceTo(b));
      }
    }
    console.log(
      m.label,
      'rings',
      rings.length,
      'pts',
      pts.length,
      'tris',
      tris.length,
      'maxIdx',
      maxIdx,
      'maxEdge',
      Math.round(maxEdge),
      'outOfRange',
      outOfRange,
    );
  }
}
