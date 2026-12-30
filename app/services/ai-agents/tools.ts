import fs from 'fs';
import os from 'os';
import path from 'path';
import * as remote from '@electron/remote';
import { Inject } from 'services/core';
import { AudioService } from 'services/audio';
import { AutoDirectorService } from 'services/auto-director';
import { ExternalApiService } from 'services/api/external-api';
import { JsonrpcService } from 'services/api/jsonrpc';
import { GuestCamService } from 'services/guest-cam';
import { LiveCamerasService } from 'services/live-cameras';
import { PerformanceService } from 'services/performance';
import { Scene, SceneItem, ScenesService } from 'services/scenes';
import { VideoSettingsService } from 'services/settings-v2/video';
import { SourceFiltersService, TSourceFilterType } from 'services/source-filters';
import { Source, SourcesService, TSourceType } from 'services/sources';
import { StreamAlertsService } from 'services/stream-alerts';
import { StreamProofService } from 'services/stream-proof';
import { StreamingService } from 'services/streaming';
import { SubtitlesService } from 'services/subtitles';
import { VideoEditorService } from 'services/video-editor';
import { EFFECTS, JUMPS } from 'services/video-editor/effects';
import { TUNES } from 'services/video-editor/sound';
import * as obs from '../../../obs-api';
import type { ITool, IToolImage } from './protocol';

const SCENE = { type: 'string', description: 'Name or ID of the scene. Default: the active one' };
const SOURCE = { type: 'string', description: 'Name or ID of the source' };
const SETTINGS = {
  type: 'object',
  description: 'Settings to change. The others keep their value. See the settings it has first.',
};

/** Finds something by ID or name. Names can be used twice, IDs can not. */
function find<T>(items: T[], what: string, wanted: string, read: (item: T) => [string, string]): T {
  const found =
    items.find(item => read(item)[0] === wanted) ??
    items.find(item => read(item)[1].toLowerCase() === wanted.toLowerCase());
  if (found) return found;
  const names = items.map(item => read(item)[1]).join(', ');
  throw new Error(`There is no ${what} "${wanted}". There is: ${names || 'nothing yet'}`);
}

/** What an AI agent can do in Studio. Everything a person does with the mouse goes through here. */
export class AgentTools {
  @Inject() private scenesService: ScenesService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private sourceFiltersService: SourceFiltersService;
  @Inject() private audioService: AudioService;
  @Inject() private streamingService: StreamingService;
  @Inject() private performanceService: PerformanceService;
  @Inject() private guestCamService: GuestCamService;
  @Inject() private liveCamerasService: LiveCamerasService;
  @Inject() private autoDirectorService: AutoDirectorService;
  @Inject() private streamAlertsService: StreamAlertsService;
  @Inject() private streamProofService: StreamProofService;
  @Inject() private subtitlesService: SubtitlesService;
  @Inject() private videoEditorService: VideoEditorService;
  @Inject() private videoSettingsService: VideoSettingsService;
  @Inject() private externalApiService: ExternalApiService;

