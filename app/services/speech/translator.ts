import * as remote from '@electron/remote';
import type { UtilityProcess } from 'electron';
import fs from 'fs-extra';
import path from 'path';
import { downloadChecked, getJson } from './download';
import { IModelRecord, newestModel } from './languages';

const RECORDS =
  'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records';
const FILES = 'https://firefox-settings-attachments.cdn.mozilla.net/';

interface IWaiting {
  resolve(texts: string[]): void;
  reject(e: Error): void;
}

/** Translates English into one other language on this computer, with the models of Firefox */
export class Translator {
  private process: UtilityProcess | null = null;
  private waiting = new Map<number, IWaiting>();
  private lastId = 0;

  constructor(readonly language: string) {}

  /**
   * @param programs where `translate.js` is
   * @param models where languages are kept
   */
  async start(programs: string, models: string, onProgress: (part: number) => void) {
    const { model, lex, vocab, srcvocab, trgvocab } = await this.getFiles(models, onProgress);
    const vocabs = vocab ? [vocab] : [srcvocab, trgvocab];
    // Its types do not know this one yet
    const { utilityProcess } = remote.require('electron') as typeof import('electron');
    const child = utilityProcess.fork(path.join(programs, 'translate.js'), [], {
      stdio: 'ignore',
      serviceName: 'VortexDQ Translator',
    });
    this.process = child;

    await new Promise<void>((resolve, reject) => {
      const stopped = (message: string) => {
        this.process = null;
        reject(new Error(message));
        this.failAll(message);
      };
      child.on('exit', code => stopped(`The translator stopped (${code})`));
      child.on(
        'message',
        (answer: { ready?: boolean; id?: number; error?: string; texts?: string[] }) => {
          if (answer.ready) return resolve();
          const waiting = this.waiting.get(answer.id);
          if (!waiting) return reject(new Error(answer.error));
          this.waiting.delete(answer.id);
          if (answer.error) waiting.reject(new Error(answer.error));
          else waiting.resolve(answer.texts);
        },
      );
      window.addEventListener('beforeunload', () => child.kill());
      child.postMessage({ files: { model, lex, vocabs } });
    });
  }

  get isRunning() {
    return !!this.process;
  }

  translate(texts: string[]) {
    if (!this.process) return Promise.reject(new Error('The translator is not running'));
    this.lastId += 1;
    const id = this.lastId;
    return new Promise<string[]>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.process.postMessage({ id, texts });
    });
  }

  stop() {
    this.process?.kill();
    this.process = null;
  }

  private failAll(message: string) {
    this.waiting.forEach(({ reject }) => reject(new Error(message)));
    this.waiting.clear();
  }

  /** Files that were downloaded before are used without asking for newer ones */
  private async getFiles(models: string, onProgress: (part: number) => void) {
    const directory = path.join(models, this.language);
    const list = path.join(directory, 'files.json');
    const at = (names: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(names).map(([type, name]) => [type, path.join(directory, name)]),
      );
    if (await fs.pathExists(list)) {
      const files = at(await fs.readJson(list).catch(() => ({})));
      const found = await Promise.all(Object.values(files).map(file => fs.pathExists(file)));
      // Otherwise something was deleted, and is downloaded again
      if (found.length && found.every(Boolean)) return files;
    }

    const { data } = await getJson<{ data: IModelRecord[] }>(RECORDS);
    const records = newestModel(data, this.language);
    const total = records.reduce((sum, record) => sum + record.attachment.size, 0);
    const names: Record<string, string> = {};
    const done: Record<string, number> = {};
    await Promise.all(
      records.map(({ fileType, attachment }) => {
        names[fileType] = `${attachment.hash.slice(0, 16)}.${fileType}`;
        const file = path.join(directory, names[fileType]);
        return downloadChecked(FILES + attachment.location, file, attachment.hash, part => {
          done[fileType] = part * attachment.size;
          onProgress(Object.values(done).reduce((sum, size) => sum + size, 0) / total);
        });
      }),
    );
    await fs.writeJson(list, names);
    return at(names);
  }
}
