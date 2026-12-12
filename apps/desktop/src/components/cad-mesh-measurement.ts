import { Vector3, type BufferGeometry, type Mesh } from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const fallbackTrees = new WeakMap<BufferGeometry, MeshBVH>();

/**
 * The worker's static CAD GLBs are authored in metres, with rigid node transforms.
 * Snap in the face mesh's local coordinates, then measure in world coordinates
 * so hits from different face meshes/parts share one coordinate system.
 */
export function snapCadMeshPoint(mesh: Mesh, point: { x: number; y: number; z: number }) {
  const { geometry } = mesh;
  if (!geometry.getAttribute('position')?.count) return null;
  // The CAD renderer stays on Three 0.180; the separate DXF renderer has its
  // own newer Three. Narrow the duplicate declaration at the shared BVH API.
  let tree = (geometry as BufferGeometry & { boundsTree?: MeshBVH }).boundsTree;
  tree ??= fallbackTrees.get(geometry);
  if (!tree) {
    const options = { indirect: true, setBoundingBox: true };
    tree = new MeshBVH(geometry as unknown as ConstructorParameters<typeof MeshBVH>[0], options);
    fallbackTrees.set(geometry, tree);
  }
  const local = mesh.worldToLocal(new Vector3(point.x, point.y, point.z));
  const closest = tree.closestPointToPoint(
    local as unknown as Parameters<MeshBVH['closestPointToPoint']>[0],
  );
  return closest ? mesh.localToWorld(new Vector3(...closest.point.toArray())) : null;
}

export function cadPreviewDistanceMm(first: Vector3, second: Vector3): number {
  return first.distanceTo(second) * 1000;
}
