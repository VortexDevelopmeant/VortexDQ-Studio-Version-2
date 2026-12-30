import fs from 'fs-extra';
import path from 'path';
import zlib from 'zlib';
import { getSharedResource } from 'util/get-shared-resource';
import { IEffect, TWipe, WIPE_HEIGHT, WIPE_WIDTH } from './effects';
import { IDrawing } from './picture';
import { getEffectShader, JUMP_SHADER, jumpKind, PLACE_SHADER, VERTEX_SHADER } from './shaders';

export type TSource = TexImageSource | { data: Uint8Array; width: number; height: number };

interface ITarget {
  texture: WebGLTexture;
  frame: WebGLFramebuffer;
  width: number;
  height: number;
}

/** Draws effects and movement on the graphics card, for the preview and for the finished video */
export class Graphics {
  readonly canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private programs = new Map<string, WebGLProgram>();
  private tables = new Map<string, WebGLTexture>();
  private targets: ITarget[] = [];
  private input: WebGLTexture;

  constructor() {
    this.gl = this.canvas.getContext('webgl2', {
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      antialias: false,
    });
    if (!this.gl) throw new Error('Effects need a graphics card');
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.input = this.createTexture();
  }

  /** @param isUpsideDown for `read`, which starts at the bottom */
  draw(source: TSource, drawing: IDrawing, width: number, height: number, isUpsideDown = false) {
    const { gl, canvas } = this;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const size = this.upload(source);
    if (!size.width || !size.height) return;

    let last = this.input;
    drawing.effects.forEach((effect, i) => {
      // Two are enough: one is read while the other is written
      const target = this.getTarget(i % 2, size.width, size.height);
      this.drawEffect(effect, last, target, drawing.time);
      last = target.texture;
    });

    if (drawing.jump) {
      const target = this.getTarget(drawing.effects.length % 2, size.width, size.height);
      this.drawJump(drawing.jump, last, target);
      last = target.texture;
    }

    const { placement, box, ground, wipe } = drawing;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    const program = this.use('place', PLACE_SHADER, last);
    const at = (name: string) => gl.getUniformLocation(program, name);
    gl.uniform2f(at('screen'), width, height);
    gl.uniform2f(at('box'), box.width * placement.scale, box.height * placement.scale);
    gl.uniform2f(at('middle'), placement.x, placement.y);
    gl.uniform1f(at('turn'), (placement.rotation * Math.PI) / 180);
    gl.uniform1f(at('opacity'), placement.opacity);
    gl.uniform1i(at('ground'), ['nothing', 'black', 'white'].indexOf(ground));
    // The first row of a texture is the top of the picture, but the bottom of a canvas
    gl.uniform1i(at('isUpsideDown'), isUpsideDown ? 0 : 1);
    gl.uniform1i(at('hasWipe'), wipe ? 1 : 0);
    gl.uniform1i(at('wipe'), 1);
    if (wipe) {
      gl.uniform1f(at('wipePart'), wipe.part);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.getWipe(wipe.name));
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** The result of the last `draw`, which has to be upside down */
  read(pixels: Uint8Array) {
    const { gl, canvas } = this;
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.isContextLost()) throw new Error('The graphics card stopped');
  }

  get isLost() {
    return this.gl.isContextLost();
  }

