import crypto from 'crypto';
import uuid from 'uuid/v4';
import { Inject, mutation, StatefulService } from 'services/core';
import { $t } from 'services/i18n';
import { requestJson } from 'services/platform-auth/request';
import { StreamAlertsService } from 'services/stream-alerts';
import { EStreamingState, StreamingService } from 'services/streaming';
import { WindowsService } from 'services/windows';
import { ChatSender } from './chat-sender';
import {
  cleanCommandName,
  fillReply,
  findSpam,
  IChatMessage,
  ISpamSettings,
  IViewer,
  parseCommand,
  placeOf,
  ranking,
  TChatPlatform,
  textOf,
  TSpamReason,
  viewerKey,
  youtubeId,
} from './rules';

const SETTINGS_STORAGE = 'VortexdqStudioChatTools';
const VIEWERS_STORAGE = 'VortexdqStudioViewers';
const MAX_VIEWERS = 4000;
const MAX_SONGS = 50;
const SHOW_DELAY = 2 * 1000;
const SAVE_DELAY = 20 * 1000;
/** Seconds before the same command is answered again */
const COMMAND_PAUSE = 5;
/** Writing more often than this gives no more points */
const POINT_PAUSE = 10 * 1000;
const SPAM_MEMORY = 30 * 1000;
const STRIKE_MEMORY = 10 * 60 * 1000;
/** A timer waits until people wrote this much, so it does not talk to itself */
const TIMER_MESSAGES = 3;
/** Names that belong to the other tools */
const BUILT_IN = ['commands', 'points', 'top', 'sr', 'song', 'skip'];

export interface IChatCommand {
  id: string;
  name: string;
  /** Can hold {name}, {count} and {text} */
  reply: string;
  count: number;
}

export interface IChatTimer {
  id: string;
  text: string;
  minutes: number;
  enabled: boolean;
}

export interface IChatToolsSettings {
  commandsEnabled: boolean;
  commands: IChatCommand[];
  timers: IChatTimer[];
  spam: ISpamSettings;
  pointsEnabled: boolean;
  pointsPerMessage: number;
  /** Whether the chat on the stream has the top chatters above it */
  topOnStream: boolean;
  songsEnabled: boolean;
  songMinutes: number;
  songsPerViewer: number;
}

export interface ISong {
  id: string;
  video: string;
  title: string;
  by: string;
  byKey: string;
}

export interface IRemoved {
  id: string;
  platform: TChatPlatform;
  name: string;
  text: string;
  reason: TSpamReason;
}

interface IChatToolsState {
  settings: IChatToolsSettings;
  /** Most messages in this stream. Stays after the stream. */
  streamTop: IViewer[];
  /** Most points ever */
  allTop: IViewer[];
  viewers: number;
  removed: IRemoved[];
  songs: ISong[];
  giveaway: { open: boolean; keyword: string; entries: number; winner: string };
  countdownUntil: number;
  problems: { platform: TChatPlatform; what: 'write' | 'remove' | 'limit' }[];
}

const DEFAULTS: IChatToolsSettings = {
  commandsEnabled: true,
  commands: [],
  timers: [],
  spam: {
    enabled: false,
    links: true,
    allowedLinks: 'youtube.com, youtu.be, kick.com, twitch.tv',
    words: '',
    caps: true,
    repeats: true,
    symbols: true,
    timeout: false,
  },
  pointsEnabled: false,
  pointsPerMessage: 10,
  topOnStream: true,
  songsEnabled: false,
  songMinutes: 6,
  songsPerViewer: 2,
};

/**
 * Commands, timers, a spam filter, giveaways, points and song requests for the chat of all
 * platforms together. Studio does it all itself, as the streamer's own account, so it works while
 * Studio is open. The rules are in `rules.ts`, what talks to the platforms in `chat-sender.ts`.
 */
export class ChatToolsService extends StatefulService<IChatToolsState> {
  @Inject() private streamAlertsService: StreamAlertsService;
  @Inject() private streamingService: StreamingService;
  @Inject() private windowsService: WindowsService;

  static initialState: IChatToolsState = {
    settings: DEFAULTS,
    streamTop: [],
    allTop: [],
    viewers: 0,
    removed: [],
    songs: [],
    giveaway: { open: false, keyword: '', entries: 0, winner: '' },
    countdownUntil: 0,
    problems: [],
  };

