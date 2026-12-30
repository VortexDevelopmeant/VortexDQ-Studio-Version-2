import { Alert, Button, Checkbox, Empty, Input, InputNumber, message, Switch, Tabs } from 'antd';
import { useVuex } from 'components-react/hooks';
import { Services } from 'components-react/service-provider';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import React, { ReactNode, useEffect, useState } from 'react';
import type { ISpamSettings, IViewer, TSpamReason } from 'services/chat-tools/rules';
import { $t } from 'services/i18n';
import { platformLabels } from 'services/platforms';
import type { TOverlayKind } from 'services/stream-alerts/overlay-page';
import styles from './ChatTools.m.less';

function useTools() {
  const { ChatToolsService } = Services;
  return useVuex(() => ({ ...ChatToolsService.state }));
}

/** Everything that reads or writes in chat for the streamer */
export default function ChatTools() {
  const { ChatToolsService } = Services;
  const { problems } = useTools();

  return (
    <ModalLayout scrollable>
      {!!problems.length && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => ChatToolsService.actions.clearProblems()}
          message={problems.map(({ platform, what }) => (
            <div key={platform + what}>{problemText(platformLabels(platform), what)}</div>
          ))}
        />
      )}
      <Tabs defaultActiveKey="commands">
        <Tabs.TabPane key="commands" tab={$t('Commands')}>
          <Commands />
        </Tabs.TabPane>
        <Tabs.TabPane key="timers" tab={$t('Timers')}>
          <Timers />
        </Tabs.TabPane>
        <Tabs.TabPane key="spam" tab={$t('Spam filter')}>
          <Spam />
        </Tabs.TabPane>
        <Tabs.TabPane key="giveaway" tab={$t('Giveaway')}>
          <Giveaway />
        </Tabs.TabPane>
        <Tabs.TabPane key="points" tab={$t('Points and ranking')}>
          <Points />
        </Tabs.TabPane>
        <Tabs.TabPane key="songs" tab={$t('Song requests')}>
          <Songs />
        </Tabs.TabPane>
      </Tabs>
    </ModalLayout>
  );
}

function problemText(platform: string, what: 'write' | 'remove' | 'limit') {
  if (what === 'limit') {
    return $t(
      'YouTube only allows so many bot messages and removals. The limit for this stream is reached.',
    );
  }
  return what === 'write'
    ? $t('Studio could not write in the %{platform} chat. Connect the account again.', { platform })
    : $t(
        '%{platform} did not let Studio remove a message, so it was only hidden from your stream. Connect the account again.',
        { platform },
      );
}

function AddWidget(p: { kind: TOverlayKind }) {
  return (
    <Button
      onClick={() => {
        Services.StreamAlertsService.actions.addToScene(p.kind);
        message.success($t('Added to the current scene'));
      }}
      data-name={`add-${p.kind}`}
    >
      {$t('Add to current scene')}
    </Button>
  );
}

function Toggle(p: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <Switch checked={p.value} aria-label={p.label} onChange={p.onChange} />
      <div className={styles.grow}>
        <strong>{p.label}</strong>
        {p.hint && <div>{p.hint}</div>}
      </div>
      {p.children}
    </div>
  );
}

/** Saved when the user leaves the field, not on every key */
function LongText(p: { label: string; value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(p.value);
  useEffect(() => setDraft(p.value), [p.value]);
  return (
    <label className={styles.field}>
      {p.label}
      <Input.TextArea
        value={draft}
        autoSize={{ minRows: 2, maxRows: 6 }}
        maxLength={5000}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => p.onSave(draft)}
      />
    </label>
  );
}

function NumberField(p: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className={styles.row}>
      <span className={styles.grow}>{p.label}</span>
      <InputNumber
        aria-label={p.label}
        value={p.value}
        min={p.min}
        max={p.max}
        precision={0}
        onChange={value => typeof value === 'number' && p.onChange(value)}
      />
    </div>
  );
}

