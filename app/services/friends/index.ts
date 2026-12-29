import * as remote from '@electron/remote';
import { ObjectSchema } from 'realm';
import { GuestCamService, NotificationsService, VortexdqAccountService } from 'app-services';
import { JsonrpcService } from 'services/api/jsonrpc';
import { Inject, Service } from 'services/core';
import { $t } from 'services/i18n';
import { ENotificationType } from 'services/notifications';
import { RealmObject } from 'services/realm';
import { vortexdqApi, VortexdqApiError, VORTEXDQ_SITE } from 'util/vortexdq-api';

const POLL_INTERVAL = 15 * 1000;
const STORAGE = 'VortexdqStudioFriends';
const INVITE_PREFIX = `${VORTEXDQ_SITE}/studio/join#`;

export interface IFriend {
  id: string;
  name: string;
  online: boolean;
}

interface INote {
  id: string;
  /** invite: a friend wants me in their show. ask: a friend wants to be in mine. */
  kind: 'invite' | 'ask';
  url: string;
  from: string;
  name: string;
}

interface IFriendsAnswer {
  code: string;
  friends: IFriend[];
  incoming: { id: string; name: string }[];
  outgoing: { id: string; name: string }[];
  notes: INote[];
}

interface ISavedFriends {
  code: string;
  friends: { id: string; name: string }[];
}

class FriendInfo extends RealmObject {
  static schema: ObjectSchema = {
    name: 'FriendInfo',
    embedded: true,
    properties: {
      id: 'string',
      name: 'string',
      online: { type: 'bool', default: false },
      /** What this friend is waiting for: '', 'invite' or 'ask' */
      note: { type: 'string', default: '' },
    },
  };
}

FriendInfo.register();

class FriendsServiceState extends RealmObject {
  /** What friends type in to add this user */
  code: string;
  reachable: boolean;
  friends: (IFriend & { note: string })[];
  incoming: { id: string; name: string }[];
  outgoing: { id: string; name: string }[];

  static schema: ObjectSchema = {
    name: 'FriendsServiceState',
    properties: {
      code: { type: 'string', default: '' },
      reachable: { type: 'bool', default: true },
      friends: { type: 'list', objectType: 'FriendInfo', default: [] as FriendInfo[] },
      incoming: { type: 'list', objectType: 'FriendInfo', default: [] as FriendInfo[] },
      outgoing: { type: 'list', objectType: 'FriendInfo', default: [] as FriendInfo[] },
    },
  };
}

FriendsServiceState.register();

/**
 * Friends of the VortexDQ account, who can be brought into a show without sending a link by hand.
 * The server part is in `server/friends`.
 */
export class FriendsService extends Service {
  @Inject() private vortexdqAccountService: VortexdqAccountService;
  @Inject() private guestCamService: GuestCamService;
  @Inject() private notificationsService: NotificationsService;
  @Inject() private jsonrpcService: JsonrpcService;

  state = FriendsServiceState.inject();

  private timer = 0;
  private notes: INote[] = [];
  /** Notes and requests that were already announced */
  private announced = new Set<string>();
  /** Goes up when the account changes, so a late answer for the old one is dropped */
  private session = 0;

  start() {
    this.vortexdqAccountService.signedIn.subscribe(() => this.restart());
    this.vortexdqAccountService.signedOut.subscribe(() => this.forget());
    if (this.vortexdqAccountService.state.signedIn) {
      this.showSaved();
      this.restart();
    }
  }

  /* Each of these returns what went wrong, or nothing. Errors lose their text between windows. */

  add(code: string) {
    return this.attempt(() => this.call('friends/request', { code }));
  }

  answer(id: string, accept: boolean) {
    return this.attempt(() => this.call('friends/answer', { id, accept }));
  }

  accept(id: string) {
    return this.answer(id, true);
  }

  remove(id: string) {
    return this.attempt(() => this.call('friends/remove', { id }));
  }

  /** Sends a friend a link into this show. They come in without the host letting them in again. */
  invite(id: string) {
    return this.attempt(async () => {
      const url = await this.guestCamService.createInvite(true);
      await this.send('friends/invite', { id, url });
      this.dropNote(id, 'ask');
    });
  }

  askToJoin(id: string) {
    return this.attempt(() => this.send('friends/ask', { id }));
  }

