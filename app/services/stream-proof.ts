import { ipcRenderer } from 'electron';
import { ObjectSchema } from 'realm';
import { Inject, Service } from 'services/core';
import { RealmObject } from 'services/realm';
import { WindowsService } from 'services/windows';
import Utils from 'services/utils';

class StreamProofState extends RealmObject {
  enabled: boolean;

  static schema: ObjectSchema = {
    name: 'StreamProofState',
    properties: { enabled: { type: 'bool', default: false } },
  };
}

StreamProofState.register();

/** How long it takes until the video engine has taken its previews away, in milliseconds */
const PREVIEWS_GONE = 700;

/**
 * Hides Studio's own windows from screen shares, recordings and other programs that copy the
 * screen. The user still sees them. The main process does the work and remembers the setting, see
 * `app/util/stream-proof.js`.
 */
export class StreamProofService extends Service {
  @Inject() private windowsService: WindowsService;

  state = StreamProofState.inject();

  private switching = Promise.resolve();

  /** Called once, when Studio starts */
  start() {
    this.show(ipcRenderer.sendSync('stream-proof-get') as boolean);
  }

  setEnabled(enabled: boolean): Promise<void> {
    this.switching = this.switching.then(() => this.switchTo(enabled));
    return this.switching;
  }

  /**
   * A preview is a window of the video engine, inside a window of Studio. Windows does not change
   * a window that has a part of another program in it, so the previews go away for a moment.
   */
  private async switchTo(enabled: boolean) {
    if (enabled === this.state.enabled) return;
    const { state } = this.windowsService;
    const withPreview = Object.keys(state).filter(
      id => id !== 'worker' && !state[id].hideStyleBlockers,
    );
    withPreview.forEach(id => this.windowsService.updateStyleBlockers(id, true));
    try {
      await Utils.sleep(PREVIEWS_GONE);
      this.show((await ipcRenderer.invoke('stream-proof-set', enabled)) as boolean);
    } catch (e: unknown) {
      console.error('Stream Proof could not be changed', e);
    } finally {
      withPreview
        .filter(id => state[id])
        .forEach(id => this.windowsService.updateStyleBlockers(id, false));
    }
  }

  private show(enabled: boolean) {
    this.state.db.write(() => {
      this.state.enabled = enabled;
    });
  }
}
