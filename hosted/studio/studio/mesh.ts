import { ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Shape } from 'three';
import { shapes, type Design } from './model';

export function lightbox(design: Design, exploded = false) {
  const group = new Group();
  group.name = 'Halo lightbox';
  for (const [i, part] of shapes(design).entries()) {
    const { width: w, height: h, radius: r, depth, z, color, name } = part;
    const path = new Shape();
    path.moveTo(r, 0);
    path.lineTo(w - r, 0);
    path.absarc(w - r, r, r, -Math.PI / 2, 0, false);
    path.lineTo(w, h - r);
    path.absarc(w - r, h - r, r, 0, Math.PI / 2, false);
    path.lineTo(r, h);
    path.absarc(r, h - r, r, Math.PI / 2, Math.PI, false);
    path.lineTo(0, r);
    path.absarc(r, r, r, Math.PI, 1.5 * Math.PI, false);
    const geo = new ExtrudeGeometry(path, { depth, bevelEnabled: false, curveSegments: 10 });
    // glTF uses metres. Keep visual separation out of the saved assembly and exports.
    const gap = exploded ? Math.max(design.width, design.height) * 0.085 : 0;
    geo.translate(-w / 2, -h / 2, z + (i ? gap : -gap)).scale(0.001, 0.001, 0.001);
    const mesh = new Mesh(
      geo,
      new MeshStandardMaterial({ color, roughness: 0.56, metalness: 0.12 }),
    );
    mesh.name = name;
    group.add(mesh);
  }
  return group;
}

export function dispose(group: Group) {
  for (const child of group.children)
    if (child instanceof Mesh) {
      child.geometry.dispose();
      child.material.dispose();
    }
}

export async function modelFile(design: Design) {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const group = lightbox(design);
  try {
    const binary = await new GLTFExporter().parseAsync(group, { binary: true });
    if (!(binary instanceof ArrayBuffer)) throw new Error('GLB unavailable');
    return new Blob([binary], { type: 'model/gltf-binary' });
  } finally {
    dispose(group);
  }
}
