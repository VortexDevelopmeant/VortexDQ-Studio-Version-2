import * as remote from '@electron/remote';
import { Button, message, Tabs } from 'antd';
import { useRealmObject } from 'components-react/hooks/realm';
import { Services } from 'components-react/service-provider';
import { SwitchInput } from 'components-react/shared/inputs';
import { ModalLayout } from 'components-react/shared/ModalLayout';
import React from 'react';
import { $t } from 'services/i18n';
import styles from './LiveCameras.m.less';

/** Connecting Claude, Codex, Cursor and other AI agents to Studio */
export default function AiAgents() {
  const { AiAgentsService } = Services;
  const { enabled, url, key, lastUsed } = useRealmObject(AiAgentsService.state);

  function setups(secret: string) {
    const authorization = `Bearer ${secret}`;
    const json = JSON.stringify(
      { mcpServers: { 'vortexdq-studio': { url, headers: { Authorization: authorization } } } },
      null,
      2,
    );
    return [
      {
        name: 'Claude Code',
        where: $t('Run this in a terminal:'),
        text: `claude mcp add --transport http --scope user vortexdq-studio ${url} --header "Authorization: ${authorization}"`,
      },
      {
        name: 'Codex',
        where: $t('Add this to %{file}:', { file: '~/.codex/config.toml' }),
        text: `[mcp_servers.vortexdq-studio]\nurl = "${url}"\nhttp_headers = { Authorization = "${authorization}" }`,
      },
      {
        name: 'Cursor',
        where: $t('Add this to %{file}:', { file: '~/.cursor/mcp.json' }),
        text: json,
      },
      {
        name: $t('Others'),
        where: $t('Any program on this computer that supports MCP over HTTP:'),
        text: json,
      },
    ];
  }

  async function copy(index: number) {
    await remote.clipboard.writeText(setups(key)[index].text);
    message.success($t('Copied'));
  }

  return (
    <ModalLayout scrollable>
      <div className={styles.switch}>
        <div className={styles.grow}>
          <strong>{$t('Let AI agents control Studio')}</strong>
          <p>
            {lastUsed
              ? $t('Last used at %{time}', { time: new Date(lastUsed).toLocaleTimeString() })
              : $t('Works with Claude, Codex, Cursor and everything else that supports MCP.')}
          </p>
        </div>
        <SwitchInput
          value={enabled}
          onChange={(value: boolean) => AiAgentsService.actions.setEnabled(value)}
          name="ai-agents"
          nomargin
        />
      </div>

      <p>
        {$t(
          'An agent can do nearly everything you can: change scenes, sources, filters and sound, see the picture, bring in guests, and start or stop your stream. Only programs on this computer with your key can connect. Stream keys and passwords are hidden from agents.',
        )}
      </p>

      {enabled && (
        <section className={styles.section}>
          <h2>{$t('Connect')}</h2>
          <Tabs>
            {setups('••••••••').map((setup, index) => (
              <Tabs.TabPane tab={setup.name} key={setup.name}>
                <p>{setup.where}</p>
                <pre className={styles.code}>{setup.text}</pre>
                <Button type="primary" onClick={() => copy(index)}>
                  {$t('Copy with key')}
                </Button>
              </Tabs.TabPane>
            ))}
          </Tabs>
          <p style={{ marginTop: 24 }}>
            {$t('If someone else got your key, make a new one. Agents then have to connect again.')}
          </p>
          <Button onClick={() => AiAgentsService.actions.replaceKey()}>{$t('New key')}</Button>
        </section>
      )}
    </ModalLayout>
  );
}
