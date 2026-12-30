import { Alert, Button, Input, message, Progress, Select, Switch, Tooltip } from 'antd';
import cx from 'classnames';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import React, { DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { $t } from 'services/i18n';
import type { ILibraryItem, IPackInfo } from 'services/media-library';
import type { TLibraryKind } from 'services/media-library/pack';
import type { IOnlineItem, TOnlineKind } from 'services/media-library/online';
import { ICredits, MAX_CREDITS } from 'services/video-editor/credits';
import { chooseFiles } from './Dialogs';
import { fileUrl } from './player';
import { Row } from './Properties';
import { timeText } from './Timeline';
import { useEditor } from './useEditor';
import styles from './VideoEditor.m.less';

/** What is dragged from the library, for the timeline */
export const DRAGGED = 'text/vortexdq-media';

export function readDragged(e: DragEvent): ILibraryItem | null {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAGGED));
  } catch (error: unknown) {
    return null;
  }
}

type TTab = 'all' | TLibraryKind | 'internet';

const tabs = (): { value: TTab; label: string }[] => [
  { value: 'all', label: $t('My media') },
  { value: 'meme', label: $t('Memes') },
  { value: 'gif', label: $t('GIFs') },
  { value: 'sound', label: $t('Sounds') },
  { value: 'effect', label: $t('Effects') },
  { value: 'internet', label: $t('Internet') },
];

/** Only one sound at a time */
const player = new Audio();
let playing = '';

function usePlaying() {
  const [now, setNow] = useState(playing);
  useEffect(() => {
    const update = () => setNow(player.paused ? '' : playing);
    const events = ['play', 'pause', 'ended'];
    events.forEach(name => player.addEventListener(name, update));
    return () => {
      events.forEach(name => player.removeEventListener(name, update));
      player.pause();
    };
  }, []);
  return now;
}

function togglePlaying(url: string) {
  if (playing === url && !player.paused) return player.pause();
  playing = url;
  player.src = url;
  player.play().catch(() => message.error($t('This sound can not be played.')));
}

