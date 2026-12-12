// three.js scene: nodes, lifespan bars, links, grid, labels, picking, dragging, camera.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const MAX_LABELS = 160;

function radialTexture(inner, outer = 'rgba(0,0,0,0)', size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.35, inner.replace(/[\d.]+\)$/, '0.35)'));
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function ringTexture(color, size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.strokeStyle = color;
  g.lineWidth = size * 0.05;
  g.shadowColor = color;
  g.shadowBlur = size * 0.08;
  g.beginPath();
  g.arc(size / 2, size / 2, size * 0.36, 0, Math.PI * 2);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function backgroundTexture() {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 1024;
  const g = c.getContext('2d');
  const lin = g.createLinearGradient(0, 0, 0, 1024);
  lin.addColorStop(0, '#0b1024');
  lin.addColorStop(1, '#04050c');
  g.fillStyle = lin;
  g.fillRect(0, 0, 1024, 1024);
  const rad = g.createRadialGradient(512, 380, 0, 512, 380, 700);
  rad.addColorStop(0, 'rgba(70,60,160,0.28)');
  rad.addColorStop(0.5, 'rgba(30,60,130,0.10)');
  rad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rad;
  g.fillRect(0, 0, 1024, 1024);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const nodeMaterial = () => new THREE.ShaderMaterial({
  uniforms: {},
  vertexShader: /* glsl */ `
    varying vec3 vN; varying vec3 vV; varying vec3 vC;
    void main() {
      vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
      vV = normalize(-mv.xyz);
      vC = instanceColor;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vN; varying vec3 vV; varying vec3 vC;
    void main() {
      vec3 n = normalize(vN);
      vec3 l = normalize(vec3(0.35, 0.8, 0.6));
      float diff = max(dot(n, l), 0.0);
      float rim = pow(1.0 - max(dot(n, normalize(vV)), 0.0), 2.2);
      vec3 h = normalize(l + normalize(vV));
      float spec = pow(max(dot(n, h), 0.0), 48.0);
      vec3 col = vC * (0.28 + 0.72 * diff) + vC * rim * 1.1 + vec3(spec) * 0.55 * length(vC);
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
});

export class Viewer {
  constructor(host, labelLayer, cb = {}) {
    this.host = host;
    this.labelLayer = labelLayer;
    this.cb = cb;
    this.n = 0;
    this.editMode = false;
    this.bloomOn = true;
    this.showLabels = true;
    this.showLinks = true;
    this.showBars = true;
    this.autoRotate = false;
    this.selected = -1;
    this.hovered = -1;
    this.dropTarget = -1;
    this.pending = { az: 0, pol: 0, zoom: 0 };
    this.anim = null;
    this.camAnim = null;
    this.labelDirty = true;
    this.lastLabelPick = 0;

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = backgroundTexture();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.5, 200000);
    this.camera.position.set(0, 60, 600);

    const c = (this.controls = new OrbitControls(this.camera, r.domElement));
    c.enableDamping = true;
    c.dampingFactor = 0.08;
    c.screenSpacePanning = true;
    c.zoomToCursor = true;
    c.rotateSpeed = 0.6;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    c.addEventListener('change', () => { this.labelDirty = true; });

    this.composer = new EffectComposer(r);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.75, 0.55, 0.18);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this._makeStars();
    this._makeHalos();
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.pointerPx = { x: 0, y: 0 };
    this._bindPointer();

    this.labelPool = [];
    for (let i = 0; i < MAX_LABELS; i++) {
      const d = document.createElement('div');
      d.className = 'plabel';
      d.style.display = 'none';
      labelLayer.appendChild(d);
      this.labelPool.push({ el: d, idx: -1 });
    }
    this.axisLabels = [];

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    r.setAnimationLoop(() => this._frame());
  }

  _makeStars() {
    const N = 2200;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const v = new THREE.Vector3().randomDirection();
      pos.set([v.x, v.y, v.z], i * 3);
      const b = 0.35 + Math.random() * 0.65;
      const tint = Math.random();
      col.set([b * (0.75 + 0.25 * tint), b * 0.85, b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false }));
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -10;
    this.scene.add(this.stars);
  }

  _makeHalos() {
    const mk = (tex, color) => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      s.visible = false;
      s.renderOrder = 10;
      this.scene.add(s);
      return s;
    };
    const glow = radialTexture('rgba(255,255,255,1)');
    this.haloSel = mk(glow, 0xffffff);
    this.haloSel.material.opacity = 0.35;
    this.ringSel = mk(ringTexture('#ffffff'), 0xffe9a8);
    this.haloHover = mk(glow, 0x9fd0ff);
    this.haloDrop = mk(ringTexture('#ffffff'), 0x4dffb5);
  }

  /** Allocate GPU objects for n people and the given link segment count. */
  setData(n, segCount) {
    this.disposeData();
    this.n = n;
    const sphere = new THREE.SphereGeometry(1, 28, 18);
    this.nodes = new THREE.InstancedMesh(sphere, nodeMaterial(), Math.max(n, 1));
    this.nodes.count = n;
    this.nodes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.nodes.frustumCulled = false;
    for (let i = 0; i < n; i++) this.nodes.setColorAt(i, new THREE.Color(0x888888));
    this.scene.add(this.nodes);

    const cyl = new THREE.CylinderGeometry(1, 1, 1, 14, 1, false);
    const barMat = (op) => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: op, depthWrite: false });
    this.bars = new THREE.InstancedMesh(cyl, barMat(0.62), Math.max(n, 1));
    this.barsEst = new THREE.InstancedMesh(cyl, barMat(0.22), Math.max(n, 1));
    for (const b of [this.bars, this.barsEst]) {
      b.count = n;
      b.frustumCulled = false;
      b.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < n; i++) b.setColorAt(i, new THREE.Color(0x888888));
      this.scene.add(b);
    }
    this.barEst = new Uint8Array(n);

    const lg = new THREE.BufferGeometry();
    this.linkPosAttr = new THREE.BufferAttribute(new Float32Array(Math.max(segCount, 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
    this.linkColAttr = new THREE.BufferAttribute(new Float32Array(Math.max(segCount, 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
    lg.setAttribute('position', this.linkPosAttr);
    lg.setAttribute('color', this.linkColAttr);
    lg.setDrawRange(0, segCount * 2);
    this.segCount = segCount;
    this.links = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.links.frustumCulled = false;
    this.scene.add(this.links);

    // dense trees: dimmer additive links and softer bloom so they don't wash out to white
    const density = Math.min(1, Math.sqrt(400 / Math.max(400, n)));
    this.links.material.opacity = 0.2 + 0.55 * density;
    this.bloom.strength = 0.35 + 0.4 * density;

    this.cur = null;
    this.selected = this.hovered = this.dropTarget = -1;
    this.labelText = new Array(n).fill('');
  }

  disposeData() {
    for (const k of ['nodes', 'bars', 'barsEst', 'links']) {
      const o = this[k];
      if (!o) continue;
      this.scene.remove(o);
      o.geometry.dispose();
      o.material.dispose();
      this[k] = null;
    }
  }

  setLabels(texts, sexes, lens) { this.labelText = texts; this.labelSex = sexes; this.labelLen = lens; this.labelDirty = true; for (const l of this.labelPool) l.idx = -1; }

  setPersonColors(rgb, est) {
    const col = new THREE.Color();
    for (let i = 0; i < this.n; i++) {
      col.setRGB(rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]);
      this.nodes.setColorAt(i, col);
      this.bars.setColorAt(i, col);
      this.barsEst.setColorAt(i, col);
    }
    if (est) this.barEst.set(est);
    for (const m of [this.nodes, this.bars, this.barsEst]) if (m.instanceColor) m.instanceColor.needsUpdate = true;
    if (this.cur) this._apply();
  }

  setLinkColors(rgb) {
    this.linkColAttr.array.set(rgb);
    this.linkColAttr.needsUpdate = true;
  }

  /** targets: {node, bs, be (Float32Array 3n), link (Float32Array), scale, barW} */
  setTargets(t, animate = true, ms = 1100) {
    const copy = (s) => ({ node: s.node.slice(), bs: s.bs.slice(), be: s.be.slice(), link: s.link.slice(), scale: s.scale, barW: s.barW });
    if (!this.cur || !animate) {
      this.cur = copy(t);
      this.anim = null;
      this._apply();
      return;
    }
    this.anim = { from: copy(this.cur), to: t, t0: performance.now(), ms };
  }

  _apply() {
    const { node, bs, be, scale, barW, link } = this.cur;
    const m = this.nodes.instanceMatrix.array;
    for (let i = 0; i < this.n; i++) {
      const o = i * 16;
      m.fill(0, o, o + 16);
      m[o] = m[o + 5] = m[o + 10] = scale;
      m[o + 12] = node[3 * i]; m[o + 13] = node[3 * i + 1]; m[o + 14] = node[3 * i + 2];
      m[o + 15] = 1;
    }
    this.nodes.instanceMatrix.needsUpdate = true;
    this.nodes.boundingSphere = null;

    const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), mid = new THREE.Vector3();
    const q = new THREE.Quaternion(), s = new THREE.Vector3(), mat = new THREE.Matrix4(), zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.n; i++) {
      dir.set(be[3 * i] - bs[3 * i], be[3 * i + 1] - bs[3 * i + 1], be[3 * i + 2] - bs[3 * i + 2]);
      const len = dir.length();
      let target = zero;
      if (len > 0.05 && this.showBars) {
        mid.set((bs[3 * i] + be[3 * i]) / 2, (bs[3 * i + 1] + be[3 * i + 1]) / 2, (bs[3 * i + 2] + be[3 * i + 2]) / 2);
        q.setFromUnitVectors(up, dir.multiplyScalar(1 / len));
        s.set(barW, len, barW);
        target = mat.compose(mid, q, s);
      }
      const est = this.barEst[i];
      this.bars.setMatrixAt(i, est ? zero : target);
      this.barsEst.setMatrixAt(i, est ? target : zero);
    }
    for (const b of [this.bars, this.barsEst]) { b.instanceMatrix.needsUpdate = true; b.boundingSphere = null; }

    this.linkPosAttr.array.set(link);
    this.linkPosAttr.needsUpdate = true;
    this.links.geometry.boundingSphere = null;
    this.labelDirty = true;
  }

  nodePos(i, v = new THREE.Vector3()) {
    const a = this.cur.node;
    return v.set(a[3 * i], a[3 * i + 1], a[3 * i + 2]);
  }

  /** Grid polylines (already in 3D) and axis labels. */
  setGrid(minorPos, majorPos, labels) {
    for (const k of ['gridMinor', 'gridMajor']) if (this[k]) { this.scene.remove(this[k]); this[k].geometry.dispose(); }
    const mk = (pos, color, op) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false }));
      l.frustumCulled = false;
      l.renderOrder = -1;
      this.scene.add(l);
      return l;
    };
    this.gridMinor = mk(minorPos, 0x5a6fa8, 0.16);
    this.gridMajor = mk(majorPos, 0x7f95d8, 0.38);
    for (const a of this.axisLabels) a.el.remove();
    this.axisLabels = labels.map((l) => {
      const el = document.createElement('div');
      el.className = `axlabel ${l.side}`;
      el.innerHTML = `<span>${l.text}</span>${l.sub ? `<small>${l.sub}</small>` : ''}`;
      this.labelLayer.appendChild(el);
      return { el, p: new THREE.Vector3(...l.p) };
    });
  }

  setCursor(pos) {
    if (this.cursor) { this.scene.remove(this.cursor); this.cursor.geometry.dispose(); this.cursor = null; }
    if (!pos) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.cursor = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd36b, transparent: true, opacity: 0.95, depthWrite: false }));
    this.cursor.frustumCulled = false;
    this.scene.add(this.cursor);
  }

  setSelected(i) { this.selected = i; this.labelDirty = true; }

  // ---------- camera ----------
  fitTo(box, { animate = true, dir } = {}) {
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const vfov = (this.camera.fov * Math.PI) / 180;
    const { left = 0, right = 0 } = this.insets || {};
    const W = this.host.clientWidth || 1;
    const usable = Math.max(0.3, (W - left - right) / W);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect * usable);
    const dist = Math.max(size.y / 2 / Math.tan(vfov / 2), size.x / 2 / Math.tan(hfov / 2), 60) * 1.12 + size.z / 2;
    const d = (dir || new THREE.Vector3(0, 0.12, 1)).clone().normalize();
    this._flyCam(center.clone().addScaledVector(d, dist), center, animate);
    this._updateClip(Math.max(size.length(), dist));
  }

  _updateClip(scale) {
    this.camera.near = Math.max(0.1, scale / 5000);
    this.camera.far = scale * 40;
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = scale * 10;
  }

  flyToPerson(i, distance) {
    if (i < 0 || !this.cur) return;
    const p = this.nodePos(i);
    const off = this.camera.position.clone().sub(this.controls.target);
    const d = Math.max(distance ?? Math.min(off.length(), 160), (this.cur?.scale || 3) * 55);
    off.setLength(d);
    this._flyCam(p.clone().add(off), p, true);
  }

  _flyCam(pos, target, animate) {
    if (!animate) {
      this.camera.position.copy(pos); this.controls.target.copy(target); this.controls.update();
      return;
    }
    this.camAnim = { p0: this.camera.position.clone(), t0: this.controls.target.clone(), p1: pos, t1: target, start: performance.now(), ms: 1000 };
  }

  view(preset) {
    const target = this.controls.target.clone();
    const dist = this.camera.position.distanceTo(target);
    const dirs = { front: [0, 0.001, 1], top: [0, 1, 0.0015], iso: [0.8, 0.55, 1], side: [1, 0.05, 0.05] };
    const d = new THREE.Vector3(...dirs[preset]).normalize();
    this._flyCam(target.clone().addScaledVector(d, dist), target, true);
  }

  nudge(az, pol) { this.pending.az += az; this.pending.pol += pol; }
  zoom(f) { this.pending.zoom += f; }
  pan(dx, dy) {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
    const upv = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
    const delta = right.multiplyScalar(dx * dist * 0.08).add(upv.multiplyScalar(dy * dist * 0.08));
    this.camera.position.add(delta);
    this.controls.target.add(delta);
  }

  _applyPending() {
    const p = this.pending;
    if (Math.abs(p.az) < 1e-4 && Math.abs(p.pol) < 1e-4 && Math.abs(p.zoom) < 1e-4) return;
    const k = 0.16;
    const az = p.az * k, pol = p.pol * k, zm = p.zoom * k;
    p.az -= az; p.pol -= pol; p.zoom -= zm;
    const off = this.camera.position.clone().sub(this.controls.target);
    const sph = new THREE.Spherical().setFromVector3(off);
    sph.theta += az;
    sph.phi = THREE.MathUtils.clamp(sph.phi + pol, 0.01, Math.PI - 0.01);
    sph.radius *= Math.exp(-zm);
    off.setFromSpherical(sph);
    this.camera.position.copy(this.controls.target).add(off);
  }

  // ---------- picking & dragging ----------
  _bindPointer() {
    const el = this.renderer.domElement;
    let down = null;
    const setPtr = (e) => {
      const r = el.getBoundingClientRect();
      this.pointerPx = { x: e.clientX - r.left, y: e.clientY - r.top };
      this.pointer.set((this.pointerPx.x / r.width) * 2 - 1, -(this.pointerPx.y / r.height) * 2 + 1);
    };
    el.addEventListener('pointermove', (e) => {
      setPtr(e);
      if (this.drag) {
        if (!this.drag.moved && Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) > 4) {
          this.drag.moved = true;
          this.cb.onDragStart?.(this.drag.i);
        }
        if (this.drag.moved) {
          this.raycaster.setFromCamera(this.pointer, this.camera);
          const hit = this.cb.surfaceHit?.(this.raycaster.ray);
          if (hit) this.cb.onDragMove?.(this.drag.i, hit);
          const t = this.pick(this.drag.i);
          this.dropTarget = t;
        }
        return;
      }
      this.hoverDirty = true;
    });
    el.addEventListener('pointerdown', (e) => {
      setPtr(e);
      down = { x: e.clientX, y: e.clientY, b: e.button };
      if (this.editMode && e.button === 0) {
        const i = this.pick();
        if (i >= 0) {
          this.drag = { i, x: e.clientX, y: e.clientY, moved: false };
          this.controls.enabled = false;
          el.setPointerCapture(e.pointerId);
        }
      }
    });
    el.addEventListener('pointerup', (e) => {
      setPtr(e);
      if (this.drag) {
        const d = this.drag;
        this.drag = null;
        this.controls.enabled = true;
        el.releasePointerCapture?.(e.pointerId);
        if (d.moved) {
          const t = this.dropTarget;
          this.dropTarget = -1;
          this.cb.onDragEnd?.(d.i, t, { x: e.clientX, y: e.clientY });
          down = null;
          return;
        }
      }
      if (down && down.b === 0 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
        const i = this.pick();
        this.cb.onSelect?.(i);
      }
      down = null;
    });
    el.addEventListener('dblclick', () => {
      const i = this.pick();
      if (i >= 0) this.cb.onFocus?.(i);
    });
    el.addEventListener('pointerleave', () => { this.hovered = -1; this.cb.onHover?.(-1); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  pick(exclude = -1) {
    if (!this.nodes || !this.cur) return -1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const objs = [this.nodes];
    if (this.showBars) objs.push(this.bars, this.barsEst);
    const hits = this.raycaster.intersectObjects(objs, false);
    for (const h of hits) if (h.instanceId !== undefined && h.instanceId !== exclude) return h.instanceId;
    // fall back to screen-space proximity for tiny nodes
    const r = this.renderer.domElement.getBoundingClientRect();
    let best = -1, bestD = 9 * 9;
    const v = new THREE.Vector3();
    for (let i = 0; i < this.n; i++) {
      if (i === exclude) continue;
      this.nodePos(i, v).project(this.camera);
      if (v.z > 1) continue;
      const dx = ((v.x + 1) / 2) * r.width - this.pointerPx.x;
      const dy = ((1 - v.y) / 2) * r.height - this.pointerPx.y;
      const d = dx * dx + dy * dy;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  // ---------- frame ----------
  /** Shift the projection centre so content centres in the area not covered by side panels. */
  setInsets(left = 0, right = 0) {
    this.insets = { left, right };
    this.resize();
  }

  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    const { left = 0, right = 0 } = this.insets || {};
    const shift = (left - right) / 2;
    if (shift) this.camera.setViewOffset(w, h, -shift, 0, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.labelDirty = true;
  }

  _frame() {
    const now = performance.now();
    if (this.anim) {
      const { from, to, t0, ms } = this.anim;
      const t = Math.min(1, (now - t0) / ms);
      const e = ease(t);
      const lerpArr = (out, a, b) => { for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * e; };
      lerpArr(this.cur.node, from.node, to.node);
      lerpArr(this.cur.bs, from.bs, to.bs);
      lerpArr(this.cur.be, from.be, to.be);
      lerpArr(this.cur.link, from.link, to.link);
      this.cur.scale = from.scale + (to.scale - from.scale) * e;
      this.cur.barW = from.barW + (to.barW - from.barW) * e;
      this._apply();
      if (t >= 1) { this.anim = null; this.cb.onAnimDone?.(); }
    }
    if (this.camAnim) {
      const a = this.camAnim;
      const t = Math.min(1, (now - a.start) / a.ms);
      const e = ease(t);
      this.camera.position.lerpVectors(a.p0, a.p1, e);
      this.controls.target.lerpVectors(a.t0, a.t1, e);
      if (t >= 1) this.camAnim = null;
      this.labelDirty = true;
    }
    this._applyPending();
    this.controls.autoRotate = this.autoRotate && !this.drag;
    this.controls.autoRotateSpeed = 0.6;
    this.controls.update();

    if (this.hoverDirty && !this.drag) {
      this.hoverDirty = false;
      const i = this.pick();
      if (i !== this.hovered) {
        this.hovered = i;
        this.renderer.domElement.style.cursor = i >= 0 ? (this.editMode ? 'grab' : 'pointer') : '';
      }
      this.cb.onHover?.(i, this.pointerPx);
    }
    if (this.drag?.moved) this.renderer.domElement.style.cursor = 'grabbing';

    this._updateHalos(now);
    this.stars.position.copy(this.camera.position);
    this.stars.scale.setScalar(this.camera.far * 0.8);
    this._updateLabels(now);

    if (this.bloomOn) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  _updateHalos(now) {
    const s = this.cur ? this.cur.scale : 3;
    const put = (sprite, i, mult) => {
      if (i < 0 || !this.cur || i >= this.n) { sprite.visible = false; return; }
      sprite.visible = true;
      this.nodePos(i, sprite.position);
      sprite.scale.setScalar(s * mult);
    };
    const pulse = 1 + 0.12 * Math.sin(now / 260);
    put(this.haloSel, this.selected, 5 * pulse);
    put(this.ringSel, this.selected, 4.2 * pulse);
    put(this.haloHover, this.hovered !== this.selected ? this.hovered : -1, 5);
    put(this.haloDrop, this.dropTarget, 5.5 * pulse);
  }

  _updateLabels(now) {
    const r = this.renderer.domElement;
    const W = r.clientWidth, H = r.clientHeight;
    const v = new THREE.Vector3();
    const toScreen = (p) => {
      v.copy(p).project(this.camera);
      return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, z: v.z };
    };
    // axis labels every frame (few); drop ones that would overlap a label already shown
    const shown = [];
    for (const a of this.axisLabels) {
      const s = toScreen(a.p);
      let ok = s.z < 1 && s.x > -80 && s.x < W + 80 && s.y > -40 && s.y < H + 40;
      if (ok) {
        const r = { x0: s.x - 44, x1: s.x + 44, y0: s.y - 15, y1: s.y + 15 };
        ok = !shown.some((o) => r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0);
        if (ok) shown.push(r);
      }
      a.el.style.display = ok ? '' : 'none';
      if (ok) a.el.style.transform = `translate(${s.x}px, ${s.y}px)`;
    }
    if (!this.cur || !this.showLabels) {
      for (const l of this.labelPool) l.el.style.display = 'none';
      return;
    }
    if ((this.labelDirty && now - this.lastLabelPick > 120) || now - this.lastLabelPick > 600) {
      this.lastLabelPick = now;
      this.labelDirty = false;
      this._pickLabels(W, H);
    }
    const p = new THREE.Vector3();
    for (const l of this.labelPool) {
      if (l.idx < 0) continue;
      const s = toScreen(this.nodePos(l.idx, p));
      if (s.z >= 1) { l.el.style.display = 'none'; continue; }
      l.el.style.display = '';
      l.el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
    }
  }

  _pickLabels(W, H) {
    const cam = this.camera;
    const tanH = Math.tan((cam.fov * Math.PI) / 360);
    const v = new THREE.Vector3();
    const cands = [];
    const scale = this.cur.scale;
    for (let i = 0; i < this.n; i++) {
      this.nodePos(i, v);
      const dist = v.distanceTo(cam.position);
      v.project(cam);
      if (v.z > 1 || v.x < -1.05 || v.x > 1.05 || v.y < -1.05 || v.y > 1.05) continue;
      const pr = (scale * H) / (2 * dist * tanH);
      const forced = i === this.selected || i === this.hovered;
      if (pr < 2.2 && !forced) continue;
      if (this.dimmed?.[i] && !forced) continue;
      cands.push({ i, x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, pr: forced ? 1e9 : pr });
    }
    cands.sort((a, b) => b.pr - a.pr);
    const placed = [];
    const chosen = [];
    for (const c of cands) {
      if (chosen.length >= MAX_LABELS) break;
      const len = this.labelLen?.[c.i] ?? 12;
      const w = Math.min(200, 24 + len * 6.8), h = 32;
      const rect = { x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y + 6, y1: c.y + 6 + h };
      if (c.pr < 1e9 && placed.some((p) => rect.x0 < p.x1 && rect.x1 > p.x0 && rect.y0 < p.y1 && rect.y1 > p.y0)) continue;
      placed.push(rect);
      chosen.push(c.i);
    }
    const keep = new Set(chosen);
    const free = [];
    for (const l of this.labelPool) {
      if (l.idx >= 0 && keep.has(l.idx)) keep.delete(l.idx);
      else { l.idx = -1; l.el.style.display = 'none'; free.push(l); }
    }
    for (const i of keep) {
      const l = free.pop();
      if (!l) break;
      l.idx = i;
      l.el.className = `plabel sex-${this.labelSex?.[i] || 'U'}`;
      l.el.innerHTML = this.labelText[i];
    }
    for (const l of this.labelPool) l.el.classList.toggle('is-selected', l.idx === this.selected && l.idx >= 0);
  }
}