function Commands() {
  const { ChatToolsService } = Services;
  const { settings } = useTools();
  const [name, setName] = useState('');
  const [reply, setReply] = useState('');

  async function add() {
    if (await ChatToolsService.actions.return.addCommand(name, reply)) {
      setName('');
      setReply('');
    } else {
      message.error($t('Fill in a name and an answer. Studio already uses some names itself.'));
    }
  }

  return (
    <section className={styles.section}>
      <Toggle
        label={$t('Answer commands')}
        hint={$t('Studio answers in the same chat, from your own account.')}
        value={settings.commandsEnabled}
        onChange={commandsEnabled => ChatToolsService.actions.updateSettings({ commandsEnabled })}
      />
      <p>
        {$t(
          '{name} is who asked, {text} what they wrote behind it, {count} how often it was used.',
        )}
      </p>
      <div className={styles.row}>
        <Input
          className={styles.short}
          value={name}
          placeholder="!discord"
          aria-label={$t('Command')}
          maxLength={31}
          onChange={e => setName(e.target.value)}
        />
        <Input
          className={styles.grow}
          value={reply}
          placeholder={$t('Hi {name}, join us at discord.gg/...')}
          aria-label={$t('Answer')}
          maxLength={400}
          onChange={e => setReply(e.target.value)}
          onPressEnter={add}
        />
        <Button type="primary" onClick={add}>
          {$t('Add')}
        </Button>
      </div>
      {settings.commands.map(command => (
        <div className={styles.row} key={command.id}>
          <strong className={styles.short}>!{command.name}</strong>
          <span className={styles.grow}>{command.reply}</span>
          <Button
            onClick={() => {
              setName(command.name);
              setReply(command.reply);
            }}
          >
            {$t('Edit')}
          </Button>
          <Button onClick={() => ChatToolsService.actions.removeCommand(command.id)}>
            {$t('Remove')}
          </Button>
        </div>
      ))}
    </section>
  );
}

function Timers() {
  const { ChatToolsService } = Services;
  const { settings, countdownUntil } = useTools();
  const [text, setText] = useState('');
  const [minutes, setMinutes] = useState(15);
  const [title, setTitle] = useState($t('Starting soon'));
  const [length, setLength] = useState(5);

  return (
    <section className={styles.section}>
      <h2>{$t('Messages that repeat')}</h2>
      <p>
        {$t(
          'Written in every connected chat while you are live. A timer waits when nobody is chatting.',
        )}
      </p>
      <div className={styles.row}>
        <Input
          className={styles.grow}
          value={text}
          placeholder={$t('Do not forget to follow!')}
          aria-label={$t('Message')}
          maxLength={400}
          onChange={e => setText(e.target.value)}
        />
        <InputNumber
          value={minutes}
          min={5}
          max={240}
          precision={0}
          aria-label={$t('Minutes')}
          onChange={value => setMinutes(Number(value) || 15)}
        />
        {$t('minutes')}
        <Button
          type="primary"
          disabled={!text.trim()}
          onClick={() => {
            ChatToolsService.actions.addTimer(text, minutes);
            setText('');
          }}
        >
          {$t('Add')}
        </Button>
      </div>
      {settings.timers.map(timer => (
        <div className={styles.row} key={timer.id}>
          <Switch
            checked={timer.enabled}
            aria-label={timer.text}
            onChange={enabled => ChatToolsService.actions.updateTimer(timer.id, { enabled })}
          />
          <span className={styles.grow}>{timer.text}</span>
          <span>{$t('every %{minutes} minutes', { minutes: timer.minutes })}</span>
          <Button onClick={() => ChatToolsService.actions.removeTimer(timer.id)}>
            {$t('Remove')}
          </Button>
        </div>
      ))}

      <h2 style={{ marginTop: 24 }}>{$t('Countdown on the stream')}</h2>
      <div className={styles.row}>
        <Input
          className={styles.grow}
          value={title}
          aria-label={$t('Title')}
          maxLength={60}
          onChange={e => setTitle(e.target.value)}
        />
        <InputNumber
          value={length}
          min={1}
          max={600}
          precision={0}
          aria-label={$t('Minutes')}
          onChange={value => setLength(Number(value) || 5)}
        />
        {$t('minutes')}
        <Button
          type="primary"
          onClick={() => ChatToolsService.actions.startCountdown(title, length)}
        >
          {$t('Start')}
        </Button>
        {!!countdownUntil && (
          <Button onClick={() => ChatToolsService.actions.stopCountdown()}>{$t('Hide')}</Button>
        )}
        <AddWidget kind="countdown" />
      </div>
    </section>
  );
}