export default function MediaPanel(p: { isWide: boolean; onWide: (isWide: boolean) => void }) {
  const { MediaLibraryService } = Services;
  const { version } = useRealmObject(MediaLibraryService.state);
  const editor = useEditor();
  const [tab, setTab] = useState<TTab>('all');
  const [items, setItems] = useState<ILibraryItem[]>([]);
  const [words, setWords] = useState('');
  const now = usePlaying();

  useEffect(() => {
    let mounted = true;
    MediaLibraryService.actions.return
      .list()
      .then(found => mounted && setItems(found))
      .catch((e: unknown) => message.error((e as Error).message));
    return () => {
      mounted = false;
    };
  }, [version]);

  const shown = useMemo(() => {
    const wanted = words.trim().toLowerCase();
    return items.filter(
      item =>
        (tab === 'all' ? !item.isFromPack : item.kind === tab) &&
        item.name.toLowerCase().includes(wanted),
    );
  }, [items, tab, words]);

  async function add() {
    const files = await chooseFiles();
    if (!files.length) return;
    try {
      const { items: added, problems } = await MediaLibraryService.actions.return.add(files);
      if (problems.length) message.error(problems.join(' '), 8);
      // Something that was added under Memes is meant as a meme
      if (tab === 'meme') {
        for (const { id, kind } of added) {
          if (kind === 'picture') MediaLibraryService.actions.change(id, { kind: 'meme' });
        }
      }
    } catch (e: unknown) {
      message.error((e as Error).message);
    }
  }

  function place(item: ILibraryItem) {
    editor.place(item).catch((e: unknown) => message.error((e as Error).message, 8));
  }

  const isPackTab = ['meme', 'gif', 'sound', 'effect'].includes(tab);
  return (
    <div className={cx(styles.media, { [styles.wide]: p.isWide })} data-name="editor-media">
      <div className={styles.tabs}>
        {tabs().map(({ value, label }) => (
          <button
            key={value}
            className={cx({ [styles.chosenTab]: value === tab })}
            onClick={() => {
              setTab(value);
              setWords('');
            }}
          >
            {label}
          </button>
        ))}
        <Tooltip title={p.isWide ? $t('Smaller') : $t('Bigger')}>
          <button aria-label={$t('Size')} onClick={() => p.onWide(!p.isWide)}>
            <i className={p.isWide ? 'fas fa-compress' : 'fas fa-expand'} />
          </button>
        </Tooltip>
      </div>
      {tab === 'internet' ? (
        <Internet playing={now} onPlace={place} />
      ) : (
        <>
          <div className={styles.search}>
            <Input
              value={words}
              placeholder={$t('Search')}
              allowClear
              onChange={e => setWords(e.target.value)}
            />
            <Button type="primary" onClick={add} data-name="editor-import">
              {$t('Import')}
            </Button>
          </div>
          <div className={styles.shelf}>
            {isPackTab && <Pack hasItems={items.some(({ isFromPack }) => isFromPack)} />}
            <div className={styles.grid}>
              {shown.map(item => (
                <Tile
                  key={item.id}
                  item={item}
                  isPlaying={now === fileUrl(item.file)}
                  onPlace={place}
                />
              ))}
            </div>
            {!shown.length && !isPackTab && (
              <p>{$t('Import videos, pictures, GIFs and sounds, to use them again later.')}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Tile(p: {
  item: ILibraryItem;
  isPlaying: boolean;
  onPlace: (item: ILibraryItem) => void;
}) {
  const { item, isPlaying, onPlace } = p;
  const url = fileUrl(item.file);
  const video = useRef<HTMLVideoElement>(null);
  const isVideo = item.kind === 'video' || item.kind === 'effect';

  return (
    <div
      className={styles.tile}
      draggable
      title={[item.name, item.credit].filter(Boolean).join('\n')}
      data-name="editor-tile"
      onDragStart={e => e.dataTransfer.setData(DRAGGED, JSON.stringify(item))}
      onDoubleClick={() => onPlace(item)}
      onMouseEnter={() => video.current?.play().catch(() => {})}
      onMouseLeave={() => video.current?.pause()}
    >
      <div className={styles.picture}>
        {item.kind === 'sound' && (
          <button
            aria-label={isPlaying ? $t('Stop') : $t('Listen')}
            onClick={() => togglePlaying(url)}
          >
            <i className={isPlaying ? 'fas fa-stop' : 'fas fa-play'} />
          </button>
        )}
        {isVideo && <video ref={video} src={`${url}#t=0.5`} muted loop preload="metadata" />}
        {!isVideo && item.kind !== 'sound' && (
          <img src={url} alt={item.name} loading="lazy" draggable={false} />
        )}
        {!!item.duration && <span>{timeText(item.duration)}</span>}
      </div>
      <p>{item.name}</p>
      <div className={styles.tileButtons}>
        <Button size="small" onClick={() => onPlace(item)} data-name="editor-place">
          {$t('Add')}
        </Button>
        {!item.isFromPack && (
          <Button
            size="small"
            aria-label={$t('Remove')}
            onClick={() => Services.MediaLibraryService.actions.remove(item.id)}
          >
            <i className="fas fa-times" />
          </Button>
        )}
      </div>
    </div>
  );
}

/** Offers the package of VortexDQ, or a newer one */
function Pack(p: { hasItems: boolean }) {
  const { MediaLibraryService } = Services;
  const { isDownloading, progress, version } = useRealmObject(MediaLibraryService.state);
  const [info, setInfo] = useState<IPackInfo | null>(null);

  useEffect(() => {
    let mounted = true;
    MediaLibraryService.actions.return
      .getPackInfo()
      .then(found => mounted && setInfo(found))
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [version]);

  if (isDownloading) {
    return (
      <div className={styles.pack}>
        <p>{$t('Downloading the package')}</p>
        <Progress percent={Math.round(progress * 100)} />
      </div>
    );
  }
  if (!info) return <></>;
  const { online, isInstalled } = info;
  if (!online) {
    return p.hasItems ? (
      <></>
    ) : (
      <Alert
        type="warning"
        message={$t('vortexdq.com can not be reached, so the package can not be downloaded now.')}
      />
    );
  }
  if (!online.isNewer) {
    return (
      <Button size="small" type="link" onClick={() => MediaLibraryService.actions.removePack()}>
        {$t('Remove the package')}
      </Button>
    );
  }
  return (
    <div className={styles.pack}>
      <p>
        {isInstalled
          ? $t('There is a new version of the package.')
          : $t('Get memes, moving emojis, sounds and effects that you can use in every video.')}
      </p>
      <Button
        type="primary"
        data-name="editor-pack"
        onClick={() =>
          MediaLibraryService.actions.return
            .installPack()
            .catch((e: unknown) => message.error((e as Error).message, 8))
        }
      >
        {$t('Download %{count} files (%{size} MB)', {
          count: online.count,
          size: Math.max(1, Math.round(online.size / 1e6)),
        })}
      </Button>
    </div>
  );
}

function Internet(p: { playing: string; onPlace: (item: ILibraryItem) => void }) {
  const { MediaLibraryService } = Services;
  const [kind, setKind] = useState<'meme' | TOnlineKind>('meme');
  const [words, setWords] = useState('');
  const [found, setFound] = useState<IOnlineItem[] | null>([]);
  const [busy, setBusy] = useState('');
  const last = useRef(0);

  async function search(wanted: typeof kind, text: string) {
    last.current += 1;
    const mine = last.current;
    const { getMemes, searchFree } = MediaLibraryService.actions.return;
    if (wanted !== 'meme' && !text.trim()) return setFound([]);
    setFound(null);
    try {
      const all = wanted === 'meme' ? await getMemes() : await searchFree(text.trim(), wanted);
      const matching = all.filter(
        ({ name }) => wanted !== 'meme' || name.toLowerCase().includes(text.trim().toLowerCase()),
      );
      // Another search may have been started
      if (mine === last.current) setFound(matching);
    } catch (e: unknown) {
      if (mine !== last.current) return;
      setFound([]);
      message.error($t('The search does not work now. Try again in a moment.'));
    }
  }

  useEffect(() => {
    search(kind, words);
    return () => void (last.current += 1);
  }, [kind]);

  async function add(item: IOnlineItem) {
    setBusy(item.url);
    try {
      p.onPlace(await MediaLibraryService.actions.return.addOnline(item));
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
    setBusy('');
  }

  return (
    <>
      <div className={styles.search}>
        <Select
          value={kind}
          data-name="editor-online-kind"
          onChange={(value: typeof kind) => setKind(value)}
          options={[
            { value: 'meme', label: $t('Memes') },
            { value: 'gif', label: $t('GIFs') },
            { value: 'sound', label: $t('Sounds') },
            { value: 'picture', label: $t('Pictures') },
            { value: 'video', label: $t('Videos') },
          ]}
        />
        <Input.Search
          value={words}
          placeholder={$t('Search')}
          onChange={e => setWords(e.target.value)}
          onSearch={text => search(kind, text)}
        />
      </div>
      <div className={styles.shelf}>
        <p>
          {kind === 'meme'
            ? $t(
                'The most used meme pictures now, from Imgflip. Some are from films or photos of others, so you decide where you use them.',
              )
            : $t(
                'From Wikimedia Commons, free to use. Studio remembers who made it, and puts them in your end titles.',
              )}
        </p>
        {!found && <p>{$t('Searching')}</p>}
        {found && !found.length && !!words && <p>{$t('Nothing was found.')}</p>}
        <div className={styles.grid}>
          {(found ?? []).map(item => (
            <div
              key={item.url}
              className={styles.tile}
              title={[item.name, item.credit].filter(Boolean).join('\n')}
            >
              <div className={styles.picture}>
                {item.preview && (
                  <img src={item.preview} alt={item.name} loading="lazy" draggable={false} />
                )}
                {item.kind === 'sound' && (
                  <button
                    aria-label={p.playing === item.url ? $t('Stop') : $t('Listen')}
                    onClick={() => togglePlaying(item.url)}
                  >
                    <i className={p.playing === item.url ? 'fas fa-stop' : 'fas fa-play'} />
                  </button>
                )}
                {!!item.duration && <span>{timeText(item.duration)}</span>}
              </div>
              <p>{item.name}</p>
              <div className={styles.tileButtons}>
                <Button
                  size="small"
                  loading={busy === item.url}
                  disabled={!!busy && busy !== item.url}
                  onClick={() => add(item)}
                >
                  {$t('Add')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function CreditsFields(p: { value: ICredits; onChange: (credits: ICredits) => void }) {
  const { value, onChange } = p;
  const color = (name: 'color' | 'accent' | 'background', label: string) => (
    <Row label={label}>
      <input
        type="color"
        value={value[name]}
        onChange={e => onChange({ ...value, [name]: e.target.value })}
      />
    </Row>
  );
  return (
    <>
      <Input.TextArea
        value={value.text}
        maxLength={MAX_CREDITS}
        autoSize={{ minRows: 6, maxRows: 14 }}
        aria-label={$t('End titles')}
        data-name="editor-credits"
        onChange={e => onChange({ ...value, text: e.target.value })}
      />
      <p>{$t('Start a line with # for a heading, and write "Role: Name" for two columns.')}</p>
      <Row label={$t('Rolls up')}>
        <Switch
          checked={value.isRolling}
          onChange={isRolling => onChange({ ...value, isRolling })}
        />
      </Row>
      {color('color', $t('Color'))}
      {color('accent', $t('Color of headings'))}
      {color('background', $t('Background'))}
    </>
  );
}