  readonly tools: ITool[] = [
    {
      name: 'get_status',
      description:
        'What is going on: live or not, recording, active scene, performance, guests, IRL and the auto director',
      readOnly: true,
      run: () => this.getStatus(),
    },
    {
      name: 'take_screenshot',
      description: 'Shows what viewers see right now',
      readOnly: true,
      run: () => this.takeScreenshot(),
    },

    /* ---------- scenes ---------- */
    {
      name: 'list_scenes',
      description: 'All scenes, with the sources in them from front to back',
      readOnly: true,
      run: () =>
        this.scenesService.views.scenes.map(scene => ({
          id: scene.id,
          name: scene.name,
          active: scene.id === this.scenesService.views.activeSceneId,
          sources: scene.getItems().map(item => this.describeItem(item)),
        })),
    },
    {
      name: 'switch_scene',
      description: 'Shows another scene. If the user is live, viewers see it at once.',
      args: { scene: SCENE },
      required: ['scene'],
      run: ({ scene }) => {
        this.scenesService.makeSceneActive(this.scene(scene).id);
      },
    },
    {
      name: 'create_scene',
      description: 'Creates an empty scene, without switching to it',
      args: { name: { type: 'string' } },
      required: ['name'],
      run: ({ name }) => {
        const scene = this.scenesService.createScene(this.scenesService.suggestName(name));
        return { id: scene.id, name: scene.name };
      },
    },
    {
      name: 'rename_scene',
      description: 'Renames a scene',
      args: { scene: SCENE, name: { type: 'string' } },
      required: ['scene', 'name'],
      run: ({ scene, name }) => {
        this.scene(scene).setName(name);
      },
    },
    {
      name: 'remove_scene',
      description: 'Deletes a scene. This can not be undone.',
      destructive: true,
      args: { scene: SCENE },
      required: ['scene'],
      run: ({ scene }) => {
        if (!this.scenesService.canRemoveScene()) throw new Error('The last scene has to stay');
        this.scenesService.removeScene(this.scene(scene).id);
      },
    },

    /* ---------- sources ---------- */
    {
      name: 'list_source_types',
      description: 'Kinds of sources that can be added, like a webcam, a window, text or a website',
      readOnly: true,
      run: () => this.sourcesService.getAvailableSourcesTypesList(),
    },
    {
      name: 'add_source',
      description:
        'Adds a source to a scene. Common: browser_source {url, width, height}, image_source {file}, text_gdiplus {text}, ffmpeg_source {local_file}, dshow_input (webcam), game_capture, monitor_capture',
      args: {
        type: { type: 'string' },
        name: { type: 'string' },
        settings: SETTINGS,
        scene: SCENE,
      },
      required: ['type', 'name'],
      run: ({ type, name, settings, scene }) => {
        if (!this.sourcesService.getAvailableSourcesTypes().includes(type)) {
          throw new Error(`There is no source type "${type}". Use list_source_types.`);
        }
        const itemId = this.scenesService.createAndAddSource(
          this.scene(scene).id,
          this.sourcesService.views.suggestName(name),
          type as TSourceType,
          settings ?? {},
        );
        return this.describeItem(this.scene(scene).getItem(itemId));
      },
    },
    {
      name: 'get_source',
      description: 'Settings and filters of a source, and the choices each setting has',
      readOnly: true,
      args: { source: SOURCE },
      required: ['source'],
      run: ({ source }) => {
        const found = this.source(source);
        return {
          id: found.sourceId,
          name: found.name,
          type: found.type,
          settings: found.getSettings(),
          form: found.getPropertiesFormData(),
          filters: this.sourceFiltersService.getFilters(found.sourceId),
        };
      },
    },
    {
      name: 'update_source',
      description: 'Changes the settings or the name of a source',
      args: { source: SOURCE, settings: SETTINGS, name: { type: 'string' } },
      required: ['source'],
      run: ({ source, settings, name }) => {
        const found = this.source(source);
        if (settings) found.updateSettings(settings);
        if (name) found.setName(name);
        return { name: this.source(found.sourceId).name, settings: found.getSettings() };
      },
    },
    {
      name: 'remove_source',
      description: 'Takes a source out of a scene',
      destructive: true,
      args: { source: SOURCE, scene: SCENE },
      required: ['source'],
      run: ({ source, scene }) => {
        this.item(source, scene).remove();
      },
    },
    {
      name: 'arrange_source',
      description:
        'Shows, hides, moves, resizes, turns, crops or reorders a source. Positions are pixels on the canvas from the top left, see get_status for its size.',
      args: {
        source: SOURCE,
        scene: SCENE,
        visible: { type: 'boolean' },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number', description: 'Keeps the shape unless height is given too' },
        height: { type: 'number' },
        rotation: { type: 'number', description: 'Degrees' },
        crop: { type: 'object', description: '{top, right, bottom, left} in pixels of the source' },
        fit: { type: 'string', enum: ['fit', 'stretch', 'center'] },
        layer: { type: 'string', enum: ['front', 'back'] },
      },
      required: ['source'],
      run: args => this.arrange(args),
    },

    /* ---------- filters ---------- */
    {
      name: 'list_filter_types',
      description:
        'Filters a source can get. vortexdq_background_removal, vortexdq_face_filter and vortexdq_camera_effects are for webcams and guests, vortexdq_voice changes a voice.',
      readOnly: true,
      args: { source: SOURCE },
      required: ['source'],
      run: ({ source }) =>
        this.sourceFiltersService.views
          .getTypesForSource(this.source(source).sourceId)
          .map(({ type, description }) => ({ type, description })),
    },
    {
      name: 'add_filter',
      description: 'Adds a filter to a source. Answers with its settings and their choices.',
      args: { source: SOURCE, type: { type: 'string' }, settings: SETTINGS },
      required: ['source', 'type'],
      run: ({ source, type, settings }) => {
        const { sourceId } = this.source(source);
        const types = this.sourceFiltersService.views.getTypesForSource(sourceId);
        const wanted = find(types, 'filter type', type, item => [item.type, item.description]);
        const name = this.sourceFiltersService.views.suggestName(sourceId, wanted.description);
        this.sourceFiltersService.add(sourceId, wanted.type as TSourceFilterType, name, settings);
        return { name, form: this.sourceFiltersService.getPropertiesFormData(sourceId, name) };
      },
    },
    {
      name: 'update_filter',
      description: 'Changes a filter, or turns it on or off',
      args: {
        source: SOURCE,
        filter: { type: 'string', description: 'Name of the filter' },
        settings: SETTINGS,
        enabled: { type: 'boolean' },
      },
      required: ['source', 'filter'],
      run: ({ source, filter, settings, enabled }) => {
        const { sourceId } = this.source(source);
        const { name } = this.filter(sourceId, filter);
        if (settings) {
          const current = this.sourceFiltersService.getObsFilter(sourceId, name).settings;
          this.sourceFiltersService.setSettings(sourceId, name, { ...current, ...settings });
        }
        if (enabled !== undefined) {
          this.sourceFiltersService.setVisibility(sourceId, name, enabled);
        }
        return this.filter(sourceId, name);
      },
    },
    {
      name: 'remove_filter',
      description: 'Removes a filter',
      destructive: true,
      args: { source: SOURCE, filter: { type: 'string', description: 'Name of the filter' } },
      required: ['source', 'filter'],
      run: ({ source, filter }) => {
        const { sourceId } = this.source(source);
        this.sourceFiltersService.remove(sourceId, this.filter(sourceId, filter).name);
      },
    },

    /* ---------- sound ---------- */
    {
      name: 'list_audio',
      description: 'Everything in the mixer: volume from 0 to 1, muted, and how loud it is in dB',
      readOnly: true,
      run: () =>
        this.audioService.views.getSources().map(audio => ({
          id: audio.sourceId,
          name: audio.name,
          volume: audio.fader.deflection,
          muted: audio.muted,
          loudness: Math.round(this.audioService.levels.get(audio.sourceId) ?? -100),
        })),
    },
    {
      name: 'set_audio',
      description: 'Changes the volume (0 to 1) of a source, or mutes it',
      args: { source: SOURCE, volume: { type: 'number' }, muted: { type: 'boolean' } },
      required: ['source'],
      run: ({ source, volume, muted }) => {
        const { sourceId } = this.source(source);
        const audio = this.audioService.views.getSource(sourceId);
        if (!audio) throw new Error('That source has no sound');
        if (volume !== undefined) audio.setDeflection(Math.min(1, Math.max(0, volume)));
        if (muted !== undefined) audio.setMuted(muted);
      },
    },

    /* ---------- live ---------- */
    {
      name: 'start_stream',
      description:
        'Goes live on the platforms and with the title from the Go Live window. The public can watch from then on, so only do this when the user asked for it.',
      destructive: true,
      run: async () => {
        if (this.streamingService.isStreaming) return 'Already live';
        await this.streamingService.toggleStreaming();
        return this.getStatus();
      },
    },
    {
      name: 'stop_stream',
      description: 'Ends the stream for everyone. Studio may ask the user to confirm.',
      destructive: true,
      run: async () => {
        if (!this.streamingService.isStreaming) return 'Not live';
        await this.streamingService.toggleStreaming();
        return this.getStatus();
      },
    },
    {
      name: 'set_recording',
      description: 'Starts or stops recording to a file',
      args: { on: { type: 'boolean' } },
      required: ['on'],
      run: async ({ on }) => {
        if (this.streamingService.isRecording !== on) await this.streamingService.toggleRecording();
        return this.getStatus();
      },
    },
    {
      name: 'save_replay',
      description: 'Saves the last moments to a file. The replay buffer has to be running.',
      run: () => {
        if (!this.streamingService.isReplayBufferActive) {
          throw new Error('The replay buffer is not running. Start it with set_replay_buffer.');
        }
        this.streamingService.saveReplay();
      },
    },
    {
      name: 'set_replay_buffer',
      description: 'Keeps the last moments in memory, so save_replay can save them',
      args: { on: { type: 'boolean' } },
      required: ['on'],
      run: ({ on }) => {
        if (on === this.streamingService.isReplayBufferActive) return;
        if (on) this.streamingService.startReplayBuffer();
        else this.streamingService.stopReplayBuffer();
      },
    },

    /* ---------- guests, cameras and the director ---------- */
    {
      name: 'manage_guest',
      description:
        'Lets a waiting guest in, declines or removes them, or puts them on the stream or backstage. Guests are in get_status.',
      destructive: true,
      args: {
        guest: { type: 'string', description: 'Name or ID' },
        action: { type: 'string', enum: ['let_in', 'decline', 'show', 'hide', 'remove'] },
      },
      required: ['guest', 'action'],
      run: async ({ guest, action }) => {
        const { id } = find([...this.guestCamService.state.guests], 'guest', guest, item => [
          item.id,
          item.name,
        ]);
        if (action === 'let_in') await this.guestCamService.approveGuest(id);
        else if (action === 'decline') this.guestCamService.rejectGuest(id);
        else if (action === 'remove') await this.guestCamService.removeGuest(id);
        else this.guestCamService.setVisible(id, action === 'show');
      },
    },
    {
      name: 'switch_irl',
      description: 'Switches the show to the phone or camera in the IRL scene, or back home',
      args: { on: { type: 'boolean' } },
      required: ['on'],
      run: ({ on }) => {
        if (!on) this.liveCamerasService.goBack();
        else if (!this.liveCamerasService.goIrl()) {
          throw new Error('No camera yet. The user adds one in the Cameras and IRL window.');
        }
      },
    },
    {
      name: 'set_auto_director',
      description:
        'Turns automatic scene switching on or off, and picks the scene for each shot. Turn it off before directing yourself.',
      args: {
        on: { type: 'boolean' },
        game: { type: 'string', description: 'Scene for gameplay' },
        camera: { type: 'string', description: 'Scene for when the streamer talks' },
        guests: { type: 'string', description: 'Scene for when guests talk' },
        away: { type: 'string', description: 'Scene for when nobody is there' },
        guest_screens: {
          type: 'boolean',
          description: 'Whether to cut to the shared screens of guests',
        },
        shortest_shot: { type: 'number', description: 'Seconds between cuts, 3 to 60' },
      },
      run: ({ on, shortest_shot, guest_screens, ...shots }) => {
        const scenes = Object.fromEntries(
          Object.entries(shots).map(([shot, name]) => [shot, name && this.scene(String(name)).id]),
        );
        this.autoDirectorService.updateSettings({
          ...scenes,
          ...(guest_screens !== undefined && { screens: guest_screens === true }),
          ...(shortest_shot && { minShot: Math.round(Math.min(60, Math.max(3, shortest_shot))) }),
        });
        if (on !== undefined) this.autoDirectorService.setEnabled(on);
      },
    },
    {
      name: 'set_stream_proof',
      description:
        "Hides Studio's own windows from screen shares, recordings and other programs, or shows them again. The user keeps seeing them.",
      args: { on: { type: 'boolean' } },
      required: ['on'],
      run: ({ on }) => this.streamProofService.setEnabled(on === true),
    },
    {
      name: 'set_subtitles',
      description:
        'Live subtitles of what the streamer says. The first time, it downloads a model.',
      args: {
        on: { type: 'boolean' },
        spoken: { type: 'string', description: 'Language code like en, nb or es, or auto' },
        shown: { type: 'string', description: 'Language code to translate to' },
        wait: { type: 'boolean', description: 'Answer when they are on. Default: true' },
      },
      run: async ({ on, spoken, shown, wait = true }) => {
        this.subtitlesService.updateSettings({
          ...(spoken && { spoken }),
          ...(shown && { shown }),
        });
        const started = on === true && this.subtitlesService.turnOn();
        if (wait) await started;
        if (on === false) this.subtitlesService.turnOff();
        const { status, problem } = this.subtitlesService.state;
        return { status, problem };
      },
    },
    {
      name: 'edit_video',
      description:
        'Puts parts of videos together to one video, with captions and a title if wanted. It is also saved as a project in the video editor. Answers when the video is finished.',
      args: {
        clips: {
          type: 'array',
          description: `In order: { file, start, end, look, fit, transition, stabilize, sound, effectNames }. Times in seconds. Effects: ${Object.keys(
            EFFECTS,
          ).join(', ')}. Sound: ${Object.keys(TUNES).join(', ')}. Transitions: fade, ${JUMPS.join(
            ', ',
          )}. fit "camera" puts the webcams above the game`,
        },
        output: { type: 'string', description: 'Full path of the .mp4 to make' },
        shape: { type: 'string', description: '16:9, 9:16, 1:1 or 4:5. Default: 16:9' },
        quality: { type: 'number', description: 'Shortest side: 720, 1080, 1440 or 2160' },
        fps: { type: 'number', description: 'Default: 60' },
        title: { type: 'string', description: 'Text on the first seconds' },
        removeSilence: { type: 'boolean', description: 'Takes out parts where nobody talks' },
        captions: {
          type: 'string',
          description: 'Language code to write captions in, or "spoken" for the spoken language',
        },
        credits: {
          type: 'string',
          description: 'End titles, one line each: "# Heading", "Role: Name" or a name',
        },
      },
      required: ['clips', 'output'],
      run: args => this.videoEditorService.editForAgent(args),
    },
    {
      name: 'make_vertical_clips',
      description:
        'Finds the best moments of a recording and makes upright videos of them, next to the recording. Answers with the files when they are finished.',
      args: {
        file: { type: 'string', description: 'Full path of the recording' },
        count: { type: 'number', description: 'How many, 1 to 10' },
        seconds: { type: 'number', description: 'Length of each, 5 to 90' },
        captions: { type: 'boolean' },
        cameras: {
          type: 'boolean',
          description: 'Finds the webcams in the recording and puts them above the game',
        },
      },
      required: ['file'],
      run: ({ file, count, seconds, captions, cameras }) =>
        this.videoEditorService.makeVertical(file, {
          count: Math.min(10, Math.max(1, Math.round(count ?? 3))),
          seconds: Math.min(90, Math.max(5, seconds ?? 30)),
          fit: cameras ? 'camera' : 'blur',
          cameras: 'auto',
          captions: captions ? { spoken: 'auto', shown: '', quality: 'fast' } : null,
        }),
    },
    {
      name: 'test_alert',
      description: 'Shows a test alert',
      args: {
        type: {
          type: 'string',
          enum: ['follow', 'subscription', 'gift', 'bits', 'superchat', 'raid'],
        },
      },
      required: ['type'],
      run: ({ type }) => this.streamAlertsService.test(type),
    },

    /* ---------- the rest ---------- */
    {
      name: 'call_api',
      description:
        'For everything without its own tool: calls a method of the Streamlabs Desktop remote API, for example resource "TransitionsService" method "getModel", or resource "SceneCollectionsService" method "load" with args ["<id>"].',
      destructive: true,
      args: {
        resource: { type: 'string' },
        method: { type: 'string' },
        args: { type: 'array', description: 'Arguments, in order' },
      },
      required: ['resource', 'method'],
      run: ({ resource, method, args }) => this.callApi(resource, method, args ?? []),
    },
  ];

