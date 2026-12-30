import * as remote from '@electron/remote';
import { Button, Empty, message, Popconfirm, Select, Switch } from 'antd';
import { useVuex } from 'components-react/hooks';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import Scrollable from 'components-react/shared/Scrollable';
import moment from 'moment';
import path from 'path';
import React, { useState } from 'react';
import type { THighlightReason } from 'services/highlights';
import type { TSensitivity } from 'services/highlights/detector';
import { $t } from 'services/i18n';
import styles from './Highlights.m.less';

const REPLAYS = [15, 30, 60, 120];

/** Good moments that Studio kept from live streams */
export default function Highlights() {
  const { HighlightsService, SettingsService, StreamingService, VideoEditorService } = Services;
  const state = useRealmObject(HighlightsService.state);
  const { auto, replay, sensitivity, seconds, watching, showing, busy } = state;
  const [length, setLength] = useState(30);
  const { isLive, hasReplay } = useVuex(() => ({
    isLive: StreamingService.views.isMidStreamMode,
    hasReplay: StreamingService.views.isReplayBufferActive,
  }));
  const highlights = Array.from(state.highlights);

  return (
    <div className={styles.page}>
      <div className={styles.row}>
        <Switch
          checked={auto}
          disabled={isLive}
          aria-label={$t('Find highlights automatically')}
          onChange={value => HighlightsService.actions.updateSettings({ auto: value })}
        />
        <div className={styles.grow}>
          <strong>{$t('Find highlights automatically')}</strong>
          <div>
            {watching
              ? $t('Studio is watching this stream for highlights.')
              : $t(
                  'Saves the moments with loud reactions, a busy chat, donations and raids. Turn it on before you go live.',
                )}
          </div>
        </div>
        <Select
          value={sensitivity as TSensitivity}
          disabled={!auto}
          aria-label={$t('How many highlights')}
          className={styles.select}
          onChange={value => HighlightsService.actions.updateSettings({ sensitivity: value })}
          options={[
            { value: 'few', label: $t('Only the best') },
            { value: 'normal', label: $t('Normal') },
            { value: 'many', label: $t('As many as possible') },
          ]}
        />
        <Select
          value={seconds}
          disabled={!auto}
          aria-label={$t('Length of a highlight')}
          className={styles.select}
          onChange={value => HighlightsService.actions.updateSettings({ seconds: value })}
          options={[20, 40, 60, 90].map(value => ({ value, label: secondsText(value) }))}
        />
      </div>
      <div className={styles.row}>
        <Switch
          checked={replay || auto}
          disabled={isLive || auto}
          aria-label={$t('Replay')}
          onChange={value => HighlightsService.actions.updateSettings({ replay: value })}
        />
        <div className={styles.grow}>
          <strong>{$t('Replay')}</strong>
          <div>
            {$t(
              'Remembers the last 2 minutes while you are live, so you can show them again or save them.',
            )}{' '}
            <a onClick={() => SettingsService.actions.showSettings('Hotkeys')}>
              {$t('Set up hotkeys')}
            </a>
          </div>
        </div>
        <Select
          value={length}
          aria-label={$t('Length of the replay')}
          className={styles.select}
          onChange={value => setLength(value)}
          options={REPLAYS.map(value => ({ value, label: secondsText(value) }))}
        />
        <Button
          disabled={!hasReplay || busy}
          onClick={() => HighlightsService.actions.keep(length)}
        >
          {$t('Save')}
        </Button>
        <Button
          type="primary"
          disabled={!hasReplay || busy || showing}
          onClick={() => HighlightsService.actions.showOnStream(length)}
        >
          {showing ? $t('On the stream now') : $t('Show on stream')}
        </Button>
      </div>

      <Scrollable style={{ flex: 1, minHeight: 0 }}>
        {!highlights.length && (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={$t('Your highlights appear here')}
          />
        )}
        <div className={styles.grid}>
          {highlights.map(({ id, path: file, reason, at }) => (
            <div key={id} className={styles.card}>
              <video
                src={file}
                controls
                preload="metadata"
                onPlay={pauseOthers}
                onError={() => message.warning($t('This video can not be played here'))}
              />
              <strong>{reasonText(reason)}</strong>
              <div title={path.basename(file)}>{moment(at).format('lll')}</div>
              <div className={styles.buttons}>
                <Button size="small" onClick={() => VideoEditorService.actions.open(file)}>
                  {$t('Edit')}
                </Button>
                <Button size="small" onClick={() => remote.shell.showItemInFolder(file)}>
                  {$t('Show in folder')}
                </Button>
                <Popconfirm
                  title={$t('Delete this video from your computer?')}
                  okText={$t('Delete')}
                  cancelText={$t('Cancel')}
                  onConfirm={() => HighlightsService.actions.remove(id)}
                >
                  <Button size="small" danger>
                    {$t('Delete')}
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ))}
        </div>
      </Scrollable>
    </div>
  );
}

function pauseOthers(e: React.SyntheticEvent<HTMLVideoElement>) {
  document.querySelectorAll('video').forEach(video => {
    if (video !== e.currentTarget) video.pause();
  });
}

function secondsText(seconds: number) {
  return seconds < 120
    ? $t('%{seconds} seconds', { seconds })
    : $t('%{minutes} minutes', { minutes: seconds / 60 });
}

function reasonText(reason: THighlightReason) {
  return {
    voice: $t('Loud reaction'),
    game: $t('Loud moment'),
    chat: $t('Chat went wild'),
    event: $t('Donation or raid'),
    manual: $t('Saved by you'),
  }[reason];
}
