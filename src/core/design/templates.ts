/**
 * Starting points for made parts. Each one is an ordinary part script: once a
 * design is created the script belongs to the project and can be edited freely.
 *
 * Shared frame rules, so parts line up without any fitting step:
 *   - millimetres; the part's origin is the joint it turns about
 *   - joints that swing turn about Y; the part grows along +Z
 *   - a motor's shaft runs along its depth, near one end of its length
 */

export interface PartTemplate {
  id: string;
  name: string;
  purpose: string;
  /** Shown when someone starts a loose part with no robot slot behind it. */
  standalone: boolean;
  script: string;
}

const MOTOR_PARAMS = `  motorW: { label: 'Motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  motorL: { label: 'Motor length', value: 45.2, min: 15, max: 100, step: 0.1, unit: 'mm' },
  motorD: { label: 'Motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  axis: { label: 'Shaft to motor end', value: 12.4, min: 4, max: 40, step: 0.1, unit: 'mm' },`;

const LINK = `// Arm link: a fork that hugs the motor before it, and a sleeve that holds the next one.
// The near joint turns about Y at z = 0. The far joint turns about Y at z = length.
var params = {
  length: { label: 'Joint to joint', value: 110, min: 60, max: 260, step: 1, unit: 'mm' },
${MOTOR_PARAMS}
  forkW: { label: 'Previous motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Previous motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  wall: { label: 'Wall', value: 2.8, min: 1.6, max: 6, step: 0.2, unit: 'mm' },
  cheek: { label: 'Fork thickness', value: 4, min: 2.4, max: 8, step: 0.2, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' },
  windows: { label: 'Weight-saving windows', value: 1, min: 0, max: 1, step: 1 }
};
var printTurn = [90, 0, 0]; // lies on one fork cheek

function build(p, cad) {
  var play = 0.3;
  var gap = p.forkD + 2;                         // fork opening, 1 mm free each side
  var outer = gap + 2 * p.cheek;
  var forkR = p.forkW / 2 + 1.5;
  var sleeveW = p.motorW + 2 * (p.wall + play);
  var webStart = Math.sqrt(Math.pow(p.forkW / 2 + p.wall + 1, 2) + Math.pow(p.axis + 1, 2)) + 2;
  var seat = p.length - (p.motorL - p.axis) - play; // where the next motor rests
  var floor = seat - p.wall;
  if (floor < webStart + 2) floor = webStart + 2;

  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }

  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(
      acrossY(forkR * 2, p.cheek),
      cad.move([0, 0, webStart + 1.5], cad.box([sleeveW * 0.82, p.cheek, 3], { center: true }))
    ));
  }

  var beam = cad.hull(
    cad.move([0, 0, webStart], cad.box([sleeveW * 0.82, outer, 1.5], { center: 'xy' })),
    cad.move([0, 0, floor], cad.box([sleeveW, Math.min(outer, p.motorD + 2 * p.wall), p.wall], { center: 'xy' }))
  );
  // The band around the lower motor body, kept clear of the next link's fork.
  var bandTop = Math.max(floor + p.wall + 4, p.length - p.motorW / 2 - 4);
  var sleeve = cad.union(
    cad.move([0, 0, floor], cad.box([sleeveW, p.motorD + 2 * p.wall, bandTop - floor], { center: 'xy', round: 2.5 })),
    cad.move([0, 0, floor], cad.box([sleeveW, p.motorD, p.length + p.axis * 0.2 - floor], { center: 'xy' }))
  );

  var body = cad.union(cheekAt(gap / 2 + p.cheek / 2), cheekAt(-gap / 2 - p.cheek / 2), beam, sleeve);

  var cuts = [
    // motor pocket, open at the top
    cad.move([0, 0, floor + p.wall], cad.box([p.motorW + 2 * play, p.motorD + 2 * play, p.length], { center: 'xy' })),
    // shaft and horn screws
    acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true }))),
    // screws that hold the motor
    cad.move([0, 0, floor + p.wall + 5], cad.turn([0, 90, 0],
      cad.at([[0, p.motorD * 0.3], [0, -p.motorD * 0.3]], cad.cylinder({ d: 2.4, h: sleeveW + 4, center: true }))))
  ];

  var room = floor - webStart;
  if (p.windows >= 1 && room > 12) {
    var hollow = Math.min(outer, p.motorD) - 2 * p.wall;
    cuts.push(cad.move([0, 0, webStart + p.wall], cad.box([sleeveW * 0.82 - 2 * p.wall, hollow, room - 2 * p.wall + 0.01], { center: 'xy' })));
    var count = Math.max(1, Math.floor(room / 24));
    var pitch = room / count;
    for (var i = 0; i < count; i++) {
      var h = pitch - 6;
      var w = Math.min(hollow * 0.62, 22);
      if (h < 6) break;
      var z = webStart + pitch * (i + 0.5);
      var r = Math.min(w, h) / 2;
      cuts.push(cad.move([0, 0, z], cad.turn([90, 0, 90],
        cad.hull(cad.at([[-(w / 2 - r), -(h / 2 - r)], [w / 2 - r, -(h / 2 - r)], [-(w / 2 - r), h / 2 - r], [w / 2 - r, h / 2 - r]],
          cad.cylinder({ d: r * 2, h: sleeveW + 10, center: true }))))));
      cuts.push(cad.move([0, 0, z], cad.turn([90, 0, 0],
        cad.cylinder({ d: Math.min(h, sleeveW * 0.45), h: outer + 10, center: true }))));
    }
  }
  return cad.subtract(body, cuts);
}
`;

