import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { designSchema, sample } from '../studio/model';
import { lightbox, dispose } from '../studio/mesh';
import { load, save, ownerKey, scopeFor } from '../server/store';
import { GET, PUT } from '../app/api/design/route';

test('geometry drives assembled mesh extents in metres, never stock or screw quantities', () => {
  for (const size of [
    sample,
    { ...sample, width: 421, height: 722, depth: 53, faceDepth: 8, inset: 19 },
  ]) {
    const model = lightbox(size);
    const bounds = new Box3().setFromObject(model).getSize(new Vector3());
    assert.deepEqual(
      bounds.toArray().map((n) => Math.round(n * 1000)),
      [size.width, size.height, size.depth],
    );
    assert.equal(model.children.length, 2);
    const face = new Box3().setFromObject(model.children[1]);
    assert.deepEqual(
      face
        .getSize(new Vector3())
        .toArray()
        .map((n) => Math.round(n * 1000)),
      [size.width - 2 * size.inset, size.height - 2 * size.inset, size.faceDepth],
    );
    assert.equal(Math.round(face.max.z * 2000), size.depth);
    dispose(model);
  }
});

test('invalid geometry, incomplete hardware and unknown fields cannot be saved', () => {
  assert.ok(designSchema.safeParse(sample).success);
  for (const patch of [
    { inset: 150 },
    { depth: 10, faceDepth: 12 },
    { width: 0 },
    { owner: 'wrong' },
  ]) {
    assert.equal(designSchema.safeParse({ ...sample, ...patch }).success, false);
  }
  const bad = structuredClone(sample);
  bad.parts[0].spec.screws = { mode: 'specified', count: 1.2, lengthMm: 5, size: 'M4' };
  assert.equal(designSchema.safeParse(bad).success, false);
});

test('each person, team and stage has one independent save, protected against a stale tab', async () => {
  assert.ok(!process.env.DATABASE_URL, 'Use an isolated test database');
  const viewer = { stage: 'production', teamId: 1, sub: 'test-a' };
  const a = ownerKey(viewer),
    b = ownerKey({ ...viewer, sub: 'test-b' });
  const design = { ...sample, width: 717 };
  assert.equal((await load(a)).revision, 0);
  assert.equal((await save(a, 0, design))?.revision, 1);
  assert.equal(await save(a, 0, sample), null);
  for (const other of [
    b,
    ownerKey({ ...viewer, teamId: 9 }),
    ownerKey({ ...viewer, stage: 'preview' }),
  ]) {
    assert.notEqual(scopeFor(other), scopeFor(a));
    assert.deepEqual((await load(other)).design, sample);
    assert.equal(await save(other, 1, sample), null);
  }
  assert.equal((await save(b, 0, { ...sample, height: 414 }))?.design.height, 414);
  assert.deepEqual((await load(a)).design, design);
  assert.equal((await save(a, 1, sample))?.revision, 2);
  assert.equal(await save(a, 1, design), null);
  assert.equal((await load(b)).design.height, 414);
});

test('local simulated viewer can access only its own record and only same-origin writes', async () => {
  assert.ok(!process.env.DATABASE_URL);
  const url = 'http://localhost/api/design';
  const response = await GET(new Request(url));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control')!, /private, no-store/);
  const { snapshot } = await response.json();
  const write = (body: unknown, site = 'same-origin') =>
    PUT(
      new Request(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'sec-fetch-site': site },
        body: JSON.stringify(body),
      }),
    );
  assert.equal((await write(snapshot, 'cross-site')).status, 403);
  assert.equal((await write({ ...snapshot, scope: scopeFor('not this viewer') })).status, 409);
  assert.equal((await write({ ...snapshot, owner: 'test-a' })).status, 400);
  assert.equal((await write(snapshot)).status, 200);
  assert.equal((await write(snapshot)).status, 409);
});