  /** Opens the show a friend sent an invite for, in the browser */
  join(id: string) {
    return this.attempt(async () => {
      const note = this.notes.find(item => item.from === id && item.kind === 'invite');
      // The address comes from a server: only ever open our own page with it
      if (!note?.url.startsWith(INVITE_PREFIX)) return;
      await remote.shell.openExternal(note.url);
      this.dropNote(id, 'invite');
    });
  }

  private async attempt(action: () => Promise<unknown>): Promise<string> {
    try {
      await action();
      return '';
    } catch (e: unknown) {
      console.error('[Friends] That did not work', e);
      return e instanceof VortexdqApiError && e.code
        ? e.message
        : $t('That did not work. Check your internet connection and try again.');
    }
  }

  private restart() {
    this.stop();
    const { session } = this;
    const poll = async () => {
      try {
        await this.call('friends');
      } catch (e: unknown) {
        if (this.session === session && this.state.reachable) {
          console.warn('[Friends] Could not be reached', e);
          // Friends who can't be seen should not look online
          this.setState({
            reachable: false,
            friends: this.state.friends.map(({ id, name }) => ({
              id,
              name,
              online: false,
              note: '',
            })),
          });
        }
      }
      if (this.session === session) this.timer = window.setTimeout(poll, POLL_INTERVAL);
    };
    poll();
  }

  private stop() {
    this.session += 1;
    window.clearTimeout(this.timer);
    this.notes = [];
    this.announced.clear();
  }

  private forget() {
    this.stop();
    localStorage.removeItem(STORAGE);
    this.setState({ code: '', reachable: true, friends: [], incoming: [], outgoing: [] });
  }

  /** The friends from last time, so the list is there before the server answered, or without it */
  private showSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE)) as ISavedFriends;
      if (!saved) return;
      this.setState({
        code: saved.code,
        friends: saved.friends.map(({ id, name }) => ({ id, name, online: false, note: '' })),
      });
    } catch (e: unknown) {
      // The server has them as well
    }
  }

  private async send<T>(path: string, json?: object): Promise<T> {
    return vortexdqApi<T>(path, {
      json,
      token: await this.vortexdqAccountService.getAccessToken(),
    });
  }

  private async call(path: string, json?: object) {
    const { session } = this;
    const answer = await this.send<IFriendsAnswer>(path, json);
    if (this.session === session) this.show(answer);
  }

  private show(answer: IFriendsAnswer) {
    this.notes = answer.notes;
    const saved: ISavedFriends = {
      code: answer.code,
      friends: answer.friends.map(({ id, name }) => ({ id, name })),
    };
    localStorage.setItem(STORAGE, JSON.stringify(saved));
    this.setState({
      code: answer.code,
      reachable: true,
      incoming: answer.incoming,
      outgoing: answer.outgoing,
      friends: answer.friends.map(({ id, name, online }) => ({
        id,
        name,
        online,
        note: this.noteOf(id),
      })),
    });

    answer.notes.forEach(note =>
      this.announce(
        note.id,
        note.kind === 'invite'
          ? $t('%{name} invites you to their show. Click to join.', { name: note.name })
          : $t('%{name} wants to join your show. Click to let them in.', { name: note.name }),
        note.kind === 'invite' ? 'join' : 'invite',
        note.from,
      ),
    );
    answer.incoming.forEach(person =>
      this.announce(
        `request-${person.id}`,
        $t('%{name} wants to be friends. Click to accept.', { name: person.name }),
        'accept',
        person.id,
      ),
    );
  }

  private announce(key: string, message: string, method: string, id: string) {
    if (this.announced.has(key)) return;
    this.announced.add(key);
    this.notificationsService.push({
      message,
      type: ENotificationType.SUCCESS,
      lifeTime: 60 * 1000,
      action: this.jsonrpcService.createRequest(Service.getResourceId(this), method, id),
    });
  }

  private noteOf(id: string) {
    const notes = this.notes.filter(note => note.from === id);
    return (notes.find(note => note.kind === 'invite') ?? notes[0])?.kind ?? '';
  }

  private dropNote(id: string, kind: INote['kind']) {
    this.notes = this.notes.filter(note => note.from !== id || note.kind !== kind);
    this.setState({
      friends: this.state.friends.map(friend => ({
        id: friend.id,
        name: friend.name,
        online: friend.online,
        note: friend.id === id ? this.noteOf(id) : friend.note,
      })),
    });
  }

  private setState(patch: Partial<FriendsServiceState>) {
    this.state.db.write(() => Object.assign(this.state, patch));
  }
}
