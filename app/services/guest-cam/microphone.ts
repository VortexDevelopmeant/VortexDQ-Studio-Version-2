import { VORTEXDQ_SITE, vortexdqRequest } from 'util/vortexdq-api';

const ICE_TIMEOUT = 2500;
const RETRY_DELAY = 3000;

/**
 * Sends the host's microphone to the media server, so guests can hear the host.
 * Keeps trying until `stop` is called.
 */
export class HostMicrophone {
  private track: MediaStreamTrack | null = null;
  private connection: RTCPeerConnection | null = null;
  private sessionUrl = '';
  private retryTimer = 0;
  private stopped = false;

  constructor(readonly stream: string, private token: string, private deviceId = '') {}

  /** Rejects if the microphone cannot be opened. Connection problems are retried instead. */
  async start() {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        ...(this.deviceId ? { deviceId: { exact: this.deviceId } } : {}),
      },
    });
    this.track = media.getAudioTracks()[0];
    if (this.stopped) {
      this.track.stop();
      return;
    }
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.retryTimer);
    this.disconnect();
    this.track?.stop();
    this.track = null;
  }

  private async connect() {
    if (this.stopped) return;

    const connection = new RTCPeerConnection();
    this.connection = connection;
    connection.onconnectionstatechange = () => {
      if (['failed', 'disconnected'].includes(connection.connectionState)) this.retry(connection);
    };

    try {
      connection.addTransceiver(this.track, { direction: 'sendonly' });
      await connection.setLocalDescription(await connection.createOffer());
      await this.waitForCandidates(connection);

      const response = await vortexdqRequest(`${VORTEXDQ_SITE}/studio/rtc/${this.stream}/whip`, {
        method: 'POST',
        token: this.token,
        body: connection.localDescription.sdp,
        contentType: 'application/sdp',
      });
      if (response.status !== 201) throw new Error(`Media server answered ${response.status}`);

      const sessionUrl = new URL(response.headers.location, VORTEXDQ_SITE).href;
      if (this.connection !== connection) {
        this.endSession(sessionUrl);
        return;
      }
      this.sessionUrl = sessionUrl;
      await connection.setRemoteDescription({ type: 'answer', sdp: response.text });
    } catch (e: unknown) {
      console.warn('[Guests] Could not send the microphone, trying again', e);
      this.retry(connection);
    }
  }

  private retry(connection: RTCPeerConnection) {
    if (this.stopped || this.connection !== connection) return;
    this.disconnect();
    this.retryTimer = window.setTimeout(() => this.connect(), RETRY_DELAY);
  }

  private disconnect() {
    this.connection?.close();
    this.connection = null;
    if (this.sessionUrl) this.endSession(this.sessionUrl);
    this.sessionUrl = '';
  }

  private endSession(url: string) {
    vortexdqRequest(url, { method: 'DELETE', token: this.token }).catch((): void => undefined);
  }

  private waitForCandidates(connection: RTCPeerConnection) {
    return new Promise<void>(resolve => {
      if (connection.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      window.setTimeout(resolve, ICE_TIMEOUT);
      connection.addEventListener('icegatheringstatechange', () => {
        if (connection.iceGatheringState === 'complete') resolve();
      });
    });
  }
}