  /* ---------- finding things ---------- */

  private scene(wanted?: string): Scene {
    const { views } = this.scenesService;
    if (!wanted) return views.activeScene;
    return find(views.scenes, 'scene', wanted, scene => [scene.id, scene.name]);
  }

  private source(wanted: string): Source {
    return find(this.sourcesService.views.getSources(), 'source', wanted, source => [
      source.sourceId,
      source.name,
    ]);
  }

  private item(wanted: string, scene?: string): SceneItem {
    const items = this.scene(scene).getItems();
    return (
      items.find(item => item.sceneItemId === wanted) ??
      find(items, 'source in that scene', wanted, item => [item.sourceId, item.name])
    );
  }

  private filter(sourceId: string, wanted: string) {
    const filters = this.sourceFiltersService.getFilters(sourceId);
    return find(filters, 'filter', wanted, filter => [filter.name, filter.name]);
  }

  private describeItem(item: SceneItem) {
    const { position, rotation, crop } = item.transform;
    return {
      rotation,
      crop,
      id: item.sceneItemId,
      sourceId: item.sourceId,
      name: item.name,
      type: item.type,
      visible: item.visible,
      x: Math.round(position.x),
      y: Math.round(position.y),
      width: Math.round(item.scaledWidth),
      height: Math.round(item.scaledHeight),
    };
  }

