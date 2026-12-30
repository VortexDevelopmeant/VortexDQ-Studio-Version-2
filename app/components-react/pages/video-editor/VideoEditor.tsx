import { Alert, Button, message, Progress, Slider, Tooltip } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import React, { useEffect, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import type { TEditorTask } from 'services/video-editor';
import { changePlacement, placementAt } from 'services/video-editor/curves';
import {
  changeLayer,
  outputSize,
  placeLayer,
  projectSeconds,
  toFile,
} from 'services/video-editor/project';
import {
  CaptionsDialog,
  chooseFiles,
  CreditsDialog,
  DoneDialog,
  ExportDialog,
  ProjectsDialog,
  VerticalDialog,
} from './Dialogs';
import MediaPanel, { readDragged } from './Media';
import { Player } from './player';
import Properties from './Properties';
import { TikTokDialog } from './TikTok';
import Timeline, { timeText } from './Timeline';
import { EditorContext, useEditor, useNewEditor } from './useEditor';
import styles from './VideoEditor.m.less';

const MEDIA = 'VortexdqStudioMediaPanel';

/** Shortest side of the preview. The finished video is made from the real files. */
const PREVIEW_SIZE = 540;

type TDialog = '' | 'credits' | 'export' | 'captions' | 'vertical' | 'projects' | 'tiktok';

/** Cuts recordings, in a tab of its own */
export default function VideoEditorPage(p: { params?: { file?: string; key?: string } }) {
  const editor = useNewEditor();
  const [isReady, setIsReady] = useState(false);
  const file = p.params?.file;

  useEffect(() => {
    if (!isReady) return;
    if (file) {
      editor.startNew();
      editor.add([file]).catch((e: unknown) => editor.setProblem((e as Error).message));
    } else {
      editor.openLast();
    }
  }, [isReady, file, p.params?.key]);

  return (
    <EditorContext.Provider value={editor}>
      <VideoEditor onReady={() => setIsReady(true)} />
    </EditorContext.Provider>
  );
}

function VideoEditor(p: { onReady: () => void }) {
  const { VideoEditorService } = Services;
  const editor = useEditor();
  const { project, selected, isPlaying, problem } = editor;
  const canvas = useRef<HTMLCanvasElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(20);
  const [dialog, setDialog] = useState<TDialog>('');
  const [finished, setFinished] = useState<string[]>([]);
  const [hasPlayer, setHasPlayer] = useState(false);
  const [hasMedia, setHasMedia] = useState(() => localStorage.getItem(MEDIA) !== 'closed');
  const [isWide, setIsWide] = useState(false);
  const seconds = projectSeconds(project);

  useEffect(() => {
    if (!canvas.current) return;
    const { getAudioTracks, getPlayable, getTuned } = VideoEditorService.actions.return;
    const player = new Player(canvas.current, { getAudioTracks, getPlayable, getTuned });
    player.onPlaying = value => editor.setPlaying(value);
    player.onProblem = text => editor.setProblem(text);
    editor.player = player;
    setHasPlayer(true);
    p.onReady();
    return () => {
      editor.player = null;
      player.close();
    };
  }, []);

  useEffect(() => {
    editor.player?.setProject(project, outputSize(project.shape, PREVIEW_SIZE));
  }, [project, hasPlayer]);

  // The whole project fits on the screen when it is opened
  useEffect(() => {
    if (seconds && page.current) {
      setScale(Math.max(0.5, Math.min(60, (page.current.clientWidth - 60) / (seconds * 1.1))));
    }
  }, [project.id, !seconds]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      // Typing, a dialog, or a button that has its own use for the key
      if (target.closest('input, textarea, .ant-modal, .ant-select, .ant-slider')) return;
      const isControl = e.ctrlKey || e.metaKey;
      const { player } = editor;
      if (!player) return;
      const actions: Record<string, () => void> = {
        ' ': () => (player.isPlaying ? player.pause() : player.play()),
        s: () => editor.split(),
        delete: () => editor.remove(),
        backspace: () => editor.remove(),
        arrowleft: () => player.seek(player.time - (e.shiftKey ? 1 : 1 / 30)),
        arrowright: () => player.seek(player.time + (e.shiftKey ? 1 : 1 / 30)),
      };
      const control: Record<string, () => void> = {
        z: () => (e.shiftKey ? editor.redo() : editor.undo()),
        y: () => editor.redo(),
      };
      const action = (isControl ? control : actions)[e.key.toLowerCase()];
      if (!action) return;
      e.preventDefault();
      action();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor]);

  async function add() {
    await addFiles(await chooseFiles());
  }

  async function addFiles(files: string[]) {
    await editor.add(files).catch((e: unknown) => message.error((e as Error).message));
  }

  async function addOverlay() {
    const files = await chooseFiles();
    await editor.addOverlay(files).catch((e: unknown) => message.error((e as Error).message));
  }

  /** A layer can be moved in the picture itself */
  function moveLayer(e: React.PointerEvent<HTMLCanvasElement>) {
    const layer = project.layers.find(({ id }) => id === selected);
    if (!layer || !canvas.current) return;
    const { clientX, clientY } = e;
    const { width, height } = canvas.current.getBoundingClientRect();
    const time = toFile(placeLayer(layer), editor.time);
    const { x, y } = placementAt(layer.keys, time);
    editor.player?.pause();
    const move = (event: PointerEvent) => {
      const patch = {
        x: x + (event.clientX - clientX) / width,
        y: y + (event.clientY - clientY) / height,
      };
      const keys = changePlacement(layer.keys, time, patch);
      editor.change(old => changeLayer(old, layer.id, { keys }), `${layer.id} move`);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      editor.endChange();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  }

  const chosen = project.clips.filter(({ id }) => id === selected);
  const clips = (chosen.length ? chosen : project.clips).filter(({ media }) => media.audioTracks);

  return (
    <div
      className={styles.page}
      ref={page}
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        // The page around it would add the files to the scene
        e.preventDefault();
        e.stopPropagation();
        const item = readDragged(e);
        if (item) {
          editor.place(item).catch((error: unknown) => message.error((error as Error).message));
          return;
        }
        const files = Array.from(e.dataTransfer.files);
        addFiles(files.map(file => getPath(file)).filter(Boolean));
      }}
    >
      <div className={styles.toolbar}>
        <Button type="primary" onClick={add} data-name="editor-add">
          {$t('Add files')}
        </Button>
        <Button
          onClick={() => {
            localStorage.setItem(MEDIA, hasMedia ? 'closed' : 'open');
            setHasMedia(!hasMedia);
          }}
          data-name="editor-open-media"
        >
          {hasMedia ? $t('Close media') : $t('Media, memes and sounds')}
        </Button>
        <Button onClick={() => editor.addText()}>{$t('Text')}</Button>
        <Button disabled={!seconds} onClick={addOverlay} data-name="editor-overlay">
          {$t('Picture on top')}
        </Button>
        <Button
          disabled={!seconds}
          onClick={() => setDialog('credits')}
          data-name="editor-end-titles"
        >
          {$t('End titles')}
        </Button>
        <Button disabled={!clips.length} onClick={() => setDialog('captions')}>
          {$t('Captions')}
        </Button>
        <Button onClick={() => setDialog('vertical')}>{$t('Make vertical clips')}</Button>
        <Button onClick={() => setDialog('tiktok')} data-name="editor-tiktok">
          {$t('Send to TikTok')}
        </Button>
        <span className={styles.grow} />
        <Button onClick={() => setDialog('projects')}>{$t('Projects')}</Button>
        <Button type="primary" disabled={!seconds} onClick={() => setDialog('export')}>
          {$t('Export')}
        </Button>
      </div>
      {problem && (
        <Alert
          type="warning"
          showIcon
          closable
          message={problem}
          onClose={() => editor.setProblem('')}
        />
      )}
      <TaskBar />

      <div className={styles.middle}>
        {hasMedia && <MediaPanel isWide={isWide} onWide={setIsWide} />}
        <div className={styles.preview}>
          <canvas ref={canvas} onPointerDown={moveLayer} />
          {!project.clips.length && (
            <div className={styles.empty}>
              <p>{$t('Add a recording, or drop files here.')}</p>
              <Button onClick={add}>{$t('Add files')}</Button>
            </div>
          )}
        </div>
        <div className={styles.properties}>
          <Properties onCaptions={() => setDialog('captions')} />
        </div>
      </div>

      <div className={styles.toolbar}>
        <Tool
          label={isPlaying ? $t('Pause (space)') : $t('Play (space)')}
          icon={isPlaying ? 'fas fa-pause' : 'fas fa-play'}
          disabled={!seconds}
          onClick={() => (isPlaying ? editor.player?.pause() : editor.player?.play())}
        />
        <Clock />
        <Tool
          label={$t('Cut here (S)')}
          icon="fas fa-cut"
          disabled={!seconds}
          onClick={() => editor.split()}
        />
        <Tool
          label={$t('Delete (Del)')}
          icon="fas fa-trash"
          disabled={!selected}
          onClick={() => editor.remove()}
        />
        <Tool
          label={$t('Undo (Ctrl+Z)')}
          icon="fas fa-undo"
          disabled={!editor.canUndo}
          onClick={() => editor.undo()}
        />
        <Tool
          label={$t('Redo (Ctrl+Y)')}
          icon="fas fa-redo"
          disabled={!editor.canRedo}
          onClick={() => editor.redo()}
        />
        <span className={styles.grow} />
        <span>{$t('Zoom')}</span>
        <Slider
          className={styles.zoom}
          // Every step makes it the same part bigger
          value={Math.log2(scale)}
          min={-1}
          max={8}
          step={0.1}
          tooltipVisible={false}
          onChange={(value: number) => setScale(2 ** value)}
        />
      </div>
      {hasPlayer && <Timeline scale={scale} />}

      {dialog === 'export' && <ExportDialog onClose={() => setDialog('')} onDone={setFinished} />}
      {dialog === 'captions' && <CaptionsDialog clips={clips} onClose={() => setDialog('')} />}
      {dialog === 'credits' && <CreditsDialog onClose={() => setDialog('')} />}
      {dialog === 'projects' && <ProjectsDialog onClose={() => setDialog('')} />}
      {dialog === 'vertical' && (
        <VerticalDialog
          file={(chosen[0] ?? project.clips[0])?.media.path ?? ''}
          onClose={() => setDialog('')}
          onDone={setFinished}
        />
      )}
      {dialog === 'tiktok' && <TikTokDialog file="" onClose={() => setDialog('')} />}
      {!!finished.length && <DoneDialog files={finished} onClose={() => setFinished([])} />}
    </div>
  );
}

