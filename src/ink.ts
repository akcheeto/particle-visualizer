import { BEAD_FLOATS, MAX_BEADS } from './beads';

// The beads are simulated on the CPU (see beads.ts). This only lights and
// draws them. Brightness still comes from the sound under each bead.
const vertex = `#version 300 es
precision highp float;
in vec4 bead;   // x across the lane, y, strength of attraction, size in pixels
in vec4 kind;   // band, tone, glint, audio position before jitter
uniform sampler2D envelope;
uniform float fraction, scale, presence, activity, kick, thin, reach;
uniform vec3 grow, post;   // how much wider, and brighter after the limit, each color is drawn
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
  gl_PointSize = (bead.w + 2.*kind.z) * scale * (.75 + .5*beat) * grow[band];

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
  // While kicks land, blue and purple fade toward the middle of the lane. The
  // fade has no edge: it is deepest at the center and thins out all the way up
  // and down, and each grain has its own idea of how far it reaches.
  if (thin > 0. && reach > 0. && band != 0) {
    float far = bead.y / (reach * (.7 + .8*fract(kind.y*317.3 + bead.w*71.1)));
    light *= 1. - .9*thin*exp(-far*far);
  }
  light = post[band] > 1. ? max(light, min(light*post[band], 1.)) : light*post[band];
  light *= 1. - (kind.x - float(band)) / .4;   // grains coming in or going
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

type Lit = { strip: Uint8Array; fraction: number; now: Float32Array; formation: Float32Array; grow?: number[]; post?: number[] };

const SAME = [1, 1, 1];

function context() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
  if (!gl) throw new Error('The particle preview needs WebGL 2. Enable graphics acceleration in your browser.');
  return { canvas, gl };
}

function build(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()!;
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader)!);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!);
  return program;
}

/** Draws one lane's beads into whatever the context is drawing to. */
function grains(gl: WebGL2RenderingContext) {
  const program = build(gl, vertex, fragment);
  gl.useProgram(program);
  const fraction = gl.getUniformLocation(program, 'fraction')!;
  const scale = gl.getUniformLocation(program, 'scale')!;
  const presence = gl.getUniformLocation(program, 'presence')!;
  const activity = gl.getUniformLocation(program, 'activity')!;
  const now = gl.getUniformLocation(program, 'now')!;
  const kick = gl.getUniformLocation(program, 'kick')!;
  const thin = gl.getUniformLocation(program, 'thin')!;
  const reach = gl.getUniformLocation(program, 'reach')!;
  const grow = gl.getUniformLocation(program, 'grow')!, post = gl.getUniformLocation(program, 'post')!;
  const vertices = gl.createVertexArray(), envelope = gl.createTexture();
  gl.bindVertexArray(vertices);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, MAX_BEADS * BEAD_FLOATS * 4, gl.DYNAMIC_DRAW);
  for (const [name, offset] of [['bead', 0], ['kind', 16]] as const) {
    const attrib = gl.getAttribLocation(program, name);
    gl.vertexAttribPointer(attrib, 4, gl.FLOAT, false, BEAD_FLOATS * 4, offset);
    gl.enableVertexAttribArray(attrib);
  }
  gl.bindTexture(gl.TEXTURE_2D, envelope);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 2048, 2);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return (beads: Float32Array, count: number, size: number, lit: number, active: number, lane: Lit, middle = 0, cleared = 0) => {
    if (gl.isContextLost()) throw Error('Graphics context lost. Reopen the visualizer.');
    gl.useProgram(program);
    gl.bindVertexArray(vertices);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bindTexture(gl.TEXTURE_2D, envelope);
    gl.enable(gl.BLEND);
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
    gl.uniform3fv(grow, lane.grow ?? SAME);
    gl.uniform3fv(post, lane.post ?? SAME);
    gl.drawArrays(gl.POINTS, 0, count);
  };
}

export function inkLayer() {
  const { canvas, gl } = context(), draw = grains(gl);
  return {
    canvas,
    /** `beads` is the interleaved buffer from a bead field. `size` scales the beads with the frame. */
    draw(width: number, height: number, beads: Float32Array, count: number, size: number, lit: number, active: number,
      lane: Lit, middle = 0, cleared = 0) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width; canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      draw(beads, count, size, lit, active, lane, middle, cleared);
    },
    dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}

// The glow is the lane at a fifth of its size, blurred and laid over itself at
// 16%. Each pass covers the target with one triangle.
const cover = `#version 300 es
out vec2 at;
void main() { at = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.); gl_Position = vec4(2.*at - 1., 0., 1.); }`;
const shrink = `#version 300 es
precision highp float;
in vec2 at; out vec4 pixel;
uniform sampler2D from; uniform vec2 texel;   // of the lane at full size: a small pixel spans five, each way
void main() {
  vec3 sum = vec3(0.);
  for (float y = .5; y < 4.; y++) for (float x = .5; x < 4.; x++) sum += texture(from, at + texel*5.*(vec2(x, y)/4. - .5)).rgb;
  pixel = vec4(sum/16., 1.);
}`;
const smear = `#version 300 es
precision highp float;
in vec2 at; out vec4 pixel;
uniform sampler2D from; uniform vec2 way;   // one small pixel along the blur
void main() {
  vec3 sum = vec3(0.); float all = 0.;
  for (float i = -6.; i <= 6.; i++) {
    float w = exp(-i*i/(2.*1.8*1.8));
    vec2 p = at + i*way;
    if (p == clamp(p, 0., 1.)) sum += w*texture(from, p).rgb;   // nothing shines in from beyond the lane
    all += w;
  }
  pixel = vec4(sum/all, 1.);
}`;
const join = `#version 300 es
precision highp float;
in vec2 at; out vec4 pixel;
uniform sampler2D from, glow;
void main() { pixel = vec4(vec3(4., 5., 10.)/255. + .16*texture(glow, at).rgb + texture(from, at).rgb, 1.); }`;

const plain = `#version 300 es
precision highp float;
out vec4 pixel;
uniform vec4 color;
void main() { pixel = color; }`;

/**
 * Lanes and their glow on one canvas, drawn on the graphics chip from start to
 * finish. Copying a WebGL canvas into a 2D one every frame, and blurring it
 * there, is slow in some browsers.
 */
export function inkStage() {
  const { canvas, gl } = context(), draw = grains(gl), blank = gl.createVertexArray();
  const program = (source: string) => {
    const p = build(gl, cover, source);
    gl.useProgram(p);
    gl.uniform1i(gl.getUniformLocation(p, 'from'), 0);
    return p;
  };
  const smaller = program(shrink), texel = gl.getUniformLocation(smaller, 'texel');
  const blurred = program(smear), way = gl.getUniformLocation(blurred, 'way');
  const joined = program(join), flat = program(plain), color = gl.getUniformLocation(flat, 'color');
  gl.useProgram(joined);
  gl.uniform1i(gl.getUniformLocation(joined, 'glow'), 1);
  const target = () => ({ texture: gl.createTexture(), frame: gl.createFramebuffer(), w: 0, h: 0 });
  type Target = ReturnType<typeof target>;
  const lane = target(), small = [target(), target()];
  function size(t: Target, w: number, h: number) {
    if (t.w === w && t.h === h) return;
    t.w = w; t.h = h;
    gl.bindTexture(gl.TEXTURE_2D, t.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.texture, 0);
  }
  function pass(p: WebGLProgram, from: Target, to: Target | null) {
    gl.useProgram(p);
    gl.bindTexture(gl.TEXTURE_2D, from.texture);
    if (to) { gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame); gl.viewport(0, 0, to.w, to.h); }
  }
  return {
    canvas,
    clear(width: number, height: number) {
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(4 / 255, 5 / 255, 10 / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.clearColor(0, 0, 0, 0);
    },
    /** One lane, `top` pixels down and `height` tall. */
    draw(top: number, height: number, beads: Float32Array, count: number, grain: number, lit: number, active: number, data: Lit, middle = 0, cleared = 0) {
      const { width } = canvas;
      size(lane, width, height);
      for (const t of small) size(t, Math.ceil(width / 5), Math.ceil(height / 5));
      gl.bindFramebuffer(gl.FRAMEBUFFER, lane.frame);
      gl.viewport(0, 0, width, height);
      draw(beads, count, grain, lit, active, data, middle, cleared);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(blank);
      pass(smaller, lane, small[0]);
      gl.uniform2f(texel, 1 / width, 1 / height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      for (const [from, to, x, y] of [[small[0], small[1], 1, 0], [small[1], small[0], 0, 1]] as const) {
        pass(blurred, from, to);
        gl.uniform2f(way, x / from.w, y / from.h);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, canvas.height - top - height, width, height);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, small[0].texture);
      gl.activeTexture(gl.TEXTURE0);
      pass(joined, lane, null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    /** A plain rectangle over it all, `y` pixels down, in a color with its opacity, each 0 to 1. */
    rect(x: number, y: number, width: number, height: number, [r, g, b, a]: readonly number[]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindVertexArray(blank);
      gl.useProgram(flat);
      gl.uniform4f(color, r, g, b, a);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x, canvas.height - y - height, width, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.SCISSOR_TEST);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    },
    dispose() { gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
