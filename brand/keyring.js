// The Bionic logo as a part: a printed link with a hole for a key ring and a
// motor joint for an eye. Same outline as src/ui/logoShapes.ts, turned the right way
// up. Paste it into a blank part in Bionic, or print keyring.3mf.
var params = {
  height: { label: 'Height', value: 42, min: 25, max: 120, unit: 'mm' },
  thick: { label: 'Thickness', value: 4, min: 2.4, max: 12, step: 0.2, unit: 'mm' },
  hole: { label: 'Ring hole', value: 4.6, min: 2, max: 10, step: 0.1, unit: 'mm' },
};

function build(p, cad) {
  var k = p.height / 98; // the drawing is 98 units tall
  var pts = [];
  // Angles in degrees, counter-clockwise, from the drawing's own circles.
  function arc(x, y, r, from, to) {
    for (var i = 0; i <= 48; i++) {
      var a = ((from + ((to - from) * i) / 48) * Math.PI) / 180;
      pts.push([(x + r * Math.cos(a)) * k, (y + r * Math.sin(a)) * k]);
    }
  }
  arc(13, 13, 13, 180, 270); // bottom left corner
  arc(54, 34, 34, -90, 116.2); // around the motor
  arc(35, 72.57, 9, -63.8, -180); // into the link
  arc(13, 85, 13, 0, 180); // over the top

  var body = cad.extrude(pts, p.thick);
  var deep = Math.min(p.thick * 0.45, 2);
  var groove = cad.subtract(cad.cylinder({ d: 32 * k, h: deep + 1 }), cad.cylinder({ d: 18.4 * k, h: 40, center: true }));
  return cad.subtract(
    body,
    cad.move([54 * k, 34 * k, p.thick - deep], groove),
    cad.move([13 * k, 85 * k, 0], cad.cylinder({ d: p.hole, h: 60, center: true }))
  );
}