const BASE = `// Base: bolts to a table and holds the turning motor, shaft up.
// Origin is the bottom centre, straight under the shaft.
var params = {
  foot: { label: 'Foot diameter', value: 118, min: 60, max: 240, step: 1, unit: 'mm' },
  height: { label: 'Height to shaft face', value: 40, min: 20, max: 120, step: 0.5, unit: 'mm' },
${MOTOR_PARAMS}
  wall: { label: 'Wall', value: 3, min: 1.6, max: 8, step: 0.2, unit: 'mm' },
  bolts: { label: 'Table bolts', value: 4, min: 0, max: 8, step: 1 }
};

function build(p, cad) {
  var play = 0.3;
  var midY = p.axis - p.motorL / 2;              // motor centre, shaft on the origin
  var tower = cad.move([0, midY, 0], cad.box([p.motorW + 2 * p.wall + 2, p.motorL + 2 * p.wall + 2, p.height - 1], { center: 'xy', round: 5 }));
  var skirt = cad.hull(
    cad.cylinder({ d: p.foot, h: 3 }),
    cad.move([0, midY * 0.6, 0], cad.cylinder({ d: Math.min(p.foot * 0.62, p.motorL + 18), h: p.height * 0.5 }))
  );
  var body = cad.union(cad.cylinder({ d: p.foot, h: 5 }), skirt, tower);
  var pocketFloor = p.height - p.motorD - 1;
  var cuts = [
    cad.move([0, midY, pocketFloor], cad.box([p.motorW + 2 * play, p.motorL + 2 * play, p.height], { center: 'xy' })),
    // cable exit at the back
    cad.move([0, -p.foot / 2, pocketFloor + 5], cad.box([10, p.foot, 7], { center: true }))
  ];
  if (p.bolts >= 1) {
    cuts.push(cad.turn([0, 0, 180 / p.bolts], cad.ring(p.bolts, p.foot - 13, cad.union(
      cad.cylinder({ d: 4.4, h: 40, center: true }),
      cad.move([0, 0, 4.5], cad.cylinder({ d: 9, h: 40 }))))));
  }
  return cad.subtract(body, cuts);
}
`;

const SHOULDER = `// Shoulder: sits on the turning motor's horn and carries the first lifting motor.
// Origin is the horn face. The lifting shaft runs along Y at z = rise.
var params = {
  rise: { label: 'Horn to shaft', value: 40, min: 20, max: 120, step: 0.5, unit: 'mm' },
${MOTOR_PARAMS}
  wall: { label: 'Wall', value: 2.8, min: 1.6, max: 6, step: 0.2, unit: 'mm' },
  plate: { label: 'Turntable diameter', value: 54, min: 24, max: 140, step: 1, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};

function build(p, cad) {
  var play = 0.3;
  var sleeveW = p.motorW + 2 * (p.wall + play);
  var seat = p.rise - (p.motorL - p.axis) - play;
  var bandTop = Math.max(seat + 6, p.rise - p.motorW / 2 - 4);
  var body = cad.union(
    cad.hull(
      cad.cylinder({ d: p.plate, h: 2.5 }),
      cad.box([sleeveW, p.motorD + 2 * p.wall, Math.max(4, seat)], { center: 'xy', round: 2.5 })
    ),
    cad.box([sleeveW, p.motorD + 2 * p.wall, bandTop], { center: 'xy', round: 2.5 }),
    cad.box([sleeveW, p.motorD, p.rise + p.axis * 0.2], { center: 'xy' })
  );
  return cad.subtract(body,
    cad.move([0, 0, seat], cad.box([p.motorW + 2 * play, p.motorD + 2 * play, p.rise * 2], { center: 'xy' })),
    cad.cylinder({ d: 8, h: 60, center: true }),
    cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: 60, center: true })),
    cad.move([0, 0, seat + 5], cad.turn([0, 90, 0],
      cad.at([[0, p.motorD * 0.3], [0, -p.motorD * 0.3]], cad.cylinder({ d: 2.4, h: sleeveW + 4, center: true }))))
  );
}
`;