  /* ---------- the longer ones ---------- */

  private getStatus() {
    const { horizontal } = this.streamingService.state.status;
    const { baseWidth, baseHeight } = this.videoSettingsService.baseResolutions.horizontal;
    const performance = this.performanceService.state;
    const {
      enabled,
      paused,
      shot,
      game,
      camera,
      guests,
      away,
      minShot,
    } = this.autoDirectorService.state;
    const nameOf = (id: string) => this.scenesService.views.getScene(id)?.name ?? null;

    return {
      streaming: horizontal.streaming,
      recording: horizontal.recording,
      replayBuffer: horizontal.replayBuffer,
      activeScene: this.scenesService.views.activeScene?.name,
      canvas: { width: baseWidth, height: baseHeight },
      performance: {
        cpu: performance.CPU,
        fps: performance.frameRate,
        droppedFrames: performance.percentageDroppedFrames,
        laggedFrames: performance.percentageLaggedFrames,
        skippedFrames: performance.percentageSkippedFrames,
      },
      guests: this.guestCamService.state.guests.map(guest => ({
        id: guest.id,
        name: guest.name,
        status: guest.status,
        onStream: guest.visible,
      })),
      irl: this.liveCamerasService.isIrl,
      autoDirector: {
        paused,
        shot,
        on: enabled,
        shortest_shot: minShot,
        game: nameOf(game),
        camera: nameOf(camera),
        guests: nameOf(guests),
        away: nameOf(away),
      },
    };
  }

