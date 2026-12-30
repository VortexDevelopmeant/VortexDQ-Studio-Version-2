import * as remote from '@electron/remote';
import { Alert, Avatar, Button, message, Modal, Progress } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import path from 'path';
import React, { useEffect, useState } from 'react';
import { $t } from 'services/i18n';
import { Row } from './Properties';
import styles from './VideoEditor.m.less';

/** Connects a TikTok account, and sends one clip to its drafts */
export function TikTokDialog(p: { file: string; onClose: () => void }) {
  const { TikTokClipsService } = Services;
  const state = useRealmObject(TikTokClipsService.state);
  const [file, setFile] = useState(p.file);
  const [isApproved, setIsApproved] = useState(true);
  const [isSent, setIsSent] = useState(false);

  useEffect(() => {
    TikTokClipsService.actions.return
      .getSetup()
      .then(setup => setIsApproved(setup.isApproved))
      // Connecting says it when the server can not be reached
      .catch(() => {});
    return () => TikTokClipsService.actions.cancelConnect();
  }, []);

  async function connect() {
    try {
      await TikTokClipsService.actions.return.connect();
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
  }

  async function choose() {
    const { filePaths } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
      properties: ['openFile'],
      filters: [{ name: 'MP4', extensions: ['mp4'] }],
    });
    if (filePaths[0]) setFile(filePaths[0]);
    setIsSent(false);
  }

  async function send() {
    try {
      await TikTokClipsService.actions.return.send(file);
      setIsSent(true);
    } catch (e: unknown) {
      message.error((e as Error).message, 8);
    }
  }

  return (
    <Modal
      visible
      title={$t('Send to TikTok')}
      onCancel={p.onClose}
      footer={
        <>
          <Button onClick={p.onClose}>{$t('Close')}</Button>
          {state.isConnected && !isSent && (
            <Button
              type="primary"
              disabled={!file}
              loading={state.isSending}
              onClick={send}
              data-name="tiktok-send"
            >
              {$t('Send to my drafts')}
            </Button>
          )}
        </>
      }
    >
      {!isApproved && (
        <Alert
          type="info"
          showIcon
          message={$t(
            'TikTok is still checking VortexDQ Studio. Until then only test accounts can connect.',
          )}
          style={{ marginBottom: 16 }}
        />
      )}
      {state.isConnected ? (
        <>
          <div className={styles.row}>
            <span>
              <Avatar src={state.avatar} style={{ marginRight: 8 }} />
              {state.name || 'TikTok'}
            </span>
            <Button
              disabled={state.isSending}
              onClick={() => TikTokClipsService.actions.disconnect()}
            >
              {$t('Disconnect')}
            </Button>
          </div>
          <Row label={file ? path.basename(file) : $t('Video')}>
            <Button disabled={state.isSending} onClick={choose}>
              {$t('Choose video')}
            </Button>
          </Row>
          {state.isSending && (
            <>
              <Progress percent={Math.round(state.progress * 100)} />
              <p>{state.progress >= 1 ? $t('TikTok is checking the video') : $t('Sending')}</p>
            </>
          )}
          {isSent ? (
            <Alert
              type="success"
              showIcon
              message={$t(
                'The clip is at TikTok. Open the TikTok app and tap the message in your inbox to edit and post it.',
              )}
            />
          ) : (
            <p>
              {$t(
                'The clip goes from your computer to the drafts of this account. Nobody sees it until you post it in TikTok.',
              )}
            </p>
          )}
        </>
      ) : (
        <>
          <p>
            {$t(
              'Connect your TikTok account to send clips to your drafts. Studio only sends the clips you choose, and never posts by itself.',
            )}
          </p>
          <Button type="primary" onClick={connect} data-name="tiktok-connect">
            {state.isConnecting ? $t('Open TikTok again') : $t('Connect TikTok')}
          </Button>
          {state.isConnecting && <p>{$t('Finish connecting in your browser.')}</p>}
        </>
      )}
    </Modal>
  );
}