function Spam() {
  const { ChatToolsService } = Services;
  const { settings, removed } = useTools();
  const { spam } = settings;
  const update = (patch: Partial<ISpamSettings>) => ChatToolsService.actions.updateSpam(patch);
  const reasons: Record<TSpamReason, string> = {
    link: $t('Link'),
    word: $t('Blocked word'),
    caps: $t('Capitals'),
    repeat: $t('Repeated'),
    symbols: $t('Too many emotes or symbols'),
  };
  const checks = [
    { id: 'links', label: $t('Links') },
    { id: 'caps', label: $t('Shouting in capitals') },
    { id: 'repeats', label: $t('The same message again and again') },
    { id: 'symbols', label: $t('Walls of emotes or symbols') },
    { id: 'timeout', label: $t('Time out for 10 minutes after 3 removed messages') },
  ] as const;

  return (
    <section className={styles.section}>
      <Toggle
        label={$t('Remove spam')}
        hint={$t(
          'Takes it off your stream and out of the chat. You and your moderators can write anything.',
        )}
        value={spam.enabled}
        onChange={enabled => update({ enabled })}
      />
      {checks.map(({ id, label }) => (
        <div className={styles.row} key={id}>
          <Checkbox
            checked={spam[id]}
            disabled={!spam.enabled}
            onChange={e => update({ [id]: e.target.checked })}
          >
            {label}
          </Checkbox>
        </div>
      ))}
      <LongText
        label={$t('Websites that are allowed')}
        value={spam.allowedLinks}
        onSave={allowedLinks => update({ allowedLinks })}
      />
      <LongText
        label={$t('Blocked words, with a comma between them')}
        value={spam.words}
        onSave={words => update({ words })}
      />
      <p>{$t('On Kick, spam is only taken off your stream for now, not out of the Kick chat.')}</p>

      <h2>{$t('Removed in this stream')}</h2>
      {!removed.length && <p>{$t('Nothing yet')}</p>}
      {removed.map(item => (
        <div className={styles.row} key={`${item.platform} ${item.id}`}>
          <strong className={styles.short}>{item.name}</strong>
          <span className={styles.grow}>{item.text}</span>
          <span>{reasons[item.reason]}</span>
        </div>
      ))}
    </section>
  );
}

function Giveaway() {
  const { ChatToolsService } = Services;
  const { open, keyword, entries, winner } = useTools().giveaway;
  const [word, setWord] = useState('!join');

  return (
    <section className={styles.section}>
      <p>
        {$t(
          'Viewers join by writing your word in any connected chat. Studio draws one of them, and everyone has the same chance.',
        )}
      </p>
      <div className={styles.row}>
        {!keyword ? (
          <>
            <Input
              className={styles.grow}
              value={word}
              maxLength={40}
              aria-label={$t('Word to join')}
              onChange={e => setWord(e.target.value)}
            />
            <Button
              type="primary"
              disabled={!word.trim()}
              onClick={() => ChatToolsService.actions.startGiveaway(word)}
            >
              {$t('Start')}
            </Button>
          </>
        ) : (
          <>
            <div className={styles.grow}>
              <strong>
                {winner
                  ? $t('Winner: %{name}', { name: winner })
                  : $t('Write %{keyword} in chat', { keyword })}
              </strong>
              <div>{$t('%{count} joined', { count: entries })}</div>
            </div>
            <Button
              type="primary"
              disabled={open && !entries}
              onClick={() => ChatToolsService.actions.drawWinner()}
            >
              {winner ? $t('Draw someone else') : $t('Draw a winner')}
            </Button>
            <Button onClick={() => ChatToolsService.actions.closeGiveaway()}>{$t('Close')}</Button>
          </>
        )}
        <AddWidget kind="giveaway" />
      </div>
    </section>
  );
}

