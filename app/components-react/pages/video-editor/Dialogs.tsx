import * as remote from '@electron/remote';
import { Button, List, message, Modal, Popconfirm, Select, Switch } from 'antd';
import { Services } from 'components-react/service-provider';
import moment from 'moment';
import path from 'path';
import React, { useEffect, useState } from 'react';
import { $t } from 'services/i18n';
import { LANGUAGES, SPOKEN_ONLY } from 'services/speech/languages';
import type { ICaptionSettings, IProjectInfo } from 'services/video-editor';
import { MAX_CAMERAS } from 'services/video-editor/picture';
import { ICredits } from 'services/video-editor/credits';
import { changeClip, IClip, IMedia, outputSize, TFit } from 'services/video-editor/project';
import { CameraSettings } from './Cameras';
import { TikTokDialog } from './TikTok';
import { CreditsFields } from './Media';
import { fits, Row } from './Properties';
import { useEditor } from './useEditor';

const CAPTIONS = 'VortexdqStudioCaptionSettings';

export interface IDialog {
  onClose: () => void;
}

export const VIDEOS = () => ({
  name: $t('Videos'),
  extensions: ['mp4', 'mkv', 'mov', 'webm', 'flv', 'ts', 'm4v', 'avi'],
});

export async function chooseFiles() {
  const pictures = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'apng'];
  const sounds = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'];
  const all = [...VIDEOS().extensions, ...pictures, ...sounds];
  const { filePaths } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: $t('Videos, pictures and sounds'), extensions: all }],
  });
  return filePaths;
}

/** What to do with videos that were just made */
export function DoneDialog(p: IDialog & { files: string[] }) {
  const [sending, setSending] = useState('');
  if (sending) return <TikTokDialog file={sending} onClose={() => setSending('')} />;

  return (
    <Modal
      visible
      title={p.files.length > 1 ? $t('Your videos are ready') : $t('Your video is ready')}
      footer={<Button onClick={p.onClose}>{$t('Close')}</Button>}
      onCancel={p.onClose}
    >
      <List
        dataSource={p.files}
        renderItem={file => (
          <List.Item
            actions={[
              <Button key="folder" onClick={() => remote.shell.showItemInFolder(file)}>
                {$t('Show in folder')}
              </Button>,
              <Button
                key="tiktok"
                type="primary"
                onClick={() => setSending(file)}
                data-name="editor-send-tiktok"
              >
                {$t('Send to TikTok')}
              </Button>,
            ]}
          >
            <span title={file}>{path.basename(file)}</span>
          </List.Item>
        )}
      />
    </Modal>
  );
}

export function ExportDialog(p: IDialog & { onDone: (files: string[]) => void }) {
  const editor = useEditor();
  const { project } = editor;
  const highest = Math.max(30, ...project.clips.map(({ media }) => media.fps));
  const [quality, setQuality] = useState(1080);
  const [fps, setFps] = useState(highest > 45 ? 60 : 30);
  const { width, height } = outputSize(project.shape, quality);

  async function start() {
    const { filePath } = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
      defaultPath: path.join(
        remote.app.getPath('videos'),
        `${project.name.replace(/[<>:"/\\|?*]/g, ' ').trim() || 'video'}.mp4`,
      ),
      filters: [{ name: 'MP4', extensions: ['mp4'] }],
    });
    if (!filePath) return;
    p.onClose();
    editor.player?.pause();
    try {
      const settings = { quality, fps, file: filePath };
      p.onDone([await Services.VideoEditorService.actions.return.exportVideo(project, settings)]);
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
  }

  return (
    <Modal
      visible
      title={$t('Export')}
      okText={$t('Export')}
      cancelText={$t('Cancel')}
      onOk={start}
      onCancel={p.onClose}
    >
      <Row label={$t('Quality')}>
        <Select
          value={quality}
          onChange={(value: number) => setQuality(value)}
          options={[
            { value: 720, label: '720p' },
            { value: 1080, label: '1080p' },
            { value: 1440, label: '1440p' },
            { value: 2160, label: '4K' },
          ]}
        />
      </Row>
      <Row label={$t('Frames per second')}>
        <Select
          value={fps}
          onChange={(value: number) => setFps(value)}
          options={[24, 30, 60, 120, 144, 240].map(value => ({ value, label: value }))}
        />
      </Row>
      <p>
        {width} x {height}
      </p>
      {fps > highest * 1.1 && (
        <p>
          {$t(
            'Your videos have %{fps} frames per second. More makes the file bigger, but not smoother.',
            { fps: Math.round(highest) },
          )}
        </p>
      )}
      <p>
        {$t('Studio uses your graphics card for this, and leaves the processor to your stream.')}
      </p>
    </Modal>
  );
}