  private arrange(args: any) {
    const item = this.item(args.source, args.scene);
    const { x, y, width, height, rotation, crop, visible, fit, layer } = args;

    if (visible !== undefined) item.setVisibility(visible);
    if (fit === 'fit') item.fitToScreen();
    if (fit === 'stretch') item.stretchToScreen();
    if (fit === 'center') item.centerOnScreen();
    if (crop) item.setTransform({ crop });

    if (width !== undefined || height !== undefined) {
      const fresh = this.item(item.sceneItemId, args.scene);
      const { scale } = fresh.transform;
      if (!fresh.scaledWidth || !fresh.scaledHeight) {
        throw new Error('The size of this source is not known yet. Try again in a moment.');
      }
      const factorX = width !== undefined ? width / fresh.scaledWidth : height / fresh.scaledHeight;
      const factorY = height !== undefined ? height / fresh.scaledHeight : factorX;
      if (!(factorX > 0) || !(factorY > 0)) throw new Error('Sizes have to be above 0');
      item.setTransform({ scale: { x: scale.x * factorX, y: scale.y * factorY } });
    }
    if (x !== undefined || y !== undefined) {
      const { position } = this.item(item.sceneItemId, args.scene).transform;
      item.setTransform({ position: { x: x ?? position.x, y: y ?? position.y } });
    }
    if (rotation !== undefined) item.setTransform({ rotation });

    if (layer) {
      const scene = item.getScene();
      const others = scene.getNodesIds().filter(id => id !== item.sceneItemId);
      const order =
        layer === 'front' ? [item.sceneItemId, ...others] : [...others, item.sceneItemId];
      scene.setNodesOrder(order);
    }
    return this.describeItem(this.item(item.sceneItemId, args.scene));
  }

  private async takeScreenshot(): Promise<IToolImage> {
    const context = this.videoSettingsService.contexts.horizontal;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vortexdq-agent-'));
    try {
      const { path: file } = await obs.NodeObs.OBS_content_takeScreenshot(
        context,
        folder,
        '%CCYY%MM%DD%hh%mm%ss',
        true,
      );
      const picture = remote.nativeImage.createFromPath(file);
      const { width } = picture.getSize();
      const small = width > 1280 ? picture.resize({ width: 1280 }) : picture;
      return { image: small.toJPEG(80).toString('base64'), mimeType: 'image/jpeg' };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  private callApi(resource: string, method: string, args: unknown[]) {
    const response = this.externalApiService.executeServiceRequest(
      JsonrpcService.createRequest(resource, method, ...args),
    );
    if (response.error) throw new Error(response.error.message.split('\n')[0]);
    return response.result ?? 'Done';
  }
}