  private sender = new ChatSender(
    () => this.streamAlertsService.channels,
    (platform, what) => {
      const known = this.state.problems;
      if (known.some(item => item.platform === platform && item.what === what)) return;
      this.PATCH({ problems: [...known, { platform, what }] });
    },
  );

  private allViewers = new Map<string, IViewer>();
  private streamViewers = new Map<string, IViewer>();
  private lastPoint = new Map<string, number>();
  private lastCommand = new Map<string, number>();
  private recent = new Map<string, { text: string; at: number }[]>();
  private strikes = new Map<string, number[]>();
  private entries = new Map<string, string>();
  private timerRuns = new Map<string, { at: number; messages: number }>();
  private messageCount = 0;
  private isLive = false;
  private showTimer = 0;
  private saveTimer = 0;

  /** Called once, when Studio starts */
  start() {
    this.load();
    this.streamAlertsService.chatFilter = message => this.read(message);
    this.streamAlertsService.songEnded.subscribe(id => this.removeSong(id));
    this.streamingService.streamingStatusChange.subscribe(status => this.follow(status));
    window.setInterval(() => this.runTimers(), 10 * 1000);
    this.showEverything();
  }

  showWindow() {
    this.windowsService.showWindow({
      componentName: 'ChatTools',
      title: $t('Chat Tools'),
      size: { width: 850, height: 720 },
    });
  }

  /* ---------- settings ---------- */

  updateSettings(patch: Partial<IChatToolsSettings>) {
    const settings = { ...this.state.settings, ...patch };
    this.PATCH({ settings });
    localStorage.setItem(SETTINGS_STORAGE, JSON.stringify(settings));
    if (patch.songsEnabled === false) this.PATCH({ songs: [] });
    this.showEverything();
  }

  updateSpam(patch: Partial<ISpamSettings>) {
    this.updateSettings({ spam: { ...this.state.settings.spam, ...patch } });
  }

  addCommand(name: string, reply: string) {
    const clean = cleanCommandName(name);
    const { commands } = this.state.settings;
    if (!clean || !reply.trim() || BUILT_IN.includes(clean)) return false;
    const old = commands.find(command => command.name === clean);
    const command = {
      reply: reply.trim(),
      name: clean,
      id: old?.id ?? uuid(),
      count: old?.count ?? 0,
    };
    this.updateSettings({ commands: [...commands.filter(other => other !== old), command] });
    return true;
  }

  removeCommand(id: string) {
    const commands = this.state.settings.commands.filter(command => command.id !== id);
    this.updateSettings({ commands });
  }

  addTimer(text: string, minutes: number) {
    if (!text.trim()) return;
    const timer = { minutes, text: text.trim(), id: uuid(), enabled: true };
    this.updateSettings({ timers: [...this.state.settings.timers, timer] });
  }

  updateTimer(id: string, patch: Partial<IChatTimer>) {
    this.updateSettings({
      timers: this.state.settings.timers.map(timer =>
        timer.id === id ? { ...timer, ...patch } : timer,
      ),
    });
  }

  removeTimer(id: string) {
    this.updateSettings({ timers: this.state.settings.timers.filter(timer => timer.id !== id) });
  }

  clearProblems() {
    this.PATCH({ problems: [] });
  }

  /* ---------- reading the chat ---------- */

  /** @returns whether the message may be shown on the stream */
  private read(message: IChatMessage): boolean {
    const text = textOf(message);
    const { settings } = this.state;
    if (message.role === '') {
      const reason = findSpam(message, settings.spam, this.remember(message, text));
      if (reason) {
        this.removeSpam(message, text, reason);
        return false;
      }
    }
    // What was written before Studio looked has been answered and counted, or is too late
    if (message.old || this.sender.isOwn(text)) return true;

    this.messageCount += 1;
    if (settings.pointsEnabled && message.role !== 'streamer') this.count(message);
    this.enter(message, text);
    const command = parseCommand(text);
    if (command) this.runCommand(message, command.name, command.rest);
    return true;
  }

  private remember(message: IChatMessage, text: string) {
    const key = viewerKey(message);
    const now = Date.now();
    const before = (this.recent.get(key) ?? []).filter(item => item.at > now - SPAM_MEMORY);
    if (this.recent.size > MAX_VIEWERS) this.recent.clear();
    this.recent.set(key, [...before, { text, at: now }].slice(-10));
    return before.map(item => item.text);
  }

