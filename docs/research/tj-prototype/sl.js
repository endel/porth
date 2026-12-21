const vec3 = {
  fromValues: (x, y, z) => [ x, y, z ], create: () => [ 0, 0, 0 ],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  scale: (o, a, s) => { o[0] = a[0] * s; o[1] = a[1] * s; o[2] = a[2] * s; return o; },
  normalize: (o, a) => { const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) || 1; o[0] = a[0] / l; o[1] = a[1] / l; o[2] = a[2] / l; return o; },
};
const N = 1024;
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const signed = () => random() * 2 - 1;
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

const reps = Number(globalThis.process?.env?.REPS ?? 20000);
let s = 0;
const t0 = performance.now();
for (let r = 0; r < reps; r++) {
  s += solve(constraints, bodies, order);
  for (const body of bodies.pool) {
    const mp = body.motionProperties;
    mp.linearVelocity[1] -= 0.16;
    vec3.scale(mp.linearVelocity, mp.linearVelocity, 0.98);
    vec3.scale(mp.angularVelocity, mp.angularVelocity, 0.98);
  }
}
const t1 = performance.now();
console.log(s, bodies.pool[1].motionProperties.linearVelocity[1], ((t1 - t0) * 1e6 / (reps * N)).toFixed(1) + ' ns');
