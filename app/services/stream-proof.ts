import { ipcRenderer } from 'electron';
import { ObjectSchema } from 'realm';
import { Service } from 'services/core';
import { RealmObject } from 'services/realm';

class StreamProofState extends RealmObject {
  enabled: boolean;

  static schema: ObjectSchema = {
    name: 'StreamProofState',
    properties: { enabled: { type: 'bool', default: false } },
  };
}

StreamProofState.register();

/**
 * Hides Studio's own windows from screen shares, recordings and other programs that copy the
 * screen. The user still sees them. The main process does the work and remembers the setting, see
 * `app/util/stream-proof.js`.
 */
export class StreamProofService extends Service {
  state = StreamProofState.inject();

  /** Called once, when Studio starts */
  start() {
    this.show(ipcRenderer.sendSync('stream-proof-get') as boolean);
  }

  async setEnabled(enabled: boolean) {
    this.show((await ipcRenderer.invoke('stream-proof-set', enabled)) as boolean);
  }

  private show(enabled: boolean) {
    this.state.db.write(() => {
      this.state.enabled = enabled;
    });
  }
}