  close() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private drawEffect(effect: IEffect, picture: WebGLTexture, target: ITarget, time: number) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.viewport(0, 0, target.width, target.height);
    const program = this.use(effect.kind, getEffectShader(effect.kind), picture);
    gl.uniform2f(gl.getUniformLocation(program, 'size'), target.width, target.height);
    gl.uniform1f(gl.getUniformLocation(program, 'time'), time);
    Object.entries(effect.values).forEach(([name, value]) => {
      const place = gl.getUniformLocation(program, `u_${name}`);
      if (typeof value === 'number') {
        gl.uniform1f(place, value);
      } else if (value.startsWith('#')) {
        const parts = [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255);
        gl.uniform3f(place, parts[0], parts[1], parts[2]);
      }
    });
    if (effect.kind === 'film') {
      gl.uniform1i(gl.getUniformLocation(program, 'table'), 1);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, this.getTable(String(effect.values.look)));
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private drawJump({ name, part }: IDrawing['jump'], picture: WebGLTexture, target: ITarget) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.viewport(0, 0, target.width, target.height);
    const program = this.use('jump', JUMP_SHADER, picture);
    gl.uniform2f(gl.getUniformLocation(program, 'size'), target.width, target.height);
    gl.uniform1f(gl.getUniformLocation(program, 'part'), part);
    gl.uniform1i(gl.getUniformLocation(program, 'kind'), jumpKind(name));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private use(name: string, code: string, picture: WebGLTexture) {
    const { gl } = this;
    if (!this.programs.has(name)) this.programs.set(name, this.compile(code));
    const program = this.programs.get(name);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'picture'), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, picture);
    return program;
  }

  private compile(code: string) {
    const { gl } = this;
    const program = gl.createProgram();
    [[gl.VERTEX_SHADER, VERTEX_SHADER] as const, [gl.FRAGMENT_SHADER, code] as const].forEach(
      ([type, text]) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
          throw new Error(`Effect: ${gl.getShaderInfoLog(shader)}`);
        }
        gl.attachShader(program, shader);
      },
    );
    gl.bindAttribLocation(program, 0, 'corner');
    gl.linkProgram(program);
    return program;
  }

  private createTexture(kind: number = this.gl.TEXTURE_2D) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(kind, texture);
    gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R].forEach(name =>
      gl.texParameteri(kind, name, gl.CLAMP_TO_EDGE),
    );
    return texture;
  }

  private upload(source: TSource) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.input);
    const [format, type] = [gl.RGBA, gl.UNSIGNED_BYTE];
    if ('data' in source && source.data instanceof Uint8Array) {
      const { width, height, data } = source;
      gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, format, type, data);
      return { width, height };
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, format, format, type, source as TexImageSource);
    const { width, height } = source as HTMLCanvasElement;
    return { width, height };
  }

  private getTarget(index: number, width: number, height: number) {
    const { gl } = this;
    const old = this.targets[index];
    if (old?.width === width && old.height === height) return old;
    if (old) {
      gl.deleteTexture(old.texture);
      gl.deleteFramebuffer(old.frame);
    }
    const texture = this.createTexture();
    gl.texImage2D(
      ...([gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null] as const),
    );
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    this.targets[index] = { texture, frame, width, height };
    return this.targets[index];
  }

  private getWipe(name: TWipe) {
    if (!this.tables.has(name)) {
      const values = Float32Array.from(readWipe(name), value => value / 65535);
      const { gl } = this;
      const texture = this.createTexture();
      const [width, height] = [WIPE_WIDTH, WIPE_HEIGHT];
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, width, height, 0, gl.RED, gl.FLOAT, values);
      this.tables.set(name, texture);
    }
    return this.tables.get(name);
  }

  private getTable(name: string) {
    if (!this.tables.has(name)) {
      const file = getSharedResource(path.join('video-editor', 'luts', `${name}.cube`));
      const { size, values } = readCube(fs.readFileSync(file, 'utf8'));
      const { gl } = this;
      const texture = this.createTexture(gl.TEXTURE_3D);
      gl.texImage3D(
        ...([gl.TEXTURE_3D, 0, gl.RGB16F, size, size, size, 0, gl.RGB, gl.FLOAT, values] as const),
      );
      this.tables.set(name, texture);
    }
    return this.tables.get(name);
  }
}

/** Gray pictures, dark parts change first */
export function readWipe(name: TWipe) {
  const file = getSharedResource(path.join('video-editor', 'wipes', `${name}.gz`));
  return new Uint16Array(new Uint8Array(zlib.gunzipSync(fs.readFileSync(file))).buffer);
}

/** Reads a table of colors, red changes fastest */
export function readCube(text: string) {
  const size = Number(/LUT_3D_SIZE\s+(\d+)/.exec(text)?.[1]);
  const numbers = text
    .split('\n')
    .filter(line => /^\s*[-\d.]/.test(line))
    .flatMap(line => line.trim().split(/\s+/).map(Number));
  if (numbers.length !== size ** 3 * 3) throw new Error('This is not a table of colors');
  return { size, values: Float32Array.from(numbers) };
}