const PALM = `// Gripper palm: turns on the wrist, holds the jaw motor, and is the fixed finger.
var params = {
  length: { label: 'Wrist to jaw joint', value: 72, min: 50, max: 160, step: 1, unit: 'mm' },
  finger: { label: 'Finger length', value: 62, min: 25, max: 140, step: 1, unit: 'mm' },
${MOTOR_PARAMS}
  forkW: { label: 'Previous motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Previous motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  wall: { label: 'Wall', value: 2.8, min: 1.6, max: 6, step: 0.2, unit: 'mm' },
  cheek: { label: 'Fork thickness', value: 4, min: 2.4, max: 8, step: 0.2, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var play = 0.3;
  var gap = p.forkD + 2;
  var outer = gap + 2 * p.cheek;
  var sleeveW = p.motorW + 2 * (p.wall + play);
  var webStart = Math.sqrt(Math.pow(p.forkW / 2 + p.wall + 1, 2) + Math.pow(p.axis + 1, 2)) + 2;
  // A long motor pushes the jaw joint out rather than breaking through the palm.
  p.length = Math.max(p.length, webStart + 2 + p.wall + play + p.motorL - p.axis);
  var floor = p.length - (p.motorL - p.axis) - play - p.wall;
  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(acrossY(p.forkW + 3, p.cheek),
      cad.move([0, 0, webStart + 1.5], cad.box([sleeveW * 0.82, p.cheek, 3], { center: true }))));
  }
  var top = p.length + p.axis * 0.2;
  var fw = Math.min(p.motorD * 0.6, 24);
  var side = -sleeveW / 2;
  var tip = p.length + p.finger;
  // Side profile of the fixed finger, drawn in X-Z.
  var profile = [
    [side + p.wall, floor], [side + p.wall, p.length + p.axis + 5], [-0.6, tip - p.finger * 0.45],
    [-0.6, tip], [-5, tip], [side - 3.5, p.length + p.axis + 8], [side - 3.5, floor]
  ];
  var finger = cad.turn([90, 0, 0], cad.extrude(profile, fw, { center: true }));
  var body = cad.union(
    cheekAt(gap / 2 + p.cheek / 2), cheekAt(-gap / 2 - p.cheek / 2),
    cad.hull(
      cad.move([0, 0, webStart], cad.box([sleeveW * 0.82, outer, 1.5], { center: 'xy' })),
      cad.move([0, 0, floor], cad.box([sleeveW, p.motorD + 2 * p.wall, p.wall], { center: 'xy' }))),
    cad.move([0, 0, floor], cad.box([sleeveW, p.motorD, top - floor], { center: 'xy' })),
    finger
  );
  var grooves = [];
  for (var z = tip - 4; z > tip - p.finger * 0.42; z -= 4) {
    grooves.push(cad.move([-0.6, 0, z], cad.turn([90, 45, 0], cad.box([1.2, 1.2, fw + 4], { center: true }))));
  }
  return cad.subtract(body, grooves,
    cad.move([0, 0, floor + p.wall], cad.box([p.motorW + 2 * play, p.motorD + 2 * play, p.motorL + 0.5], { center: 'xy' })),
    acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true }))));
}
`;

const JAW = `// Moving jaw: turns on the jaw motor and closes against the fixed finger.
var params = {
  finger: { label: 'Finger length', value: 62, min: 25, max: 140, step: 1, unit: 'mm' },
  forkW: { label: 'Jaw motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Jaw motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  axis: { label: 'Shaft to motor end', value: 12.4, min: 4, max: 40, step: 0.1, unit: 'mm' },
  cheek: { label: 'Fork thickness', value: 3.6, min: 2.4, max: 8, step: 0.2, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var gap = p.forkD + 2;
  var outer = gap + 2 * p.cheek;
  var clear = p.axis + 5;
  var fw = Math.min(p.forkD * 0.6, 24);
  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(acrossY(p.forkW * 0.9, p.cheek),
      cad.move([p.forkW * 0.28, 0, clear + 2], cad.box([p.forkW * 0.6, p.cheek, 4], { center: true }))));
  }
  var bridge = cad.move([p.forkW * 0.28, 0, clear + 2], cad.box([p.forkW * 0.6, outer, 4], { center: true }));
  var x1 = p.forkW * 0.58;
  var profile = [[0.6, p.finger], [0.6, p.finger * 0.55], [x1 - 7, clear], [x1, clear], [x1, clear + 5], [5, p.finger]];
  var finger = cad.turn([90, 0, 0], cad.extrude(profile, fw, { center: true }));
  var grooves = [];
  for (var z = p.finger - 4; z > p.finger * 0.58; z -= 4) {
    grooves.push(cad.move([0.6, 0, z], cad.turn([90, 45, 0], cad.box([1.2, 1.2, fw + 4], { center: true }))));
  }
  return cad.subtract(cad.union(cheekAt(gap / 2 + p.cheek / 2), cheekAt(-gap / 2 - p.cheek / 2), bridge, finger), grooves,
    acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true }))));
}
`;

