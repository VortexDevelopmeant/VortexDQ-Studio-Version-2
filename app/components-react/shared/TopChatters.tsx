import { useVuex } from 'components-react/hooks';
import { Services } from 'components-react/service-provider';
import styles from 'components-react/windows/ChatTools.m.less';
import React from 'react';
import { $t } from 'services/i18n';

/** Who wrote the most in this stream, or the last one. Shown above the chat. */
export default function TopChatters() {
  const { ChatToolsService } = Services;
  const { enabled, top } = useVuex(() => ({
    enabled: ChatToolsService.state.settings.pointsEnabled,
    top: ChatToolsService.state.streamTop.slice(0, 5),
  }));
  if (!enabled || !top.length) return null;

  return (
    <div className={styles.top} aria-label={$t('Top chatters')} data-name="top-chatters">
      {top.map((viewer, i) => (
        <span key={viewer.key}>
          {i + 1}. <strong>{viewer.name}</strong> {viewer.messages}
        </span>
      ))}
    </div>
  );
}