function readCaptionSettings(): ICaptionSettings {
  const standard: ICaptionSettings = { spoken: 'auto', shown: '', quality: 'fast' };
  try {
    return { ...standard, ...JSON.parse(localStorage.getItem(CAPTIONS) ?? '{}') };
  } catch (e: unknown) {
    return standard;
  }
}

function CaptionFields(p: {
  value: ICaptionSettings;
  onChange: (value: ICaptionSettings) => void;
}) {
  function update(patch: Partial<ICaptionSettings>) {
    const value = { ...p.value, ...patch };
    localStorage.setItem(CAPTIONS, JSON.stringify(value));
    p.onChange(value);
  }

  return (
    <>
      <Row label={$t('Spoken language')}>
        <Select
          value={p.value.spoken}
          showSearch
          optionFilterProp="label"
          onChange={(spoken: string) => update({ spoken })}
          options={[
            { value: 'auto', label: $t('Detect automatically') },
            ...[...LANGUAGES, ...SPOKEN_ONLY].filter(({ value }) => value !== 'zh-Hant'),
          ]}
        />
      </Row>
      <Row label={$t('Write captions in')}>
        <Select
          value={p.value.shown}
          showSearch
          optionFilterProp="label"
          onChange={(shown: string) => update({ shown })}
          options={[{ value: '', label: $t('The spoken language') }, ...LANGUAGES]}
        />
      </Row>
      <Row label={$t('Quality')}>
        <Select
          value={p.value.quality}
          onChange={(quality: ICaptionSettings['quality']) => update({ quality })}
          options={[
            { value: 'fast', label: $t('Fast (60 MB)') },
            {
              value: 'good',
              label: $t('More accurate, uses more of your processor (190 MB)'),
            },
          ]}
        />
      </Row>
    </>
  );
}

export function CaptionsDialog(p: IDialog & { clips: IClip[] }) {
  const editor = useEditor();
  const [settings, setSettings] = useState(readCaptionSettings);

  async function start() {
    p.onClose();
    editor.player?.pause();
    try {
      for (const clip of p.clips) {
        const captions = await Services.VideoEditorService.actions.return.writeCaptions(
          clip,
          settings,
        );
        if (!captions.length) message.info($t('Nobody says anything in this video.'));
        editor.change(project => changeClip(project, clip.id, { captions }));
      }
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
  }

  return (
    <Modal
      visible
      title={$t('Write captions')}
      okText={$t('Start')}
      cancelText={$t('Cancel')}
      onOk={start}
      onCancel={p.onClose}
    >
      <p>
        {$t(
          'Studio listens to the video and writes what is said. This happens on your computer. The first time, it downloads what it needs.',
        )}
      </p>
      <CaptionFields value={settings} onChange={setSettings} />
    </Modal>
  );
}

export function VerticalDialog(p: IDialog & { file: string; onDone: (files: string[]) => void }) {
  const [file, setFile] = useState(p.file);
  const [media, setMedia] = useState<IMedia | null>(null);
  const [count, setCount] = useState(3);
  const [seconds, setSeconds] = useState(30);
  const [fit, setFit] = useState<TFit>('blur');
  const [isAutomatic, setIsAutomatic] = useState(true);
  const [places, setPlaces] = useState<Pick<IClip, 'cameras' | 'cameraSize' | 'camerasBelow'>>({
    cameras: [],
    cameraSize: 0,
    camerasBelow: false,
  });
  const [hasCaptions, setHasCaptions] = useState(true);
  const [settings, setSettings] = useState(readCaptionSettings);

  useEffect(() => {
    setMedia(null);
    if (!file) return;
    Services.VideoEditorService.actions.return
      .addMedia([file])
      .then(({ media: [found], problems }) => {
        if (found?.kind === 'video') setMedia(found);
        else message.error(problems[0] ?? $t('Choose a video.'));
      })
      .catch((e: unknown) => message.error((e as Error).message));
  }, [file]);

  async function choose() {
    const { filePaths } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
      properties: ['openFile'],
      filters: [VIDEOS()],
    });
    if (filePaths[0]) setFile(filePaths[0]);
  }

  async function start() {
    p.onClose();
    try {
      const made = await Services.VideoEditorService.actions.return.makeVertical(file, {
        count,
        seconds,
        fit,
        ...places,
        cameras: isAutomatic ? 'auto' : places.cameras,
        captions: hasCaptions ? settings : null,
      });
      if (made.length) p.onDone(made);
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
  }

  return (
    <Modal
      visible
      title={$t('Make vertical clips')}
      okText={$t('Start')}
      okButtonProps={{
        disabled: !media || (fit === 'camera' && !isAutomatic && !places.cameras.length),
      }}
      cancelText={$t('Cancel')}
      onOk={start}
      onCancel={p.onClose}
    >
      <p>
        {$t(
          'Studio finds the loudest and most exciting moments of a recording, and makes upright videos of them for Shorts, TikTok and Reels. You find them as projects as well, to change them.',
        )}
      </p>
      <Row label={file ? path.basename(file) : $t('Recording')}>
        <Button onClick={choose}>{$t('Choose video')}</Button>
      </Row>
      <Row label={$t('How many')}>
        <Select
          value={count}
          onChange={(value: number) => setCount(value)}
          options={[1, 3, 5, 10].map(value => ({ value, label: value }))}
        />
      </Row>
      <Row label={$t('Length')}>
        <Select
          value={seconds}
          onChange={(value: number) => setSeconds(value)}
          options={[15, 30, 45, 60].map(value => ({
            value,
            label: $t('%{seconds} seconds', { seconds: value }),
          }))}
        />
      </Row>
      <Row label={$t('Size')}>
        <Select value={fit} options={fits()} onChange={(value: TFit) => setFit(value)} />
      </Row>
      {fit === 'camera' && media && (
        <>
          <Row label={$t('Find the cameras automatically')}>
            <Switch
              checked={isAutomatic}
              onChange={setIsAutomatic}
              data-name="editor-auto-cameras"
            />
          </Row>
          {isAutomatic ? (
            <p>
              {$t(
                'Studio looks for everybody who is on camera in each clip, up to %{max} people, and puts them above the game.',
                { max: MAX_CAMERAS },
              )}
            </p>
          ) : (
            <CameraSettings
              clip={{ media, ...places }}
              onChange={patch => setPlaces(old => ({ ...old, ...patch }))}
            />
          )}
        </>
      )}
      <Row label={$t('Write captions')}>
        <Switch checked={hasCaptions} onChange={setHasCaptions} />
      </Row>
      {hasCaptions && <CaptionFields value={settings} onChange={setSettings} />}
    </Modal>
  );
}