const TIP = `// Tool tip: the last link when there is no gripper. Holds a pen, a brush or a probe.
var params = {
  length: { label: 'Joint to tip', value: 90, min: 40, max: 220, step: 1, unit: 'mm' },
  forkW: { label: 'Previous motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Previous motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  axis: { label: 'Shaft to motor end', value: 12.4, min: 4, max: 40, step: 0.1, unit: 'mm' },
  cheek: { label: 'Fork thickness', value: 4, min: 2.4, max: 8, step: 0.2, unit: 'mm' },
  tool: { label: 'Tool hole', value: 10, min: 3, max: 20, step: 0.5, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var gap = p.forkD + 2;
  var outer = gap + 2 * p.cheek;
  var webStart = Math.sqrt(Math.pow(p.forkW / 2 + 4, 2) + Math.pow(p.axis + 1, 2)) + 2;
  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(acrossY(p.forkW + 3, p.cheek),
      cad.move([0, 0, webStart + 1.5], cad.box([p.forkW * 0.9, p.cheek, 3], { center: true }))));
  }
  var cone = cad.hull(
    cad.move([0, 0, webStart], cad.box([p.forkW * 0.9, outer, 4], { center: 'xy', round: 2 })),
    cad.move([0, 0, p.length - 8], cad.cylinder({ d: p.tool + 7, h: 8 })));
  return cad.subtract(cad.union(cheekAt(gap / 2 + p.cheek / 2), cheekAt(-gap / 2 - p.cheek / 2), cone),
    cad.move([0, 0, webStart + 5], cad.cylinder({ d: p.tool, h: p.length })),
    cad.move([0, 0, p.length - 12], acrossY(3, outer)),
    acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true }))));
}
`;

const FOOT = `// Lower leg: turns on the knee motor and ends in a round foot.
var params = {
  length: { label: 'Knee to ground', value: 95, min: 40, max: 220, step: 1, unit: 'mm' },
  foot: { label: 'Foot diameter', value: 18, min: 8, max: 40, step: 0.5, unit: 'mm' },
  forkW: { label: 'Knee motor width', value: 24.7, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Knee motor depth', value: 35, min: 10, max: 70, step: 0.1, unit: 'mm' },
  axis: { label: 'Shaft to motor end', value: 12.4, min: 4, max: 40, step: 0.1, unit: 'mm' },
  cheek: { label: 'Fork thickness', value: 3.6, min: 2.4, max: 8, step: 0.2, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var gap = p.forkD + 2;
  var outer = gap + 2 * p.cheek;
  var webStart = Math.sqrt(Math.pow(p.forkW / 2 + 4, 2) + Math.pow(p.axis + 1, 2)) + 2;
  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(acrossY(p.forkW * 0.95, p.cheek),
      cad.move([0, 0, webStart + 1.5], cad.box([p.forkW * 0.7, p.cheek, 3], { center: true }))));
  }
  var ball = cad.move([0, 0, p.length - p.foot / 2], cad.sphere({ d: p.foot }));
  var shank = cad.hull(cad.move([0, 0, webStart], cad.box([p.forkW * 0.7, outer, 3], { center: 'xy', round: 2 })),
    cad.move([0, 0, p.length - p.foot * 0.9], cad.sphere({ d: p.foot * 0.78 })));
  var room = p.length - p.foot * 1.6 - webStart;
  var cuts = [acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true })))];
  if (room > 16) {
    // one tall window through the shank keeps the swinging mass low
    cuts.push(cad.turn([0, 90, 0], cad.hull(
      cad.move([-(webStart + 9), 0, 0], cad.cylinder({ d: Math.min(outer * 0.45, 16), h: 80, center: true })),
      cad.move([-(webStart + room - 4), 0, 0], cad.cylinder({ d: 4, h: 80, center: true })))));
  }
  return cad.subtract(cad.union(cheekAt(gap / 2 + p.cheek / 2), cheekAt(-gap / 2 - p.cheek / 2), shank, ball), cuts);
}
`;

