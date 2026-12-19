import { BEAD_FLOATS, MAX_BEADS } from './beads';

// The beads are simulated on the CPU (see beads.ts). This only lights and
// draws them. Brightness still comes from the sound under each bead.
const vertex = `#version 300 es
precision highp float;
in vec4 bead;   // x across the lane, y, strength of attraction, size in pixels
in vec4 kind;   // band, tone, glint, audio position before jitter
uniform sampler2D envelope;
uniform float fraction, scale, presence, activity, kick, thin, reach;
uniform vec3 now;   // how hard each range is sounding at the playhead
out vec4 color;

void main() {
  int band = int(kind.x + .5);
  float u = (kind.w * 2046. + 1.5 + fraction) / 2048.;
  vec4 spec = texture(envelope, vec2(u, .25));
  vec4 trace = texture(envelope, vec2(u, .75));
  float amp = spec[band];
  gl_Position = vec4(2.*bead.x - 1., bead.y, 0., 1.);
  float beat = mix(.5, now[band], activity);
  gl_PointSize = (bead.w + 2.*kind.z) * scale * (.75 + .5*beat);

  // Deep, saturated colors. Nothing is ever lifted toward white: a louder
  // grain is a fuller red, blue or purple, and no paler than that.
  vec3 tint = band == 0 ? vec3(1.,.055,.09) : band == 1 ? vec3(.055,.46,1.) : vec3(.58,.16,.98);
  float light = pow(amp,.78) * smoothstep(.01,.14,amp);
  // Where sound starts after a silence, its color spreads a little way back
  // into the dim grains before it. Each grain looks its own distance ahead,
  // so lit and dim ones mix and thin out instead of meeting at an edge.
  float quiet = 1. - smoothstep(.03,.2,max(spec.r, max(spec.g, spec.b)));
  if (quiet > 0.) {
    float far = fract(kind.y*91.7 + bead.w*37.3);
    float ahead = max(texture(envelope, vec2(min(u + .13*far*far, .999), .25))[band], .7*texture(envelope, vec2(max(u - .07*far*far, .001), .25))[band]);
    light = max(light, quiet * (1. - .55*far) * pow(ahead,.78) * smoothstep(.01,.14,ahead));
  }
  // Each color answers to its own range and nothing else.
  if (band == 0) light = max(light, max(1.4*trace.b*bead.z, .8*trace.a));
  else light *= 1.3 + .28*bead.z;
  // While a kick's waveform is up, the red that isn't part of it steps back.
  if (band == 0) light *= mix(1., .22 + .9*smoothstep(.2,.8,bead.z), kick*min(1., 2.*trace.b));
  // The whole lane brightens with what is playing this moment.
  light *= .4 + .9*beat;
  // A grain in a quiet stretch dims but stays in view. Where there is no sound
  // at all it is invisible.
  // Dissolve the frozen spectrum as well as the physical formation.
  light = mix(.62*presence, max(light, .1*presence*smoothstep(.002,.05,max(trace.b, max(spec.r, max(spec.g, spec.b))))), activity);
  if (band == 0) light *= 1.2;
  light = min(light, 1.) * kind.y * (1. + .22*kind.z);
  // While red is going, blue and purple grains in a band across the middle
  // of the lane fade away: three in four of them, and all of them as the band
  // nears the full height. Red stays.
  if (thin > 0. && reach > 0. && band != 0 && fract(kind.y*317.3 + bead.w*71.1) < .75 + .25*smoothstep(.8, 1., reach))
    light *= 1. - thin*(1. - smoothstep(reach - .04, reach + .04, abs(bead.y)));
  color = vec4(tint * light, clamp(1.6*light, 0., .9));
}`;
// A small matte grain with a soft rim. Grains cover what is behind them, so
// a crowd stays a crowd of grains and doesn't burn to white.
const fragment = `#version 300 es
precision highp float;
in vec4 color;
out vec4 pixel;
void main() {
  vec2 p = gl_PointCoord*2.-1.;
  float r2 = dot(p,p);
  float rim = 1. - smoothstep(.4,1.,r2);
  float shade = .78 + .22*(1.-r2);
  pixel = vec4(color.rgb * shade * rim, color.a * rim);
}`;

export function inkLayer() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
  if (!gl) throw new Error('The particle preview needs WebGL 2. Enable graphics acceleration in your browser.');
  const program = gl.createProgram()!;
  function attach(kind: number, source: string) {
    const shader = gl!.createShader(kind)!;
    gl!.shaderSource(shader, source);
    gl!.compileShader(shader);
    if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) throw Error(gl!.getShaderInfoLog(shader)!);
    gl!.attachShader(program, shader);
    gl!.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER, vertex);
  attach(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!);
  gl.useProgram(program);
  const fraction = gl.getUniformLocation(program, 'fraction')!;
  const scale = gl.getUniformLocation(program, 'scale')!;
  const presence = gl.getUniformLocation(program, 'presence')!;
  const activity = gl.getUniformLocation(program, 'activity')!;
  const now = gl.getUniformLocation(program, 'now')!;
  const kick = gl.getUniformLocation(program, 'kick')!;
  const thin = gl.getUniformLocation(program, 'thin')!;
  const reach = gl.getUniformLocation(program, 'reach')!;
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, MAX_BEADS * BEAD_FLOATS * 4, gl.DYNAMIC_DRAW);
  for (const [name, offset] of [['bead', 0], ['kind', 16]] as const) {
    const attrib = gl.getAttribLocation(program, name);
    gl.vertexAttribPointer(attrib, 4, gl.FLOAT, false, BEAD_FLOATS * 4, offset);
    gl.enableVertexAttribArray(attrib);
  }
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 2048, 2);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return {
    canvas,
    /** `beads` is the interleaved buffer from a bead field. `size` scales the beads with the frame. */
    draw(width: number, height: number, beads: Float32Array, count: number, size: number, lit: number, active: number,
      lane: { strip: Uint8Array; fraction: number; now: Float32Array; formation: Float32Array }, middle = 0, cleared = 0) {
      if (gl.isContextLost()) throw Error('Graphics context lost. Reopen the visualizer.');
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width; canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2048, 2, gl.RGBA, gl.UNSIGNED_BYTE, lane.strip);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, beads, 0, count * BEAD_FLOATS);
      gl.uniform1f(fraction, lane.fraction);
      gl.uniform1f(scale, size);
      gl.uniform1f(presence, lit);
      gl.uniform1f(activity, active);
      gl.uniform3fv(now, lane.now);
      gl.uniform1f(kick, Math.min(1, lane.formation[0]));
      gl.uniform1f(thin, middle);
      gl.uniform1f(reach, cleared);
      gl.drawArrays(gl.POINTS, 0, count);
    },
    dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
