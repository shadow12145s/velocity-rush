import * as THREE from '/vendor/three.module.js';
import { getVehicle } from './config.js';

/**
 * Procedural futuristic sports car mesh with configurable vehicle silhouette,
 * paint, wheels and spoiler. Keeps the v1 `createCarMesh(color, name)` API and
 * `userData.wheels` / `frontWheels` contract for wheel animation.
 */
export function createCarMesh(color = '#ff3b5c', name = '', options = {}) {
  const veh = getVehicle(options.vehicleId);
  const shape = veh.shape || {};
  const length = shape.length || 4.4;
  const width = shape.width || 2.1;
  const ride = shape.rideHeight || 0.55;
  const cabinH = shape.cabinHeight || 0.6;
  const nose = shape.nose || 0.35;
  const wheelStyle = options.wheelStyle || 'spoke';
  const spoilerStyle = options.spoilerStyle || 'wing';
  const accent = options.accentColor || '#00e5ff';

  const group = new THREE.Group();
  group.name = 'car';
  group.userData.name = name;
  group.userData.vehicleId = veh.id;

  const bodyMat = new THREE.MeshStandardMaterial({ color, roughness: 0.22, metalness: 0.72 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x0b1019, roughness: 0.55, metalness: 0.5 });
  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x141a26, roughness: 0.35, metalness: 0.75 });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x09243c, emissive: 0x0a4d7a, emissiveIntensity: 0.28,
    roughness: 0.08, metalness: 0.65, transparent: true, opacity: 0.88,
  });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xdafaff, emissive: 0x8beeff, emissiveIntensity: 1.8 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xff2a5c, emissive: 0xff1b52, emissiveIntensity: 1.5 });
  const neonMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc8d8e8, roughness: 0.22, metalness: 0.9 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x0d0f14, roughness: 0.92, metalness: 0.05 });
  const brakeMat = new THREE.MeshStandardMaterial({ color: 0xff5b3b, emissive: 0x8a1c08, emissiveIntensity: 0.4, metalness: 0.6, roughness: 0.3 });

  // --- Lower wedge chassis ---
  const lower = new THREE.Mesh(new THREE.BoxGeometry(width, ride * 0.85, length), bodyMat);
  lower.position.set(0, ride, 0);
  lower.castShadow = true;
  lower.receiveShadow = true;
  group.add(lower);

  // Sloped nose/hood
  const hood = new THREE.Mesh(new THREE.BoxGeometry(width * 0.94, 0.26, length * 0.36), bodyMat);
  hood.position.set(0, ride + 0.14, length * 0.3);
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
  // Side windows
  for (const s of [-1, 1]) {
    const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(0.08, cabinH * 0.55, length * 0.26), glassMat);
    sideGlass.position.set(s * width * 0.42, ride + 0.55 + cabinH * 0.3, -0.24);
    group.add(sideGlass);
    // Side neon sill accent
    const sill = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, length * 0.72), neonMat);
    sill.position.set(s * (width / 2 + 0.02), 0.42, 0);
    group.add(sill);
  }
  // Roof spine
  const roof = new THREE.Mesh(new THREE.BoxGeometry(width * 0.62, 0.07, length * 0.28), carbonMat);
  roof.position.set(0, ride + 0.55 + cabinH * 0.78, -0.26);
  group.add(roof);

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
  // Twin exhausts
  const exhaustGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.25, 10);
  for (const s of [-1, 1]) {
    const ex = new THREE.Mesh(exhaustGeo, rimMat);
    ex.rotation.x = Math.PI / 2;
    ex.position.set(s * 0.48, 0.38, -length / 2 - 0.15);
    group.add(ex);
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
      const wing = new THREE.Mesh(new THREE.BoxGeometry(width * 1.02, 0.08, 0.58), carbonMat);
      wing.position.set(0, ride + 0.68, -length / 2 + 0.18);
      wing.rotation.x = 0.08;
      group.add(wing);
      for (const s of [-1, 1]) {
        const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.28, 0.62), bodyMat);
        endplate.position.set(s * width * 0.5, ride + 0.68, -length / 2 + 0.18);
        group.add(endplate);
      }
    }
  }

  // --- Wheels ---
  const wheelRadius = 0.42;
  const wheelGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.34, 16);
  const rimGeo = wheelStyle === 'disc'
    ? new THREE.CylinderGeometry(0.27, 0.27, 0.37, 16)
    : new THREE.CylinderGeometry(0.26, 0.26, 0.37, wheelStyle === 'turbine' ? 12 : 8);
  const brakeGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.1, 12);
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

  // --- Underglow plane ---
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(width * 1.05, length * 0.95),
    new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.05;
  group.add(glow);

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