function Points() {
  const { ChatToolsService } = Services;
  const { settings, streamTop, allTop, viewers } = useTools();
  const [sure, setSure] = useState(false);

  return (
    <section className={styles.section}>
      <Toggle
        label={$t('Count messages and give points')}
        hint={$t(
          'Shows the top chatters above your chat, during and after the stream. Viewers can write !points and !top.',
        )}
        value={settings.pointsEnabled}
        onChange={pointsEnabled => ChatToolsService.actions.updateSettings({ pointsEnabled })}
      />
      <Toggle
        label={$t('Also show the top 3 above the chat on your stream')}
        value={settings.topOnStream}
        onChange={topOnStream => ChatToolsService.actions.updateSettings({ topOnStream })}
      />
      <NumberField
        label={$t('Points for a message, at most once every 10 seconds')}
        value={settings.pointsPerMessage}
        min={1}
        max={1000}
        onChange={pointsPerMessage => ChatToolsService.actions.updateSettings({ pointsPerMessage })}
      />

      <h2 style={{ marginTop: 24 }}>{$t('Most messages in this stream')}</h2>
      <AddWidget kind="top" />
      <Ranking viewers={streamTop} value={viewer => viewer.messages} />

      <h2 style={{ marginTop: 24 }}>{$t('Most points of all time')}</h2>
      <Ranking
        viewers={allTop}
        value={viewer => (
          <InputNumber
            key={viewer.points}
            defaultValue={viewer.points}
            min={0}
            precision={0}
            aria-label={$t('Points')}
            onBlur={e => {
              const points = Number(e.target.value);
              if (e.target.value !== '' && points !== viewer.points) {
                ChatToolsService.actions.setPoints(viewer.key, points);
              }
            }}
          />
        )}
      />
      {!!viewers && (
        <Button
          danger={sure}
          style={{ marginTop: 16 }}
          onBlur={() => setSure(false)}
          onClick={() => {
            if (sure) ChatToolsService.actions.resetViewers();
            setSure(!sure);
          }}
        >
          {sure
            ? $t('Really delete the points of %{count} viewers?', { count: viewers })
            : $t('Delete all points')}
        </Button>
      )}
    </section>
  );
}

function Ranking(p: { viewers: IViewer[]; value: (viewer: IViewer) => ReactNode }) {
  if (!p.viewers.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={$t('Nobody yet')} />;
  }
  return (
    <>
      {p.viewers.map((viewer, i) => (
        <div className={styles.row} key={viewer.key}>
          <span className={styles.number}>{i + 1}</span>
          <strong className={styles.grow}>{viewer.name}</strong>
          <span>{platformLabels(viewer.platform)}</span>
          {p.value(viewer)}
        </div>
      ))}
    </>
  );
}

function Songs() {
  const { ChatToolsService } = Services;
  const { settings, songs } = useTools();

  return (
    <section className={styles.section}>
      <Toggle
        label={$t('Song requests')}
        hint={$t(
          'Viewers write !sr and a YouTube link. Songs play in the widget, so add it to your scene. Moderators can write !skip.',
        )}
        value={settings.songsEnabled}
        onChange={songsEnabled => ChatToolsService.actions.updateSettings({ songsEnabled })}
      >
        <AddWidget kind="songs" />
      </Toggle>
      <Alert
        type="warning"
        showIcon
        message={$t(
          'Most music is protected. Playing it on stream can get your stream muted or your channel a strike.',
        )}
      />
      <NumberField
        label={$t('Longest song, in minutes')}
        value={settings.songMinutes}
        min={1}
        max={30}
        onChange={songMinutes => ChatToolsService.actions.updateSettings({ songMinutes })}
      />
      <NumberField
        label={$t('Songs waiting for each viewer')}
        value={settings.songsPerViewer}
        min={1}
        max={10}
        onChange={songsPerViewer => ChatToolsService.actions.updateSettings({ songsPerViewer })}
      />
      <h2 style={{ marginTop: 24 }}>{$t('Playlist')}</h2>
      {!songs.length && <p>{$t('Nothing yet')}</p>}
      {songs.map((song, i) => (
        <div className={styles.row} key={song.id}>
          <span className={styles.number}>{i + 1}</span>
          <div className={styles.grow}>
            <strong>{song.title}</strong>
            <div>{$t('Requested by %{name}', { name: song.by })}</div>
          </div>
          <Button onClick={() => ChatToolsService.actions.removeSong(song.id)}>
            {i ? $t('Remove') : $t('Skip')}
          </Button>
        </div>
      ))}
    </section>
  );
}
