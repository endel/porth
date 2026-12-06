// what a physics engine written in JavaScript does every step, in the shapes of crashcat's hot loops (examples/crashcat
// is the whole engine): vectors as arrays of numbers, a gl-matrix style library's functions over them (mathcat's), and
// a contact solver's rows read from objects, kept in locals and written back
import { mat4, quat, vec3 } from 'mathcat';
import { bench, report } from './harness.js';

const N = 1024;
// a fixed sequence, so every run does the same work
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const signed = () => random() * 2 - 1;

const vectors = [], others = [], quats = [], matrices = [];
for (let i = 0; i < N; i++) {
  vectors.push(vec3.fromValues(signed(), signed(), signed()));
  others.push(vec3.fromValues(signed(), signed(), signed()));
  quats.push(quat.normalize(quat.create(), quat.fromValues(signed(), signed(), signed(), signed())));
  matrices.push(mat4.fromRotationTranslation(mat4.create(), quats[i], vectors[i]));
}
const out = vec3.create(), outQuat = quat.create(), outMatrix = mat4.create();

bench('array vec3: dot of two, read in place', n => {
  let s = 0;
  for (let i = 0; i < n; i++) { const a = vectors[i & 1023], b = others[i & 1023]; s += a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  return s;
});
bench('array vec3: scale and add, written in place', n => {
  for (let i = 0; i < n; i++) { const a = vectors[i & 1023]; out[0] += a[0] * 0.001; out[1] += a[1] * 0.001; out[2] += a[2] * 0.001; }
  return out[0] + out[1] + out[2];
});
bench('mathcat vec3.add', n => { let s = 0; for (let i = 0; i < n; i++) { vec3.add(out, vectors[i & 1023], others[i & 1023]); s += out[1]; } return s; });
bench('mathcat vec3.cross', n => { let s = 0; for (let i = 0; i < n; i++) { vec3.cross(out, vectors[i & 1023], others[i & 1023]); s += out[2]; } return s; });
bench('mathcat vec3.dot', n => { let s = 0; for (let i = 0; i < n; i++) s += vec3.dot(vectors[i & 1023], others[i & 1023]); return s; });
bench('mathcat vec3.length', n => { let s = 0; for (let i = 0; i < n; i++) s += vec3.length(vectors[i & 1023]); return s; });
bench('mathcat vec3.normalize', n => { let s = 0; for (let i = 0; i < n; i++) { vec3.normalize(out, vectors[i & 1023]); s += out[0]; } return s; });
bench('mathcat vec3.transformQuat', n => { let s = 0; for (let i = 0; i < n; i++) { vec3.transformQuat(out, vectors[i & 1023], quats[i & 1023]); s += out[0]; } return s; });
bench('mathcat quat.multiply', n => { let s = 0; for (let i = 0; i < n; i++) { quat.multiply(outQuat, quats[i & 1023], quats[(i + 1) & 1023]); s += outQuat[3]; } return s; });
bench('mathcat mat4.multiply', n => { let s = 0; for (let i = 0; i < n; i++) { mat4.multiply(outMatrix, matrices[i & 1023], matrices[(i + 1) & 1023]); s += outMatrix[12]; } return s; });
bench('mathcat vec3.create and copy', n => { let s = 0; for (let i = 0; i < n; i++) { const v = vec3.copy(vec3.create(), vectors[i & 1023]); s += v[2]; } return s; });

// the same vectors as Float64Arrays, which mathcat's functions take as well: what an engine pays where every element is
// known to be a number
const typed = vectors.map(v => Float64Array.from(v)), typedOthers = others.map(v => Float64Array.from(v)), typedOut = new Float64Array(3);
bench('Float64Array vec3: dot of two, read in place', n => {
  let s = 0;
  for (let i = 0; i < n; i++) { const a = typed[i & 1023], b = typedOthers[i & 1023]; s += a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  return s;
});
bench('Float64Array vec3: mathcat vec3.cross', n => { let s = 0; for (let i = 0; i < n; i++) { vec3.cross(typedOut, typed[i & 1023], typedOthers[i & 1023]); s += typedOut[2]; } return s; });

// the same in the shape crashcat's bundle has: the library's functions in the module itself, called by name (not
// through a namespace object), and scratch vectors made once by create() at the module's top
function create() { return [ 0, 0, 0 ]; }
function subtract(out, a, b) { out[0] = a[0] - b[0]; out[1] = a[1] - b[1]; out[2] = a[2] - b[2]; return out; }
function cross(out, a, b) {
  const ax = a[0], ay = a[1], az = a[2], bx = b[0], by = b[1], bz = b[2];
  out[0] = ay * bz - az * by; out[1] = az * bx - ax * bz; out[2] = ax * by - ay * bx;
  return out;
}
const _p = create(), _q = create(), _w = create(), _n = create();
bench('scratch vec3: copy two in, subtract, cross, dot', n => {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = vectors[i & 1023], b = others[i & 1023];
    _p[0] = a[0]; _p[1] = a[1]; _p[2] = a[2];
    _q[0] = b[0]; _q[1] = b[1]; _q[2] = b[2];
    subtract(_w, _p, _q);
    cross(_n, _w, _q);
    s += _n[0] * _p[0] + _n[1] * _p[1] + _n[2] * _p[2];
  }
  return s;
});

// a contact solver's friction and normal rows, as crashcat's solveVelocityConstraintsForIsland does them: the two
// bodies' velocities read into locals, each row's impulse found from them and applied to them, then written back
const bodies = { pool: [] }, constraints = { pool: [] }, order = [];
for (let i = 0; i < 256; i++) {
  bodies.pool.push({
    id: i, motionType: i % 16 === 0 ? 0 : 2,
    motionProperties: { linearVelocity: vec3.fromValues(signed(), signed(), signed()), angularVelocity: vec3.fromValues(signed(), signed(), signed()), invMass: 1 },
  });
}
// a row's arms about each body, what an impulse along it does to each body's spin (an inverse inertia of 0.5), and the
// mass the row sees: with it, solving a row brings its relative velocity to zero and the passes settle
const part = () => {
  const r1 = vec3.fromValues(signed(), signed(), signed()), r2 = vec3.fromValues(signed(), signed(), signed());
  return {
    r1PlusUxAxis: r1, r2xAxis: r2, invI1_R1PlusUxAxis: vec3.scale(vec3.create(), r1, 0.5), invI2_R2xAxis: vec3.scale(vec3.create(), r2, 0.5),
    effectiveMass: 1 / (2 + 0.5 * vec3.dot(r1, r1) + 0.5 * vec3.dot(r2, r2)), totalLambda: 0,
  };
};
for (let i = 0; i < N; i++) {
  const normal = vec3.normalize(vec3.create(), vec3.fromValues(signed(), signed(), signed()));
  constraints.pool.push({
    bodyIndexA: i & 255, bodyIndexB: (i * 7 + 3) & 255, normal, tangent1: vec3.fromValues(normal[1], -normal[0], 0), friction: 0.5, invMassA: 1, invMassB: 1,
    frictionConstraint1: part(), numContactPoints: 2,
    contactPoints: [ { normalConstraint: part(), distanceToFrictionCenter: random() }, { normalConstraint: part(), distanceToFrictionCenter: random() } ],
  });
  order.push((i * 37) & 1023);
}
const solve = (contactConstraints, bodies, constraintIndices) => {
  let applied = 0;
  let lvA0 = 0, lvA1 = 0, lvA2 = 0, avA0 = 0, avA1 = 0, avA2 = 0;
  let lvB0 = 0, lvB1 = 0, lvB2 = 0, avB0 = 0, avB1 = 0, avB2 = 0;
  for (const constraintIndex of constraintIndices) {
    const constraint = contactConstraints.pool[constraintIndex];
    const bodyA = bodies.pool[constraint.bodyIndexA], bodyB = bodies.pool[constraint.bodyIndexB];
    const movingA = bodyA.motionType !== 0, movingB = bodyB.motionType !== 0;
    if (!movingA && !movingB) continue;
    const { normal, tangent1, friction } = constraint;
    if (movingA) {
      const mp = bodyA.motionProperties;
      lvA0 = mp.linearVelocity[0]; lvA1 = mp.linearVelocity[1]; lvA2 = mp.linearVelocity[2];
      avA0 = mp.angularVelocity[0]; avA1 = mp.angularVelocity[1]; avA2 = mp.angularVelocity[2];
    } else { lvA0 = 0; lvA1 = 0; lvA2 = 0; avA0 = 0; avA1 = 0; avA2 = 0; }
    if (movingB) {
      const mp = bodyB.motionProperties;
      lvB0 = mp.linearVelocity[0]; lvB1 = mp.linearVelocity[1]; lvB2 = mp.linearVelocity[2];
      avB0 = mp.angularVelocity[0]; avB1 = mp.angularVelocity[1]; avB2 = mp.angularVelocity[2];
    } else { lvB0 = 0; lvB1 = 0; lvB2 = 0; avB0 = 0; avB1 = 0; avB2 = 0; }

    let sumNormalLambda = 0;
    for (let i = 0; i < constraint.numContactPoints; i++) sumNormalLambda += constraint.contactPoints[i].normalConstraint.totalLambda;

    // the friction row, held to the cone the normal rows give
    const fr = constraint.frictionConstraint1;
    let jv = tangent1[0] * (lvA0 - lvB0) + tangent1[1] * (lvA1 - lvB1) + tangent1[2] * (lvA2 - lvB2);
    jv += fr.r1PlusUxAxis[0] * avA0 + fr.r1PlusUxAxis[1] * avA1 + fr.r1PlusUxAxis[2] * avA2;
    jv -= fr.r2xAxis[0] * avB0 + fr.r2xAxis[1] * avB1 + fr.r2xAxis[2] * avB2;
    let lambda = fr.totalLambda + fr.effectiveMass * jv;
    const maxFriction = friction * sumNormalLambda;
    if (lambda > maxFriction) lambda = maxFriction; else if (lambda < -maxFriction) lambda = -maxFriction;
    let delta = lambda - fr.totalLambda;
    fr.totalLambda = lambda;
    if (delta !== 0) {
      applied++;
      if (movingA) {
        const scale = delta * constraint.invMassA;
        lvA0 -= tangent1[0] * scale; lvA1 -= tangent1[1] * scale; lvA2 -= tangent1[2] * scale;
        avA0 -= fr.invI1_R1PlusUxAxis[0] * delta; avA1 -= fr.invI1_R1PlusUxAxis[1] * delta; avA2 -= fr.invI1_R1PlusUxAxis[2] * delta;
      }
      if (movingB) {
        const scale = delta * constraint.invMassB;
        lvB0 += tangent1[0] * scale; lvB1 += tangent1[1] * scale; lvB2 += tangent1[2] * scale;
        avB0 += fr.invI2_R2xAxis[0] * delta; avB1 += fr.invI2_R2xAxis[1] * delta; avB2 += fr.invI2_R2xAxis[2] * delta;
      }
    }

    // the normal rows: they only push
    for (let i = 0; i < constraint.numContactPoints; i++) {
      const row = constraint.contactPoints[i].normalConstraint;
      let jn = normal[0] * (lvA0 - lvB0) + normal[1] * (lvA1 - lvB1) + normal[2] * (lvA2 - lvB2);
      jn += row.r1PlusUxAxis[0] * avA0 + row.r1PlusUxAxis[1] * avA1 + row.r1PlusUxAxis[2] * avA2;
      jn -= row.r2xAxis[0] * avB0 + row.r2xAxis[1] * avB1 + row.r2xAxis[2] * avB2;
      const total = Math.max(0, row.totalLambda + row.effectiveMass * (jn + 0.01));
      delta = total - row.totalLambda;
      row.totalLambda = total;
      if (delta === 0) continue;
      applied++;
      if (movingA) {
        const scale = delta * constraint.invMassA;
        lvA0 -= normal[0] * scale; lvA1 -= normal[1] * scale; lvA2 -= normal[2] * scale;
        avA0 -= row.invI1_R1PlusUxAxis[0] * delta; avA1 -= row.invI1_R1PlusUxAxis[1] * delta; avA2 -= row.invI1_R1PlusUxAxis[2] * delta;
      }
      if (movingB) {
        const scale = delta * constraint.invMassB;
        lvB0 += normal[0] * scale; lvB1 += normal[1] * scale; lvB2 += normal[2] * scale;
        avB0 += row.invI2_R2xAxis[0] * delta; avB1 += row.invI2_R2xAxis[1] * delta; avB2 += row.invI2_R2xAxis[2] * delta;
      }
    }

    if (movingA) {
      const mp = bodyA.motionProperties;
      mp.linearVelocity[0] = lvA0; mp.linearVelocity[1] = lvA1; mp.linearVelocity[2] = lvA2;
      mp.angularVelocity[0] = avA0; mp.angularVelocity[1] = avA1; mp.angularVelocity[2] = avA2;
    }
    if (movingB) {
      const mp = bodyB.motionProperties;
      mp.linearVelocity[0] = lvB0; mp.linearVelocity[1] = lvB1; mp.linearVelocity[2] = lvB2;
      mp.angularVelocity[0] = avB0; mp.angularVelocity[1] = avB1; mp.angularVelocity[2] = avB2;
    }
  }
  return applied;
};
// one operation is one constraint solved: its friction row and two normal rows. The velocities are damped between
// passes, as a step's integration does, so the rows keep having work
bench('solver: a contact constraint, three rows over two bodies', n => {
  let s = 0;
  for (let done = 0; done < n; done += N) {
    s += solve(constraints, bodies, order);
    for (const body of bodies.pool) {
      const mp = body.motionProperties;
      mp.linearVelocity[1] -= 0.16;
      vec3.scale(mp.linearVelocity, mp.linearVelocity, 0.98);
      vec3.scale(mp.angularVelocity, mp.angularVelocity, 0.98);
    }
  }
  return s + bodies.pool[1].motionProperties.linearVelocity[1];
});

await report('physics');
