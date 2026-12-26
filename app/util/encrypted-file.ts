import fs from 'fs';
import * as remote from '@electron/remote';

// Available at runtime, but missing from the types of @electron/remote
const { safeStorage } = (remote as unknown) as { safeStorage: Electron.SafeStorage };

/**
 * Reads and writes JSON that only this user of this computer can read. It is encrypted with a key
 * the operating system keeps. If that is not available nothing is saved, and the user signs in
 * again next time.
 */
export function readEncryptedFile<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath))) as T;
  } catch (e: unknown) {
    console.warn('A saved sign-in could not be read, sign in again', e);
    return null;
  }
}

/** Passing null removes the file */
export function writeEncryptedFile(filePath: string, data: object | null) {
  try {
    if (!data) {
      fs.rmSync(filePath, { force: true });
    } else if (safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(filePath, safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600 });
    }
  } catch (e: unknown) {
    console.error('Could not save a sign-in', e);
  }
}