export function ProjectsDialog(p: IDialog) {
  const editor = useEditor();
  const { VideoEditorService } = Services;
  const [projects, setProjects] = useState<IProjectInfo[]>([]);

  function load() {
    VideoEditorService.actions.return
      .listProjects()
      .then(setProjects)
      .catch((e: unknown) => message.error((e as Error).message));
  }

  useEffect(load, []);

  function open(id: string) {
    editor.open(id).catch((e: unknown) => message.error((e as Error).message));
    p.onClose();
  }

  return (
    <Modal visible title={$t('Projects')} footer={null} onCancel={p.onClose}>
      <Button
        type="primary"
        onClick={() => {
          editor.startNew();
          p.onClose();
        }}
      >
        {$t('New project')}
      </Button>
      <List
        dataSource={projects}
        locale={{ emptyText: $t('Your projects appear here') }}
        style={{ maxHeight: 420, overflowY: 'auto', marginTop: 12 }}
        renderItem={({ id, name, changed }) => (
          <List.Item
            actions={[
              <Button key="open" size="small" onClick={() => open(id)}>
                {$t('Open')}
              </Button>,
              id !== editor.project.id && (
                <Popconfirm
                  key="delete"
                  title={$t('Delete this project? Your videos stay.')}
                  okText={$t('Delete')}
                  cancelText={$t('Cancel')}
                  onConfirm={() => VideoEditorService.actions.return.deleteProject(id).then(load)}
                >
                  <Button size="small" danger>
                    {$t('Delete')}
                  </Button>
                </Popconfirm>
              ),
            ].filter(Boolean)}
          >
            <List.Item.Meta title={name} description={moment(changed).fromNow()} />
          </List.Item>
        )}
      />
    </Modal>
  );
}

const CREDITS: ICredits = {
  text: '',
  isRolling: true,
  color: '#ffffff',
  accent: '#2ff59f',
  background: '#000000',
};

export function CreditsDialog(p: IDialog) {
  const editor = useEditor();
  const [credits, setCredits] = useState<ICredits>({
    ...CREDITS,
    text: [
      `# ${editor.project.name}`,
      '',
      `${$t('Edited by')}: `,
      `${$t('With')}: `,
      '',
      `# ${$t('Thanks for watching')}`,
    ].join('\n'),
  });

  // Free pictures and sounds often want to be named
  useEffect(() => {
    const { clips, layers, sounds } = editor.project;
    const files = [...clips, ...layers, ...sounds].map(({ media }) => media.path);
    Services.MediaLibraryService.actions.return
      .getCredits(files)
      .then(found => {
        if (!found.length) return;
        const added = ['', `# ${$t('Pictures and sounds')}`, ...found].join('\n');
        setCredits(old => ({ ...old, text: `${old.text}\n${added}` }));
      })
      .catch(() => {});
  }, []);

  return (
    <Modal
      visible
      title={$t('End titles')}
      okText={$t('Add')}
      okButtonProps={{ disabled: !credits.text.trim() }}
      cancelText={$t('Cancel')}
      onOk={() => {
        editor.addCredits(credits);
        p.onClose();
      }}
      onCancel={p.onClose}
    >
      <CreditsFields value={credits} onChange={setCredits} />
    </Modal>
  );
}