  private removeSpam(message: IChatMessage, text: string, reason: TSpamReason) {
    const { id, platform, name } = message;
    this.PATCH({
      removed: [
        { id, platform, name, reason, text: text.slice(0, 200) },
        ...this.state.removed,
      ].slice(0, 30),
    });
    if (message.old) return;

    const key = viewerKey(message);
    const now = Date.now();
    const strikes = (this.strikes.get(key) ?? []).filter(at => at > now - STRIKE_MEMORY);
    strikes.push(now);
    this.strikes.set(key, strikes);
    this.sender.remove(message);
    if (this.state.settings.spam.timeout && strikes.length >= 3) {
      this.strikes.delete(key);
      this.sender.timeOut(message);
    }
  }

  /* ---------- commands ---------- */

  private runCommand(message: IChatMessage, name: string, rest: string) {
    const { settings } = this.state;
    const viewer = this.allViewers.get(viewerKey(message));
    const reply = (text: string) => this.sender.send(message.platform, text);

    if (name === 'sr' && settings.songsEnabled) return this.requestSong(message, rest);
    if (name === 'skip' && settings.songsEnabled && message.role) {
      if (this.state.songs.length) this.removeSong(this.state.songs[0].id);
      return;
    }
    // Everyone has their own points, so these wait per person
    const isPersonal = name === 'points' && settings.pointsEnabled;
    const slot = isPersonal ? `points ${viewerKey(message)}` : `${message.platform} ${name}`;
    if (Date.now() - (this.lastCommand.get(slot) ?? 0) < COMMAND_PAUSE * 1000) return;
    const answer = this.answerTo(message, viewer, name, rest);
    if (!answer) return;
    if (this.lastCommand.size > MAX_VIEWERS) this.lastCommand.clear();
    this.lastCommand.set(slot, Date.now());
    reply(answer);
  }

  private answerTo(message: IChatMessage, viewer: IViewer | undefined, name: string, rest: string) {
    const { settings, songs } = this.state;
    if (settings.pointsEnabled && name === 'points') {
      const place = placeOf(this.allViewers.values(), viewerKey(message));
      return $t('%{name} has %{points} points and is number %{place}', {
        name: message.name,
        points: viewer?.points ?? 0,
        place: place || this.allViewers.size + 1,
      });
    }
    if (settings.pointsEnabled && name === 'top') {
      const top = ranking(this.allViewers.values(), 'points', 5);
      return top.map((item, i) => `${i + 1}. ${item.name} (${item.points})`).join('  ');
    }
    if (settings.songsEnabled && name === 'song') {
      return songs.length ? songs[0].title : $t('No song is playing');
    }
    if (!settings.commandsEnabled) return '';
    if (name === 'commands') {
      const names = [
        ...settings.commands.map(command => command.name),
        ...(settings.pointsEnabled ? ['points', 'top'] : []),
        ...(settings.songsEnabled ? ['sr', 'song'] : []),
      ];
      // Without the exclamation mark in front, this would be a command itself
      return names.length ? `${$t('Commands')}: ${names.map(item => `!${item}`).join(' ')}` : '';
    }
    const command = settings.commands.find(item => item.name === name);
    if (!command) return '';
    const count = command.count + 1;
    this.updateSettings({
      commands: settings.commands.map(item => (item === command ? { ...item, count } : item)),
    });
    return fillReply(command.reply, { count, name: message.name, text: rest });
  }

  /* ---------- timers ---------- */

  private runTimers() {
    if (!this.isLive) return;
    const now = Date.now();
    this.state.settings.timers
      .filter(timer => timer.enabled)
      .forEach(timer => {
        const last = this.timerRuns.get(timer.id);
        if (!last) {
          this.timerRuns.set(timer.id, { at: now, messages: this.messageCount });
          return;
        }
        if (now - last.at < timer.minutes * 60 * 1000) return;
        if (this.messageCount - last.messages < TIMER_MESSAGES) return;
        this.timerRuns.set(timer.id, { at: now, messages: this.messageCount });
        this.sender.platforms.forEach(platform => this.sender.send(platform, timer.text));
      });
  }