const THIGH = `// Upper leg: screws to the outside of a hip motor and holds the knee motor.
// The hip horn face is y = 0 at the origin; the knee turns about Y at z = length.
// The same print fits all four corners of the robot.
var params = {
  length: { label: 'Hip to knee', value: 78, min: 50, max: 200, step: 1, unit: 'mm' },
${MOTOR_PARAMS}
  wall: { label: 'Wall', value: 2.8, min: 1.6, max: 6, step: 0.2, unit: 'mm' },
  plate: { label: 'Hip plate', value: 5, min: 3, max: 10, step: 0.5, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var play = 0.3;
  var yc = p.wall + p.motorD / 2;                // middle of the knee motor
  var sleeveW = p.motorW + 2 * (p.wall + play);
  var seat = p.length - (p.motorL - p.axis) - play;
  var floor = seat - p.wall;
  function acrossY(d, h) { return cad.turn([-90, 0, 0], cad.cylinder({ d: d, h: h })); }
  var bandTop = Math.max(floor + p.wall + 4, p.length - p.motorW / 2 - 4);
  var body = cad.union(
    cad.hull(acrossY(p.motorW + 6, p.plate), cad.move([0, p.plate / 2, floor + 6], cad.box([sleeveW, p.plate, 12], { center: true }))),
    cad.hull(
      cad.move([0, p.plate, 0], acrossY(p.motorW * 0.7, 1)),
      cad.move([0, p.plate / 2 + 1, floor], cad.box([sleeveW, p.plate + 2, 4], { center: 'xy' })),
      cad.move([0, yc, floor + 2], cad.box([sleeveW, p.motorD + 2 * p.wall, 2], { center: 'xy' }))),
    cad.move([0, yc, floor], cad.box([sleeveW, p.motorD + 2 * p.wall, bandTop - floor], { center: 'xy', round: 2.5 })),
    cad.move([0, yc, floor], cad.box([sleeveW, p.motorD, p.length + p.axis * 0.2 - floor], { center: 'xy' }))
  );
  return cad.subtract(body,
    cad.move([0, yc, floor + p.wall], cad.box([p.motorW + 2 * play, p.motorD + 2 * play, p.length], { center: 'xy' })),
    cad.move([0, -1, 0], acrossY(7, 60)),
    cad.move([0, p.plate, 0], acrossY(p.horn + 7, 60)),
    cad.turn([-90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: 40, center: true }))));
}
`;

const CHASSIS = `// Chassis: an open tray that holds the drive or hip motors, the battery and the electronics.
// Origin is level with the motor shafts, in the middle of the robot. X is forward.
var params = {
  length: { label: 'Length', value: 170, min: 70, max: 400, step: 1, unit: 'mm' },
  width: { label: 'Width', value: 110, min: 60, max: 300, step: 1, unit: 'mm' },
  shaftX: { label: 'Shafts from centre', value: 45, min: 0, max: 180, step: 1, unit: 'mm' },
  pairs: { label: 'Motor pairs', value: 1, min: 1, max: 2, step: 1 },
${MOTOR_PARAMS}
  wall: { label: 'Wall', value: 2.8, min: 1.6, max: 6, step: 0.2, unit: 'mm' },
  caster: { label: 'Rear caster drop', value: 0, min: 0, max: 80, step: 0.5, unit: 'mm' },
  nose: { label: 'Nose length', value: 18, min: 0, max: 60, step: 1, unit: 'mm' }
};
var printTurn = [180, 0, 0]; // deck down

function build(p, cad) {
  var play = 0.3;
  var h = p.motorW + 2 * p.wall;                 // tray depth
  var nose = Math.min(p.nose, p.length / 2 - 20, p.width / 2 - 20);
  var shaftX = Math.min(p.shaftX, p.length / 2 - p.axis - p.wall - 1); // motors stay inside the tray
  var z0 = -h / 2;
  var tray = cad.hull(
    cad.move([0, 0, z0], cad.box([p.length - 2 * nose, p.width, h], { center: 'xy', round: 8 })),
    cad.move([0, 0, z0 + 3], cad.box([p.length, p.width - nose * 2, h - 3], { center: 'xy', round: 8 })));
  var inner = cad.hull(
    cad.move([0, 0, z0 - 1], cad.box([p.length - 2 * nose - 2 * p.wall, p.width - 2 * p.wall, h - p.wall + 1], { center: 'xy', round: 6 })),
    cad.move([0, 0, z0 - 1], cad.box([p.length - 2 * p.wall, p.width - nose * 2 - 2 * p.wall, h - p.wall + 1], { center: 'xy', round: 6 })));
  var body = [cad.subtract(tray, inner)];
  var cuts = [];
  var stations = p.pairs >= 2 ? [shaftX, -shaftX] : [shaftX];
  stations.forEach(function (x, i) {
    var dir = p.pairs >= 2 && i === 1 ? 1 : -1;  // the motor body always points to the middle
    [1, -1].forEach(function (side) {
      var cx = x + dir * (p.motorL / 2 - p.axis);
      var cy = side * (p.width / 2 - p.motorD / 2);
      body.push(cad.move([cx, cy - side * p.wall / 2, z0], cad.box([p.motorL + 2 * p.wall, p.motorD + p.wall, h - p.wall / 2], { center: 'xy' })));
      cuts.push(cad.move([cx, cy, -p.motorW / 2 - 20 + play], cad.box([p.motorL + 2 * play, p.motorD + 2, p.motorW + 20], { center: 'xy' })));
      cuts.push(cad.move([x, side * p.width / 2, 0], cad.turn([90, 0, 0], cad.cylinder({ d: p.motorW * 0.9, h: 14, center: true }))));
    });
  });
  if (p.caster > 0) {
    var bx = -p.length / 2 + nose + 12;
    body.push(cad.move([bx, 0, -p.caster + 7], cad.cylinder({ d: 16, d2: 24, h: Math.max(4, p.caster - 7 + h / 2 - 1) })));
    cuts.push(cad.move([bx, 0, -p.caster + 8], cad.sphere({ d: 16.4 })));
  }
  // deck: cable slot, standoff grid, vents
  var deck = [];
  for (var gx = -2; gx <= 2; gx++) for (var gy = -1; gy <= 1; gy += 2) deck.push([gx * 16, gy * 24]);
  cuts.push(cad.at(deck, cad.cylinder({ d: 3.2, h: 80 })));
  for (var v = -2; v <= 2; v++) {
    cuts.push(cad.move([v * 11, 0, 0], cad.hull(cad.at([[0, -11], [0, 11]], cad.cylinder({ d: 4.5, h: 80 })))));
  }
  return cad.subtract(cad.union(body), cuts);
}
`;

