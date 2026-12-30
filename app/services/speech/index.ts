import * as remote from '@electron/remote';
import { ChildProcess, spawn } from 'child_process';
import fs from 'fs-extra';
import net from 'net';
import os from 'os';
import path from 'path';
import { Service } from 'services/core';
import { getSharedResource } from 'util/get-shared-resource';
import { toWav } from './audio';
import { downloadChecked } from './download';
import { recognitionCode, studioCode } from './languages';
import { Translator } from './translator';

const MODELS_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
const MODELS = {
  fast: {
    file: 'ggml-base-q5_1.bin',
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  },
  good: {
    file: 'ggml-small-q5_1.bin',
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
};

export type TSpeechQuality = keyof typeof MODELS;

/** Who needs the speech recognition. It stops when nobody does. */
export type TSpeechUser = 'subtitles' | 'editor';

export interface ISpokenWord {
  text: string;
  /** Seconds */
  start: number;
  end: number;
}

interface IAnswer {
  text?: string;
  language?: string;
  segments?: {
    text: string;
    start: number;
    end: number;
    words?: { word: string; start: number; end: number }[];
  }[];
}

/**
 * Turns speech into text and translates it, on this computer: nothing that is said leaves it.
 * whisper.cpp recognises, and can translate into English. The translator of Firefox makes other
 * languages of that. Both programs come with the installer (`scripts/ci/get-speech.ps1`), what they
 * have learned is downloaded the first time it is needed.
 */
export class SpeechService extends Service {
  private server: { quality: TSpeechQuality; process: ChildProcess; port: number } | null = null;
  private starting: Promise<void> = Promise.resolve();
  private users = new Set<TSpeechUser>();
  private translators = new Map<string, Promise<Translator>>();

  private readonly programs = getSharedResource('speech');

  private get models() {
    return path.join(remote.app.getPath('userData'), 'speech');
  }

  /** What is loaded now, or null */
  get running(): TSpeechQuality | null {
    return this.server?.quality ?? null;
  }

  /**
   * Has to be done before `recognise`. Does nothing if it is running already. Whoever calls this also
   * has to call `stop`, even when this fails.
   */
  prepare(
    user: TSpeechUser,
    quality: TSpeechQuality,
    onProgress: (part: number) => void = () => {},
  ): Promise<void> {
    this.users.add(user);
    // One after the other: two servers would use twice the memory
    const start = this.starting.catch(() => {}).then(() => this.startServer(quality, onProgress));
    this.starting = start;
    return start;
  }

  prepareTranslation(language: string, onProgress: (part: number) => void = () => {}) {
    if (language === 'en') return Promise.resolve(null);
    if (!this.translators.has(language)) {
      const translator = new Translator(language);
      const started = translator
        .start(this.programs, path.join(this.models, 'languages'), onProgress)
        .then(() => translator);
      this.translators.set(language, started);
      started.catch(() => this.translators.delete(language));
    }
    return this.translators.get(language);
  }

  /**
   * @param samples one channel, 16000 per second
   * @param language what is spoken, or `auto`
   * @param english translate into English
   */
  async recognise(samples: Float32Array, language: string, english = false) {
    if (!this.server) throw new Error('Speech recognition is not running');
    const form = new FormData();
    form.append('file', new Blob([toWav(samples)], { type: 'audio/wav' }), 'speech.wav');
    form.append('response_format', 'verbose_json');
    form.append('language', recognitionCode(language));
    form.append('translate', String(english));
    form.append('temperature', '0');
    const response = await fetch(`http://127.0.0.1:${this.server.port}/inference`, {
      method: 'POST',
      body: form,
    });
    if (!response.ok) throw new Error(`Speech recognition answered ${response.status}`);
    const answer = (await response.json()) as IAnswer;
    const words = (answer.segments ?? []).flatMap(segment => segment.words ?? []);
    return {
      text: (answer.text ?? '').trim(),
      language: studioCode(answer.language ?? ''),
      segments: (answer.segments ?? []).map(
        ({ text, start, end }): ISpokenWord => ({ text, start, end }),
      ),
      words: words.map(({ word, start, end }): ISpokenWord => ({ start, end, text: word })),
    };
  }

  /** @param texts in English */
  async translate(texts: string[], language: string) {
    let translator = await this.prepareTranslation(language);
    if (translator && !translator.isRunning) {
      this.translators.delete(language);
      translator = await this.prepareTranslation(language);
    }
    return translator ? translator.translate(texts) : texts;
  }

  /** Gives back the memory, unless someone else still needs it */
  stop(user: TSpeechUser) {
    this.users.delete(user);
    if (this.users.size) return;
    this.server?.process.kill();
    this.server = null;
    this.translators.forEach(started =>
      started.then(translator => translator.stop()).catch(() => {}),
    );
    this.translators.clear();
  }

  private checkNeeded() {
    if (!this.users.size) throw new Error('Speech recognition is not needed any more');
  }

  private async startServer(quality: TSpeechQuality, onProgress: (part: number) => void) {
    if (this.server?.quality === quality && this.server.process.exitCode === null) return;
    const { file, sha256 } = MODELS[quality];
    const model = path.join(this.models, file);
    await downloadChecked(MODELS_URL + file, model, sha256, onProgress);
    this.checkNeeded();

    const program = path.join(this.programs, 'whisper-server.exe');
    if (!(await fs.pathExists(program))) throw new Error('Speech recognition is not installed');
    this.server?.process.kill();
    this.server = null;

    const port = await freePort();
    this.checkNeeded();
    // Leaves most of the processor to the game
    const threads = Math.max(2, Math.min(6, Math.floor(os.cpus().length / 3)));
    const child = spawn(
      program,
      [
        ...['-m', model, '-t', String(threads), '--host', '127.0.0.1', '--port', String(port)],
        ...['-l', 'auto', '-sns'],
      ],
      { windowsHide: true, stdio: 'ignore', cwd: this.programs },
    );
    let failure = '';
    child.on('error', e => (failure = e.message));
    child.on('exit', code => {
      failure = `It stopped (${code})`;
      if (this.server?.process === child) this.server = null;
    });
    window.addEventListener('beforeunload', () => child.kill());

    for (let tries = 0; tries < 60 && !failure; tries++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const isReady = await answers(port);
      // It is not in `server` yet, so `stop` could not reach it
      if (!this.users.size) break;
      if (!isReady) continue;
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch (e: unknown) {
        // Works the same, but the game may notice it
      }
      this.server = { quality, port, process: child };
      return;
    }
    child.kill();
    this.checkNeeded();
    throw new Error(`Speech recognition could not start. ${failure}`);
  }
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function answers(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
  });
}