  startCountdown(title: string, minutes: number) {
    const countdownUntil = Date.now() + minutes * 60 * 1000;
    this.PATCH({ countdownUntil });
    this.streamAlertsService.showWidget('countdown', { title, until: countdownUntil });
  }

  stopCountdown() {
    this.PATCH({ countdownUntil: 0 });
    this.streamAlertsService.showWidget('countdown', { title: '', until: 0 });
  }

  /* ---------- points and rankings ---------- */

  private count(message: IChatMessage) {
    const { platform, name } = message;
    const key = viewerKey(message);
    const now = Date.now();
    const isNew = now - (this.lastPoint.get(key) ?? 0) >= POINT_PAUSE;
    const points = isNew ? this.state.settings.pointsPerMessage : 0;
    if (isNew) this.lastPoint.set(key, now);

    [this.allViewers, this.streamViewers].forEach(viewers => {
      const old = viewers.get(key);
      viewers.set(key, {
        key,
        platform,
        name,
        messages: (old?.messages ?? 0) + 1,
        points: (old?.points ?? 0) + points,
      });
    });
    // Once every few seconds is enough, also when hundreds write at once
    this.showTimer = this.showTimer || window.setTimeout(() => this.showRanking(), SHOW_DELAY);
    this.saveTimer = this.saveTimer || window.setTimeout(() => this.saveViewers(), SAVE_DELAY);
  }

  setPoints(key: string, points: number) {
    const viewer = this.allViewers.get(key);
    if (!viewer) return;
    this.allViewers.set(key, { ...viewer, points: Math.max(0, Math.round(points) || 0) });
    this.saveViewers();
    this.showRanking();
  }

  resetViewers() {
    this.allViewers.clear();
    this.streamViewers.clear();
    this.saveViewers();
    this.showRanking();
  }

  private showRanking() {
    window.clearTimeout(this.showTimer);
    this.showTimer = 0;
    const { pointsEnabled, topOnStream } = this.state.settings;
    this.PATCH({
      streamTop: ranking(this.streamViewers.values(), 'messages', 10),
      allTop: ranking(this.allViewers.values(), 'points', 50),
      viewers: this.allViewers.size,
    });
    const viewers = pointsEnabled ? this.state.streamTop : [];
    const show = (list: IViewer[]) =>
      list.map(({ name, platform, messages }) => ({ name, platform, messages }));
    this.streamAlertsService.showWidget('top', {
      title: $t('Top chatters'),
      viewers: show(viewers.slice(0, 5)),
    });
    this.streamAlertsService.showWidget('chat', {
      viewers: topOnStream ? show(viewers.slice(0, 3)) : [],
    });
  }

  private saveViewers() {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    if (this.allViewers.size > MAX_VIEWERS) {
      const kept = [...this.allViewers.values()].sort((a, b) => b.points - a.points);
      this.allViewers = new Map(
        kept.slice(0, MAX_VIEWERS * 0.9).map(viewer => [viewer.key, viewer]),
      );
    }
    localStorage.setItem(VIEWERS_STORAGE, JSON.stringify([...this.allViewers.values()]));
  }

  /* ---------- giveaways ---------- */

  startGiveaway(keyword: string) {
    const word = keyword.trim().slice(0, 40);
    if (!word) return;
    this.entries.clear();
    this.setGiveaway({ open: true, keyword: word, entries: 0, winner: '' });
    this.tellAll($t('A giveaway has started! Write %{keyword} to join.', { keyword: word }));
  }

  private enter(message: IChatMessage, text: string) {
    const { open, keyword } = this.state.giveaway;
    if (!open || message.role === 'streamer') return;
    if (text.toLowerCase() !== keyword.toLowerCase()) return;
    const key = viewerKey(message);
    if (this.entries.has(key)) return;
    this.entries.set(key, message.name);
    this.setGiveaway({ entries: this.entries.size });
  }

  /** Drawing again picks someone else */
  drawWinner() {
    if (!this.entries.size) return;
    const [key, winner] = [...this.entries][crypto.randomInt(this.entries.size)];
    this.entries.delete(key);
    this.setGiveaway({ winner, open: false });
    this.tellAll($t('%{name} won the giveaway!', { name: winner }));
  }

  closeGiveaway() {
    this.entries.clear();
    this.setGiveaway({ open: false, keyword: '', entries: 0, winner: '' });
  }