const WHEEL = `// Wheel: screws to a motor horn, grips with a ribbed rim. Turns about Y.
var params = {
  diameter: { label: 'Diameter', value: 70, min: 30, max: 180, step: 1, unit: 'mm' },
  width: { label: 'Width', value: 16, min: 6, max: 50, step: 1, unit: 'mm' },
  spokes: { label: 'Spokes', value: 6, min: 3, max: 12, step: 1 },
  ribs: { label: 'Tread ribs', value: 36, min: 0, max: 72, step: 1 },
  horn: { label: 'Horn screw circle', value: 14, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [90, 0, 0];

function build(p, cad) {
  var r = p.diameter / 2;
  var rim = Math.max(3, r * 0.12);
  var hub = p.horn + 9;
  var w = p.width;
  var parts = [
    cad.subtract(cad.cylinder({ d: p.diameter - 2, h: w, center: true }), cad.cylinder({ d: p.diameter - 2 - 2 * rim, h: w + 2, center: true })),
    cad.cylinder({ d: hub, h: w * 0.7, center: true })
  ];
  for (var i = 0; i < p.spokes; i++) {
    parts.push(cad.turn([0, 0, (360 / p.spokes) * i],
      cad.move([(r + hub / 2) / 2 - 2, 0, 0], cad.box([r - hub / 2 - rim / 2 + 3, Math.max(3.2, r * 0.1), w * 0.5], { center: true }))));
  }
  if (p.ribs >= 3) parts.push(cad.ring(p.ribs, p.diameter - 2.4, cad.cylinder({ d: 2.4, h: w, center: true, segments: 12 })));
  return cad.turn([90, 0, 0], cad.subtract(cad.union(parts),
    cad.cylinder({ d: 6.5, h: w + 4, center: true }),
    cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: w + 4, center: true }))));
}
`;

