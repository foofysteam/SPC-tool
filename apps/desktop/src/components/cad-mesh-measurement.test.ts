import { BoxGeometry, Mesh, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { cadPreviewDistanceMm, snapCadMeshPoint } from './cad-mesh-measurement';

it('snaps to triangles on translated and rotated meshes, and reports world distance in mm', () => {
  const first = new Mesh(new BoxGeometry(0.2, 0.1, 0.1));
  first.position.set(1, 0, 0);
  first.updateMatrixWorld();
  const second = new Mesh(new BoxGeometry(0.1, 0.1, 0.2));
  second.rotation.y = Math.PI / 2;
  second.position.set(1.5, 0, 0);
  second.updateMatrixWorld();

  const start = snapCadMeshPoint(first, new Vector3(1.2, 0, 0));
  const end = snapCadMeshPoint(second, new Vector3(1.25, 0, 0));
  expect(start?.x).toBeCloseTo(1.1);
  expect(end?.x).toBeCloseTo(1.4);
  expect(cadPreviewDistanceMm(start!, end!)).toBeCloseTo(300);
  expect(snapCadMeshPoint(first, new Vector3(1.3, 0, 0))?.x).toBeCloseTo(1.1);
});
