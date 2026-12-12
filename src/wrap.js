// Maps 2D layout coordinates (u, v) onto 3D surfaces: flat wall, arc, or cylinder.
import * as THREE from 'three';

export function makeWrap(shape, mode, bounds, pad = 32) {
  const uc = (bounds.minU + bounds.maxU) / 2;
  const vc = (bounds.minV + bounds.maxV) / 2;
  const alongV = mode === 'timeline'; // timeline wraps lanes around the time axis
  const extent = alongV ? bounds.maxV - bounds.minV + pad : bounds.maxU - bounds.minU + pad;
  let span = 0;
  if (shape === 'arc') span = Math.PI;
  else if (shape === 'cylinder') span = (2 * Math.PI * extent) / (extent + pad * 1.5);
  const R = span ? Math.max(extent / span, 40) : 0;

  const fwd = (u, v, out, o) => {
    if (!span) { out[o] = u - uc; out[o + 1] = v - vc; out[o + 2] = 0; return; }
    if (alongV) {
      const t = (v - vc) / R;
      out[o] = u - uc; out[o + 1] = R * Math.sin(t); out[o + 2] = R * Math.cos(t) - R;
    } else {
      const t = (u - uc) / R;
      out[o] = R * Math.sin(t); out[o + 1] = v - vc; out[o + 2] = R * Math.cos(t) - R;
    }
  };

  const inv = (p) => {
    if (!span) return [p.x + uc, p.y + vc];
    if (alongV) return [p.x + uc, Math.atan2(p.y, p.z + R) * R + vc];
    return [Math.atan2(p.x, p.z + R) * R + uc, p.y + vc];
  };

  /** Intersect a ray with the surface; returns a world point or null. */
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const intersect = (ray) => {
    if (!span) return ray.intersectPlane(plane, new THREE.Vector3());
    // cylinder axis: y (gen/years) or x (timeline), centred at z = -R
    const o = ray.origin.clone(); o.z += R;
    const d = ray.direction;
    const [oa, ob, da, db] = alongV ? [o.y, o.z, d.y, d.z] : [o.x, o.z, d.x, d.z];
    const A = da * da + db * db, B = 2 * (oa * da + ob * db), C = oa * oa + ob * ob - R * R;
    const disc = B * B - 4 * A * C;
    if (A < 1e-9 || disc < 0) return null;
    const sq = Math.sqrt(disc);
    const cands = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)].filter((t) => t > 0);
    for (const t of cands) {
      const p = ray.at(t, new THREE.Vector3());
      const ang = alongV ? Math.atan2(p.y, p.z + R) : Math.atan2(p.x, p.z + R);
      if (Math.abs(ang) <= span / 2 + 0.15) return p;
    }
    return cands.length ? ray.at(cands[0], new THREE.Vector3()) : null;
  };

  return { fwd, inv, intersect, R, span, alongV };
}