const HEAD = `// Head: nods on the tilt motor and looks forward with a camera between two eyes.
// X is forward. The tilt joint turns about Y at the origin.
var params = {
  width: { label: 'Head width', value: 84, min: 50, max: 180, step: 1, unit: 'mm' },
  height: { label: 'Head height', value: 58, min: 36, max: 140, step: 1, unit: 'mm' },
  depth: { label: 'Head depth', value: 50, min: 30, max: 120, step: 1, unit: 'mm' },
  neck: { label: 'Neck gap', value: 20, min: 10, max: 60, step: 0.5, unit: 'mm' },
  eye: { label: 'Eye diameter', value: 17, min: 6, max: 40, step: 0.5, unit: 'mm' },
  lens: { label: 'Camera hole', value: 9, min: 4, max: 30, step: 0.5, unit: 'mm' },
  forkW: { label: 'Tilt motor width', value: 20, min: 10, max: 60, step: 0.1, unit: 'mm' },
  forkD: { label: 'Tilt motor depth', value: 26, min: 10, max: 70, step: 0.1, unit: 'mm' },
  wall: { label: 'Wall', value: 2.4, min: 1.2, max: 5, step: 0.2, unit: 'mm' },
  horn: { label: 'Horn screw circle', value: 12, min: 6, max: 40, step: 0.5, unit: 'mm' }
};
var printTurn = [0, 90, 0]; // face down

function build(p, cad) {
  var gap = p.forkD + 2;
  var cheek = 3.6;
  var outer = gap + 2 * cheek;
  function acrossY(d, h) { return cad.turn([90, 0, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function alongX(d, h) { return cad.turn([0, 90, 0], cad.cylinder({ d: d, h: h, center: true })); }
  function shell(inset) {
    var r = 11 - inset;
    var pts = [];
    [-1, 1].forEach(function (x) { [-1, 1].forEach(function (y) { [-1, 1].forEach(function (z) {
      pts.push([x * (p.depth / 2 - inset - r), y * (p.width / 2 - inset - r), z * (p.height / 2 - inset - r)]);
    }); }); });
    return cad.hull(cad.at(pts, cad.sphere({ d: r * 2, segments: 40 })));
  }
  var cz = p.neck + p.height / 2;
  function cheekAt(y) {
    return cad.move([0, y, 0], cad.hull(acrossY(p.forkW * 0.95, cheek), cad.move([0, 0, p.neck + 3], cad.box([p.forkW, cheek, 4], { center: true }))));
  }
  var face = p.depth / 2;
  var eyes = [[face, p.width * 0.25, cz + p.height * 0.04], [face, -p.width * 0.25, cz + p.height * 0.04]];
  return cad.subtract(
    cad.union(cad.move([0, 0, cz], shell(0)), cheekAt(gap / 2 + cheek / 2), cheekAt(-gap / 2 - cheek / 2)),
    cad.move([0, 0, cz], shell(p.wall)),
    // open back for the board and cables
    cad.move([-p.depth / 2, 0, cz], cad.box([p.depth * 0.5, p.width - 22, p.height - 20], { center: true })),
    cad.at(eyes, alongX(p.eye, 14)),
    cad.move([face, 0, cz + p.height * 0.04], alongX(p.lens, 14)),
    acrossY(8, outer + 4),
    cad.turn([90, 0, 0], cad.ring(4, p.horn, cad.cylinder({ d: 2.4, h: outer + 4, center: true })))
  );
}
`;

const BRACKET = `// Motor bracket: bolts a motor to any flat surface, shaft sideways.
// Use it to fit a replacement motor where the original no longer ships.
var params = {
${MOTOR_PARAMS}
  wall: { label: 'Wall', value: 3, min: 1.6, max: 8, step: 0.2, unit: 'mm' },
  flange: { label: 'Flange width', value: 12, min: 6, max: 40, step: 1, unit: 'mm' },
  bolt: { label: 'Mounting bolt', value: 4.4, min: 2, max: 9, step: 0.1, unit: 'mm' }
};

function build(p, cad) {
  var play = 0.3;
  var w = p.motorW + 2 * (p.wall + play);
  var l = p.motorL + 2 * (p.wall + play);
  var d = p.motorD * 0.72;
  var plate = cad.box([l + 2 * p.flange, d, p.wall], { center: 'xy', round: 4 });
  var shell = cad.box([l, d, w], { center: 'xy' });
  var bx = l / 2 + p.flange / 2;
  var bolt = Math.min(p.bolt, p.flange - 2, d - 2);
  var holes = d > bolt * 3.4 ? [[bx, d * 0.28], [bx, -d * 0.28], [-bx, d * 0.28], [-bx, -d * 0.28]] : [[bx, 0], [-bx, 0]];
  return cad.subtract(cad.union(plate, shell),
    cad.move([0, 0, p.wall], cad.box([p.motorL + 2 * play, d + 2, p.motorW + 2 * play], { center: 'xy' })),
    cad.at(holes, cad.cylinder({ d: bolt, h: 40, center: true })),
    cad.move([0, 0, w], cad.box([p.motorL * 0.62, d * 0.5, p.wall * 4], { center: true })));
}
`;