  private setGiveaway(patch: Partial<IChatToolsState['giveaway']>) {
    this.PATCH({ giveaway: { ...this.state.giveaway, ...patch } });
    this.showGiveaway();
  }

  private showGiveaway() {
    const { keyword, entries, winner } = this.state.giveaway;
    this.streamAlertsService.showWidget('giveaway', {
      winner,
      title: keyword && $t('Giveaway'),
      how: $t('Write %{keyword} in chat', { keyword }),
      count: $t('%{count} joined', { count: entries }),
      won: $t('won the giveaway!'),
    });
  }

  private tellAll(text: string) {
    this.sender.platforms.forEach(platform => this.sender.send(platform, text));
  }

  /* ---------- songs ---------- */

  private async requestSong(message: IChatMessage, text: string) {
    const { songsPerViewer } = this.state.settings;
    const reply = (answer: string) => this.sender.send(message.platform, answer);
    const byKey = viewerKey(message);
    const mine = () => this.state.songs.filter(song => song.byKey === byKey).length;
    const isFull = () => this.state.songs.length >= MAX_SONGS;
    const video = youtubeId(text);

    if (!video) return reply($t('%{name}, put a YouTube link behind !sr', { name: message.name }));
    if (isFull() || (message.role === '' && mine() >= songsPerViewer)) {
      return reply($t('%{name}, you have enough songs waiting', { name: message.name }));
    }
    if (this.state.songs.some(song => song.video === video)) return;

    let title = '';
    try {
      const link = encodeURIComponent(`https://www.youtube.com/watch?v=${video}`);
      const answer = await requestJson<{ title?: string }>(
        `https://www.youtube.com/oembed?format=json&url=${link}`,
        {},
      );
      title = String(answer.title ?? '').slice(0, 120);
    } catch (e: unknown) {
      // Private, deleted, or not allowed on other pages
    }
    const { name } = message;
    if (!title) return reply($t('%{name}, that video can not be played here', { name }));
    // Things can have changed while YouTube was asked
    const isDouble = this.state.songs.some(song => song.video === video);
    if (!this.state.settings.songsEnabled || isDouble || isFull()) return;
    if (message.role === '' && mine() >= songsPerViewer) return;

    this.PATCH({
      songs: [...this.state.songs, { video, title, byKey, id: uuid(), by: message.name }],
    });
    this.showSong();
    reply($t('Added: %{title}', { title }));
  }

  /** Also skips the song that is playing */
  removeSong(id: string) {
    this.PATCH({ songs: this.state.songs.filter(song => song.id !== id) });
    this.showSong();
  }

  private showSong() {
    const [song] = this.state.songs;
    this.streamAlertsService.showWidget('songs', {
      id: song?.id ?? '',
      video: song?.video ?? '',
      title: song?.title ?? '',
      by: song ? $t('Requested by %{name}', { name: song.by }) : '',
      seconds: this.state.settings.songMinutes * 60,
    });
  }

  /* ---------- the stream ---------- */

  private follow(status: EStreamingState) {
    // Reconnecting reports live again, for the same stream
    if (status === EStreamingState.Live && !this.isLive) {
      this.isLive = true;
      this.streamViewers.clear();
      this.timerRuns.clear();
      this.strikes.clear();
      this.sender.newStream();
      this.PATCH({ problems: [], removed: [] });
      this.showRanking();
    } else if (status === EStreamingState.Offline && this.isLive) {
      this.isLive = false;
      this.saveViewers();
    }
  }

  private showEverything() {
    this.showRanking();
    this.showGiveaway();
    this.showSong();
  }

  private load() {
    const read = (key: string) => {
      try {
        return JSON.parse(localStorage.getItem(key));
      } catch (e: unknown) {
        return null;
      }
    };
    const saved = read(SETTINGS_STORAGE) as Partial<IChatToolsSettings> | null;
    this.PATCH({
      settings: { ...DEFAULTS, ...saved, spam: { ...DEFAULTS.spam, ...saved?.spam } },
    });
    const viewers = read(VIEWERS_STORAGE);
    if (Array.isArray(viewers)) {
      viewers
        .filter((viewer: IViewer) => viewer?.key)
        .forEach((viewer: IViewer) => this.allViewers.set(viewer.key, viewer));
    }
  }

  @mutation()
  private PATCH(patch: Partial<IChatToolsState>) {
    Object.assign(this.state, patch);
  }
}
