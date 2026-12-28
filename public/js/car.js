import * as THREE from '/vendor/three.module.js';
import { getVehicle } from './config.js';

const FINISHES = {
  gloss:    { roughness: 0.14, metalness: 0.45, emissive: 0.0,  clearcoat: 1.0,  clearcoatRoughness: 0.05, envMapIntensity: 1.45 },
  metallic: { roughness: 0.24, metalness: 0.90, emissive: 0.03, clearcoat: 0.85, clearcoatRoughness: 0.12, envMapIntensity: 1.60 },
  matte:    { roughness: 0.78, metalness: 0.14, emissive: 0.0,  clearcoat: 0.08, clearcoatRoughness: 0.65, envMapIntensity: 0.65 },
  chrome:   { roughness: 0.04, metalness: 1.0,  emissive: 0.04, clearcoat: 1.0,  clearcoatRoughness: 0.02, envMapIntensity: 1.90 },
};

let _carbonTex = null;
let _tireBumpTex = null;
let _contactShadowTex = null;

function getCarbonWeaveTexture() {
  if (_carbonTex || typeof document === 'undefined') return _carbonTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#121720';
  ctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 8) {
    for (let x = 0; x < 64; x += 8) {
      const alt = ((x + y) / 8) % 2 === 0;
      ctx.fillStyle = alt ? '#232b3a' : '#161c26';
      ctx.fillRect(x, y, 7, 4);
      ctx.fillStyle = alt ? '#10151e' : '#2a3446';
      ctx.fillRect(x, y + 4, 7, 4);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  _carbonTex = tex;
  return _carbonTex;
}

function getTireBumpTexture() {
  if (_tireBumpTex || typeof document === 'undefined') return _tireBumpTex;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#303030';
  for (let y = 0; y < 64; y += 8) {
    ctx.fillRect(0, y, 64, 2);
  }
  ctx.fillRect(18, 0, 3, 64);
  ctx.fillRect(43, 0, 3, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  _tireBumpTex = tex;
  return _tireBumpTex;
}

function getContactShadowTexture() {
  if (_contactShadowTex || typeof document === 'undefined') return _contactShadowTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(64, 64, 10, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.72)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.38)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  _contactShadowTex = tex;
  return _contactShadowTex;
}

const TINTS = {
  light: { color: 0x2c6d8c, opacity: 0.55, emissive: 0x0a3550, emissiveIntensity: 0.22 },
  medium: { color: 0x09243c, opacity: 0.82, emissive: 0x0a4d7a, emissiveIntensity: 0.28 },
  dark: { color: 0x05101c, opacity: 0.94, emissive: 0x082840, emissiveIntensity: 0.16 },
  limo: { color: 0x02060c, opacity: 1.0, emissive: 0x04121e, emissiveIntensity: 0.1 },
};

function safeHex(value, fallback) {
  return (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) ? value : fallback;
}

function lvl(levels, key) {
  const n = Math.floor(Number(levels && levels[key]));
  return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 0;
}

/**
 * Procedural futuristic sports car mesh with configurable vehicle silhouette,
 * paint finish, stripes, wheels, spoiler, tint, lights, underglow and visible
 * performance-upgrade details. Keeps the v1 `createCarMesh(color, name)`
 * and `userData.wheels` / `frontWheels` contracts for wheel animation.
 */
export function createCarMesh(color = '#ff3b5c', name = '', options = {}) {
  const veh = getVehicle(options.vehicleId);
  const shape = veh.shape || {};
  const length = shape.length || 4.4;
  const width = shape.width || 2.1;
  const ride = shape.rideHeight || 0.55;
  const cabinH = shape.cabinHeight || 0.6;
  const nose = shape.nose || 0.35;

  const finish = FINISHES[options.finish] ? options.finish : 'gloss';
  const finishSpec = FINISHES[finish];
  const stripeStyle = ['none', 'dual', 'center', 'side'].includes(options.stripeStyle) ? options.stripeStyle : 'none';
  const wheelStyle = options.wheelStyle || 'spoke';
  const spoilerStyle = options.spoilerStyle || 'wing';
  const decal = ['none', 'number', 'chevron', 'flame'].includes(options.decal) ? options.decal : 'none';
  const category = veh.category || 'Sports';
  const underglowColor = safeHex(options.underglowColor || options.accentColor, '#00e5ff');
  const rimColor = safeHex(options.rimColor, '#c8d8e8');
  const tintKey = TINTS[options.windowTint] ? options.windowTint : 'medium';
  const tintSpec = TINTS[tintKey];
  const headlightColor = safeHex(options.headlightColor, '#dafaff');
  const taillightColor = safeHex(options.taillightColor, '#ff2a5c');
  const levels = options.upgradeLevels || {};
  const engineLvl = lvl(levels, 'engine');
  const accelLvl = lvl(levels, 'acceleration');
  const topSpeedLvl = lvl(levels, 'topSpeed');
  const nitroLvl = lvl(levels, 'nitro');
  const handlingLvl = lvl(levels, 'handling');
  const brakingLvl = lvl(levels, 'braking');

  const bodyColor = safeHex(color, '#ff3b5c');
  const bodyHex = parseInt(bodyColor.slice(1), 16);
  const bodyLum = (0.2126 * ((bodyHex >> 16) & 255) + 0.7152 * ((bodyHex >> 8) & 255) + 0.0722 * (bodyHex & 255)) / 255;
  const stripeColor = bodyLum > 0.62 ? '#0c1422' : '#f2fbff';

  const group = new THREE.Group();
  group.name = 'car';
  group.userData.name = name;
  group.userData.vehicleId = veh.id;
  group.userData.finish = finish;
  group.userData.stripeStyle = stripeStyle;
  group.userData.underglowColor = underglowColor;
  group.userData.windowTint = tintKey;
  group.userData.decal = decal;
  group.userData.category = category;
  group.userData.upgradeLevels = { ...levels };

  const carbonTex = getCarbonWeaveTexture();
  const tireBump = getTireBumpTexture();
  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: bodyColor,
    roughness: finishSpec.roughness,
    metalness: finishSpec.metalness,
    clearcoat: finishSpec.clearcoat,
    clearcoatRoughness: finishSpec.clearcoatRoughness,
    reflectivity: 0.95,
    envMapIntensity: finishSpec.envMapIntensity,
    emissive: new THREE.Color(bodyColor).multiplyScalar(finishSpec.emissive),
  });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x0b1019, roughness: 0.55, metalness: 0.5 });
  const carbonMat = new THREE.MeshPhysicalMaterial({
    color: 0x1a2232,
    map: carbonTex || null,
    bumpMap: carbonTex || null,
    bumpScale: 0.025,
    roughness: 0.32,
    metalness: 0.65,
    clearcoat: 0.8,
    clearcoatRoughness: 0.18,
    envMapIntensity: 1.3,
  });
  const stripeMat = new THREE.MeshPhysicalMaterial({ color: stripeColor, roughness: 0.24, metalness: 0.5, clearcoat: 0.85, clearcoatRoughness: 0.1 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: tintSpec.color, emissive: tintSpec.emissive, emissiveIntensity: tintSpec.emissiveIntensity,
    roughness: 0.05, metalness: 0.35, clearcoat: 1.0, clearcoatRoughness: 0.03,
    ior: 1.52, reflectivity: 1.0, envMapIntensity: 1.65,
    transparent: tintSpec.opacity < 1, opacity: tintSpec.opacity,
  });
  const headMat = new THREE.MeshStandardMaterial({ color: headlightColor, emissive: headlightColor, emissiveIntensity: 2.1 });
  const tailMat = new THREE.MeshStandardMaterial({ color: taillightColor, emissive: taillightColor, emissiveIntensity: 1.75 });
  const neonMat = new THREE.MeshBasicMaterial({ color: underglowColor, transparent: true, opacity: 0.85 });
  const rimMat = new THREE.MeshPhysicalMaterial({ color: rimColor, roughness: 0.18, metalness: 0.94, clearcoat: 0.6, clearcoatRoughness: 0.1, envMapIntensity: 1.55 });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x0e1016,
    bumpMap: tireBump || null,
    bumpScale: 0.04,
    roughness: 0.92,
    metalness: 0.06,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0xff5b3b, emissive: 0x8a1c08,
    emissiveIntensity: 0.4 + brakingLvl * 0.22 + (options.braking ? 1.1 : 0),
    metalness: 0.72, roughness: 0.26,
  });
  const engineGlowMat = new THREE.MeshStandardMaterial({
    color: 0x2a8cff, emissive: 0x2f9bff, emissiveIntensity: 0.35 + engineLvl * 0.32,
    roughness: 0.3, metalness: 0.6,
  });
  const tankMat = new THREE.MeshStandardMaterial({
    color: 0x1c7fa8, emissive: 0x00a8e8, emissiveIntensity: 0.25 + nitroLvl * 0.2,
    roughness: 0.25, metalness: 0.8,
  });
  group.userData.materials = { bodyMat, glassMat, headMat, tailMat, neonMat, rimMat, brakeMat };

  // --- Lower wedge chassis (handling upgrades sit slightly lower) ---
  const rideOffset = handlingLvl * 0.012;
  const lower = new THREE.Mesh(new THREE.BoxGeometry(width, ride * 0.85, length), bodyMat);
  lower.position.set(0, ride - rideOffset, 0);
  lower.castShadow = true;
  lower.receiveShadow = true;
  group.add(lower);

  // Sloped nose/hood
  const hood = new THREE.Mesh(new THREE.BoxGeometry(width * 0.94, 0.26, length * 0.36), bodyMat);
  hood.position.set(0, ride + 0.14 - rideOffset, length * 0.3);
  hood.rotation.x = -nose * 0.22;
  hood.castShadow = true;
  group.add(hood);

  // Front splitter + rear diffuser
  const splitter = new THREE.Mesh(new THREE.BoxGeometry(width + 0.14, 0.12, 0.6), carbonMat);
  splitter.position.set(0, 0.28, length / 2 + 0.06);
  group.add(splitter);
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(width + 0.06, 0.24, 0.5), carbonMat);
  diffuser.position.set(0, 0.3, -length / 2 - 0.02);
  group.add(diffuser);

  // Top-speed aero canards (visible aero stage)
  if (topSpeedLvl > 0) {
    const finGeo = new THREE.BoxGeometry(0.08, 0.05, 0.4 + topSpeedLvl * 0.06);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const fin = new THREE.Mesh(finGeo, carbonMat);
        fin.position.set(s * (width * 0.47), 0.31 + k * 0.03, length / 2 - 0.12 - k * 0.5);
        fin.rotation.y = s * 0.22;
        group.add(fin);
      }
    }
  }

  // --- Cabin canopy (sculpted trapezoid) ---
  const cabinGeo = new THREE.CylinderGeometry(width * 0.36, width * 0.46, cabinH + 0.28, 4, 1);
  const cabin = new THREE.Mesh(cabinGeo, bodyMat);
  cabin.rotation.y = Math.PI / 4;
  cabin.scale.set(1.05, 1, (length * 0.42) / (width * 0.82));
  cabin.position.set(0, ride + 0.5 + cabinH * 0.2, -0.22);
  cabin.castShadow = true;
  group.add(cabin);

  // Windshield + rear glass
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(width * 0.74, cabinH * 0.72, 0.12), glassMat);
  windshield.position.set(0, ride + 0.45 + cabinH * 0.35, length * 0.08);
  windshield.rotation.x = -0.55;
  group.add(windshield);
  const rearGlass = new THREE.Mesh(new THREE.BoxGeometry(width * 0.7, cabinH * 0.68, 0.12), glassMat);
  rearGlass.position.set(0, ride + 0.45 + cabinH * 0.32, -length * 0.22);
  rearGlass.rotation.x = 0.62;
  group.add(rearGlass);
  // Side windows + neon sill accent
  for (const s of [-1, 1]) {
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.08, cabinH * 0.55, length * 0.26), glassMat);
    sideGlass.position.set(s * width * 0.42, ride + 0.55 + cabinH * 0.3, -0.24);
    group.add(sideGlass);
    const sill = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, length * 0.72), neonMat);
    sill.position.set(s * (width / 2 + 0.02), 0.42, 0);
    group.add(sill);
  }
  // Roof spine
  const roofY = ride + 0.55 + cabinH * 0.78;
  const roof = new THREE.Mesh(new THREE.BoxGeometry(width * 0.62, 0.07, length * 0.28), carbonMat);
  roof.position.set(0, roofY, -0.26);
  group.add(roof);

  // --- Paint stripes ---
  if (stripeStyle === 'dual' || stripeStyle === 'center') {
    const stripeWidth = stripeStyle === 'center' ? width * 0.2 : width * 0.085;
    const xs = stripeStyle === 'center' ? [0] : [-width * 0.14, width * 0.14];
    for (const sx of xs) {
      // Hood stripe
      const hoodStripe = new THREE.Mesh(new THREE.BoxGeometry(stripeWidth, 0.022, length * 0.36), stripeMat);
      hoodStripe.position.set(sx, ride + 0.281 - rideOffset + Math.abs(sx) * 0.02, length * 0.3);
      hoodStripe.rotation.x = -nose * 0.22;
      group.add(hoodStripe);
      // Roof stripe
      const roofStripe = new THREE.Mesh(new THREE.BoxGeometry(stripeWidth, 0.024, length * 0.26), stripeMat);
      roofStripe.position.set(sx * 0.86, roofY + 0.048, -0.26);
      group.add(roofStripe);
      // Rear deck stripe
      const rearStripe = new THREE.Mesh(new THREE.BoxGeometry(stripeWidth, 0.022, length * 0.24), stripeMat);
      rearStripe.position.set(sx, ride + ride * 0.425 + 0.012 - rideOffset, -length * 0.3);
      group.add(rearStripe);
    }
  } else if (stripeStyle === 'side') {
    for (const s of [-1, 1]) {
      const sideStripe = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.13, length * 0.74), stripeMat);
      sideStripe.position.set(s * (width / 2 + 0.018), ride + 0.045 - rideOffset, 0);
      group.add(sideStripe);
    }
  }

  // --- Category silhouette details (distinct vehicle classes) ---
  if (category === 'Muscle') {
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(width * 0.38, 0.14, length * 0.2), carbonMat);
    scoop.position.set(0, ride + 0.32 - rideOffset, length * 0.24);
    group.add(scoop);
  } else if (category === 'Drift') {
    for (const s of [-1, 1]) {
      const flare = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.16, length * 0.62), carbonMat);
      flare.position.set(s * (width / 2 + 0.07), ride - 0.02, 0);
      group.add(flare);
    }
  } else if (category === 'Hypercar' || category === 'Racing') {
    for (const s of [-1, 1]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.22, length * 0.34), carbonMat);
      blade.position.set(s * (width / 2 + 0.03), 0.48, -length * 0.12);
      blade.rotation.z = s * 0.16;
      group.add(blade);
    }
  }

  // --- Racing decals ---
  if (decal === 'number') {
    const plateGeo = new THREE.PlaneGeometry(0.52, 0.42);
    for (const s of [-1, 1]) {
      const plate = new THREE.Mesh(plateGeo, stripeMat);
      plate.position.set(s * (width / 2 + 0.032), ride + 0.16, -0.1);
      plate.rotation.y = s * Math.PI / 2;
      group.add(plate);
    }
    const hoodPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.62), stripeMat);
    hoodPlate.rotation.x = -Math.PI / 2 - nose * 0.22;
    hoodPlate.position.set(0, ride + 0.29 - rideOffset, length * 0.3);
    group.add(hoodPlate);
  } else if (decal === 'chevron') {
    for (const s of [-1, 1]) {
      const c = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.09, 0.62), neonMat);
      c.position.set(s * 0.34, ride + 0.29 - rideOffset, length * 0.3);
      c.rotation.y = s * 0.45;
      group.add(c);
    }
  } else if (decal === 'flame') {
    for (const s of [-1, 1]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.14, length * 0.52), neonMat);
      f.position.set(s * (width / 2 + 0.03), ride + 0.06, -length * 0.06);
      group.add(f);
    }
  }

  // --- Lights ---
  const hlGeo = new THREE.BoxGeometry(width * 0.26, 0.12, 0.1);
  for (const s of [-1, 1]) {
    const hl = new THREE.Mesh(hlGeo, headMat);
    hl.position.set(s * width * 0.31, ride + 0.12, length / 2 + 0.02);
    group.add(hl);
  }
  const tailBar = new THREE.Mesh(new THREE.BoxGeometry(width * 0.82, 0.13, 0.09), tailMat);
  tailBar.position.set(0, ride + 0.16, -length / 2 - 0.03);
  group.add(tailBar);

  // Engine upgrade glow strip under the hood lip
  if (engineLvl > 0) {
    const vent = new THREE.Mesh(new THREE.BoxGeometry(width * 0.5, 0.028, 0.07), engineGlowMat);
    vent.position.set(0, ride + 0.265 - rideOffset, length * 0.47);
    group.add(vent);
    const vent2 = new THREE.Mesh(new THREE.BoxGeometry(width * 0.34, 0.03, 0.07), engineGlowMat);
    vent2.position.set(0, roofY + 0.042, length * 0.14);
    group.add(vent2);
  }

  // Twin exhausts (engine upgrades enlarge the tips)
  const exhaustGeo = new THREE.CylinderGeometry(0.11 + engineLvl * 0.009, 0.11 + engineLvl * 0.009, 0.25 + engineLvl * 0.02, 10);
  for (const s of [-1, 1]) {
    const ex = new THREE.Mesh(exhaustGeo, engineLvl >= 3 ? engineGlowMat : rimMat);
    ex.rotation.x = Math.PI / 2;
    ex.position.set(s * 0.48, 0.38, -length / 2 - 0.15);
    group.add(ex);
  }

  // Nitro canisters (nitro capacity upgrades show visible tanks)
  if (nitroLvl > 0) {
    const tankGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.62, 12);
    for (const s of [-1, 1]) {
      const tank = new THREE.Mesh(tankGeo, tankMat);
      tank.rotation.x = Math.PI / 2;
      tank.position.set(s * 0.24, roofY - 0.06, -length * 0.33);
      group.add(tank);
    }
  }

  // --- Spoiler customization ---
  if (spoilerStyle !== 'none') {
    if (spoilerStyle === 'lip') {
      const lip = new THREE.Mesh(new THREE.BoxGeometry(width * 0.9, 0.1, 0.32), carbonMat);
      lip.position.set(0, ride + 0.24, -length / 2 + 0.08);
      group.add(lip);
    } else {
      const legGeo = new THREE.BoxGeometry(0.1, 0.46, 0.12);
      for (const s of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, carbonMat);
        leg.position.set(s * width * 0.34, ride + 0.42, -length / 2 + 0.2);
        group.add(leg);
      }
      const wing = new THREE.Mesh(new THREE.BoxGeometry(width * (1.02 + topSpeedLvl * 0.025), 0.08, 0.58), carbonMat);
      wing.position.set(0, ride + 0.68, -length / 2 + 0.18);
      wing.rotation.x = 0.08;
      group.add(wing);
      for (const s of [-1, 1]) {
        const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.28, 0.62), bodyMat);
        endplate.position.set(s * width * (0.51 + topSpeedLvl * 0.0125), ride + 0.68, -length / 2 + 0.18);
        group.add(endplate);
      }
    }
  }

  // --- Wheels ---
  const wheelRadius = 0.42;
  const wheelWidth = 0.34 + handlingLvl * 0.012;
  const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
  const rimGeo = wheelStyle === 'disc'
    ? new THREE.CylinderGeometry(0.27, 0.27, wheelWidth + 0.03, 16)
    : new THREE.CylinderGeometry(0.26, 0.26, wheelWidth + 0.03, wheelStyle === 'turbine' ? 12 : 8);
  const brakeGeo = new THREE.CylinderGeometry(0.2 + brakingLvl * 0.014, 0.2 + brakingLvl * 0.014, 0.1, 12);
  const spokeGeo = new THREE.BoxGeometry(0.05, 0.36, 0.06);

  const wheelPositions = [
    [-width / 2 + 0.05, wheelRadius,  length * 0.31],
    [ width / 2 - 0.05, wheelRadius,  length * 0.31],
    [-width / 2 + 0.05, wheelRadius, -length * 0.31],
    [ width / 2 - 0.05, wheelRadius, -length * 0.31],
  ];
  const wheels = [];
  wheelPositions.forEach(([wx, wy, wz], idx) => {
    const w = new THREE.Group();
    const spin = new THREE.Group();
    const tire = new THREE.Mesh(wheelGeo, tireMat);
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;
    spin.add(tire);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.z = Math.PI / 2;
    if (wheelStyle === 'spoke') {
      for (let k = 0; k < 5; k++) {
        const spoke = new THREE.Mesh(spokeGeo, neonMat);
        spoke.rotation.x = (k / 5) * Math.PI * 2;
        spoke.position.set(idx % 2 === 0 ? -0.19 : 0.19, 0, 0);
        spin.add(spoke);
      }
    } else if (wheelStyle === 'turbine' && accelLvl >= 2) {
      // Turbine blades get a subtle glow at higher acceleration tunes.
      for (let k = 0; k < 3; k++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.2, 0.1), engineGlowMat);
        blade.rotation.x = (k / 3) * Math.PI * 2;
        blade.position.set(idx % 2 === 0 ? -0.19 : 0.19, 0, 0);
        spin.add(blade);
      }
    }
    spin.add(rim);
    const brake = new THREE.Mesh(brakeGeo, brakeMat);
    brake.rotation.z = Math.PI / 2;
    brake.position.x = idx % 2 === 0 ? -0.1 : 0.1;
    spin.add(brake);
    w.add(spin);
    w.userData.spin = spin;
    w.position.set(wx, wy, wz);
    group.add(w);
    wheels.push(w);
  });
  group.userData.wheels = wheels;
  group.userData.frontWheels = wheels.slice(0, 2);

  // --- Grounded contact-shadow AO decal (always visible even on low quality) ---
  const contactTex = getContactShadowTexture();
  const shadowDecal = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 1.38, length * 1.18),
    new THREE.MeshBasicMaterial({
      color: 0x000000,
      map: contactTex || null,
      transparent: true,
      opacity: contactTex ? 0.85 : 0.45,
      depthWrite: false,
    })
  );
  shadowDecal.rotation.x = -Math.PI / 2;
  shadowDecal.position.y = 0.032;
  group.add(shadowDecal);

  // --- Underglow plane (nitro tuning brightens it) ---
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 1.05, length * 0.95),
    new THREE.MeshBasicMaterial({
      color: underglowColor, transparent: true,
      opacity: Math.min(0.34, 0.15 + nitroLvl * 0.03),
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.05;
  group.add(glow);
  group.userData.underglow = glow;

  return group;
}

export function updateCarWheels(carMesh, speed, steerAngle, dt) {
  if (!carMesh || !carMesh.userData.wheels) return;
  const spin = speed * dt * 0.8;
  for (const w of carMesh.userData.wheels) {
    if (w.userData && w.userData.spin) w.userData.spin.rotation.x -= spin;
    else {
      for (const child of w.children) {
        if (child.rotation && child.geometry && child.geometry.type === 'CylinderGeometry') child.rotation.x -= spin;
      }
    }
  }
  for (const w of carMesh.userData.frontWheels) {
    w.rotation.y = steerAngle * 0.8;
  }
}

/** Update brake-light glow dynamically (e.g. while braking / drifting). */
export function setCarBrakeLights(carMesh, active) {
  const mat = carMesh && carMesh.userData && carMesh.userData.materials && carMesh.userData.materials.brakeMat;
  if (!mat) return;
  const levels = carMesh.userData.upgradeLevels || {};
  const lvlBrake = Math.max(0, Math.min(5, Math.floor(Number(levels.braking) || 0)));
  mat.emissiveIntensity = 0.4 + lvlBrake * 0.22 + (active ? 1.1 : 0);
}

export function disposeCarMesh(carMesh) {
  if (!carMesh) return;
  const disposed = new Set();
  carMesh.traverse((obj) => {
    if (obj.geometry && !disposed.has(obj.geometry)) { obj.geometry.dispose(); disposed.add(obj.geometry); }
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const m of mats) {
      if (m && !disposed.has(m)) { m.dispose(); disposed.add(m); }
    }
  });
  if (carMesh.parent) carMesh.parent.remove(carMesh);
}