const CASE = `// Electronics case: an open box with corner posts for a circuit board.
var params = {
  boardL: { label: 'Board length', value: 85, min: 20, max: 200, step: 0.5, unit: 'mm' },
  boardW: { label: 'Board width', value: 56, min: 15, max: 160, step: 0.5, unit: 'mm' },
  inside: { label: 'Inside height', value: 24, min: 8, max: 80, step: 1, unit: 'mm' },
  post: { label: 'Post height', value: 4, min: 2, max: 15, step: 0.5, unit: 'mm' },
  wall: { label: 'Wall', value: 2, min: 1.2, max: 5, step: 0.2, unit: 'mm' },
  vents: { label: 'Vents', value: 6, min: 0, max: 14, step: 1 }
};

function build(p, cad) {
  var gap = 1;
  var l = p.boardL + 2 * (gap + p.wall), w = p.boardW + 2 * (gap + p.wall), h = p.inside + p.wall;
  var box = cad.subtract(cad.box([l, w, h], { center: 'xy', round: 4 }),
    cad.move([0, 0, p.wall], cad.box([l - 2 * p.wall, w - 2 * p.wall, h], { center: 'xy', round: 2.5 })));
  var cx = p.boardL / 2 - 3.5, cy = p.boardW / 2 - 3.5;
  var corners = [[cx, cy], [-cx, cy], [cx, -cy], [-cx, -cy]];
  var cuts = [cad.at(corners, cad.move([0, 0, p.wall], cad.cylinder({ d: 2.2, h: 40 }))),
    cad.move([l / 2, 0, p.wall + p.post + 5], cad.box([p.wall * 4, Math.min(p.boardW * 0.6, 40), 9], { center: true }))];
  for (var i = 0; i < p.vents; i++) {
    var x = (i - (p.vents - 1) / 2) * (p.boardL * 0.75 / Math.max(1, p.vents));
    cuts.push(cad.move([x, 0, p.wall + p.inside * 0.6], cad.box([2.4, w + 4, p.inside * 0.4], { center: true })));
  }
  return cad.subtract(cad.union(box, cad.at(corners, cad.cylinder({ d: 6.5, h: p.wall + p.post }))), cuts);
}
`;

const BLANK = `// A plain block to start from. Everything here is yours to change.
var params = {
  x: { label: 'Length', value: 60, min: 2, max: 300, step: 1, unit: 'mm' },
  y: { label: 'Width', value: 30, min: 2, max: 300, step: 1, unit: 'mm' },
  z: { label: 'Height', value: 12, min: 1, max: 300, step: 1, unit: 'mm' },
  corner: { label: 'Corner radius', value: 5, min: 0, max: 50, step: 0.5, unit: 'mm' },
  hole: { label: 'Hole', value: 5, min: 0, max: 60, step: 0.5, unit: 'mm' }
};

function build(p, cad) {
  var block = cad.box([p.x, p.y, p.z], { center: 'xy', round: p.corner });
  var hole = Math.min(p.hole, p.y - 3, p.x / 2 - 3); // always leaves a rim
  if (hole < 0.5) return block;
  var x = p.x / 2 - hole / 2 - Math.max(1.5, Math.min(7, p.x * 0.08));
  return cad.subtract(block, cad.at(x > hole / 2 + 1 ? [[x, 0], [-x, 0]] : [[0, 0]], cad.cylinder({ d: hole, h: p.z * 3, center: true })));
}
`;

export const PART_TEMPLATES: PartTemplate[] = [
  { id: 'bracket', name: 'Motor bracket', purpose: 'Bolts any motor to a flat surface', standalone: true, script: BRACKET },
  { id: 'link', name: 'Arm link', purpose: 'Joins one motor to the next', standalone: true, script: LINK },
  { id: 'wheel', name: 'Wheel', purpose: 'Screws to a motor horn', standalone: true, script: WHEEL },
  { id: 'case', name: 'Electronics case', purpose: 'Holds a circuit board', standalone: true, script: CASE },
  { id: 'jaw', name: 'Gripper jaw', purpose: 'Closes against the fixed finger', standalone: true, script: JAW },
  { id: 'foot', name: 'Lower leg', purpose: 'Knee to ground', standalone: true, script: FOOT },
  { id: 'blank', name: 'Plain block', purpose: 'Start from nothing', standalone: true, script: BLANK },
  { id: 'base', name: 'Base', purpose: 'Bolts down and holds the turning motor', standalone: false, script: BASE },
  { id: 'shoulder', name: 'Shoulder', purpose: 'Carries the first lifting motor', standalone: false, script: SHOULDER },
  { id: 'palm', name: 'Gripper palm', purpose: 'Fixed finger and jaw motor mount', standalone: false, script: PALM },
  { id: 'tip', name: 'Tool tip', purpose: 'Holds a pen or probe', standalone: false, script: TIP },
  { id: 'thigh', name: 'Upper leg', purpose: 'Hip to knee, holds the knee motor', standalone: false, script: THIGH },
  { id: 'chassis', name: 'Chassis', purpose: 'Carries motors, battery and electronics', standalone: false, script: CHASSIS },
  { id: 'head', name: 'Head', purpose: 'Camera between two eyes', standalone: false, script: HEAD },
];

export function templateById(id: string | undefined): PartTemplate | undefined {
  return PART_TEMPLATES.find((t) => t.id === id);
}