/** Browsers do not tell pages where a file is, Electron does */
function getPath(file: File): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { webUtils } = require('electron');
  return webUtils.getPathForFile(file);
}

function Tool(p: { label: string; icon: string; disabled?: boolean; onClick: () => void }) {
  return (
    <Tooltip title={p.label}>
      <Button aria-label={p.label} disabled={p.disabled} onClick={p.onClick}>
        <i className={p.icon} />
      </Button>
    </Tooltip>
  );
}

function Clock() {
  const editor = useEditor();
  const text = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    const show = () => {
      if (text.current) text.current.textContent = timeText(editor.time);
      frame = requestAnimationFrame(show);
    };
    show();
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span className={styles.clock}>
      <span ref={text} /> / {timeText(projectSeconds(editor.project))}
    </span>
  );
}

function TaskBar() {
  const { VideoEditorService } = Services;
  const { task, progress, detail } = useRealmObject(VideoEditorService.state);
  if (!task) return <></>;
  const names: Record<TEditorTask, string> = {
    '': '',
    preview: '',
    search: $t('Looking through the video'),
    export: $t('Making your video'),
    captions: $t('Writing captions'),
    vertical: $t('Making vertical clips'),
  };
  return (
    <div className={styles.toolbar}>
      <span>
        {names[task as TEditorTask]} {detail}
      </span>
      <Progress className={styles.grow} percent={Math.round(progress * 100)} />
      <Button onClick={() => VideoEditorService.actions.cancel()}>{$t('Cancel')}</Button>
    </div>
  );
}
