import { Service } from './core/service';

const SITE = 'vortexdq.com';

/**
 * Hands out hostnames to the rest of the app, so they are kept in one place. Everything points
 * at vortexdq.com: the app must not send user data anywhere else.
 */
export class HostsService extends Service {
  get site() {
    return SITE;
  }

  /** Host of the account-linked platform, widget and alert API. */
  get api() {
    return SITE;
  }

  get overlays() {
    return SITE;
  }

  get media() {
    return SITE;
  }

  get io() {
    return `https://${SITE}`;
  }

  get cdn() {
    return `${SITE}/studio/assets`;
  }

  get platform() {
    return SITE;
  }

  get highlighterCdn() {
    return `${SITE}/studio/assets/highlighter`;
  }

  get streamAvatarApi() {
    return SITE;
  }
}

export class UrlService extends Service {
  get protocol() {
    return 'https://';
  }

  getApi(endpoint: string) {
    return `${this.protocol}${SITE}/api/v5/slobs/${endpoint}`;
  }

  get supportLink() {
    return `${this.protocol}${SITE}/support`;
  }
}
