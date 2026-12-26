import * as remote from '@electron/remote';
import { Button, message } from 'antd';
import cx from 'classnames';
import React, { useMemo, useState } from 'react';
import { getOS, OS } from 'util/operating-systems';
import { $t } from '../../../services/i18n';
import { useVuex } from '../../hooks';
import { Services } from '../../service-provider';
import { SwitchInput } from '../../shared/inputs';
import { ObsSettingsSection } from './ObsSettings';
import styles from './Support.m.less';

interface ISupportLink {
  label: string;
  disabled?: boolean;
  icon?: string | React.ReactNode;
  className?: string;
}

interface IBasicSupportLink extends ISupportLink {
  href: string;
}

interface ICustomSupportLink extends ISupportLink {
  onClick: () => void;
}

function isBasicSupportLink(link: ISupportLink): link is IBasicSupportLink {
  return 'href' in link;
}

function openLink(link: string) {
  remote.shell.openExternal(link);
}

type TSupportLink = IBasicSupportLink | ICustomSupportLink;

function SupportLinks(p: { inline?: boolean; links: TSupportLink[] }) {
  return (
    <div className={cx(styles.supportLinks, { [styles.supportLinksInline]: p.inline })}>
      {p.links.map(link => (
        <Button
          key={link.label}
          className={link.className}
          disabled={link.disabled}
          icon={
            typeof link.icon === 'string' ? (
              <i className={link.icon} style={{ marginRight: 8 }} />
            ) : (
              link.icon || <i className="icon-pop-out-2" style={{ marginRight: 8 }} />
            )
          }
          onClick={isBasicSupportLink(link) ? () => openLink(link.href) : link.onClick}
        >
          {link.label}
        </Button>
      ))}
    </div>
  );
}

function QuickfixSection() {
  const { AutoOptimizerService } = Services;

  async function runAutoOptimizer() {
    try {
      const result = await AutoOptimizerService.actions.return.openFromSettings();
      if (result === 'opened') return;

      const warning = {
        busy: $t('Auto Optimizer is already in progress. Try again after it finishes.'),
        'not-logged-in': $t('Log in to run Auto Optimizer.'),
        'output-active': $t(
          'Stop streaming, recording, or Replay Buffer before running Auto Optimizer.',
        ),
        hdr: $t('Auto Optimizer is not available while a 10-bit video format is configured.'),
        'no-destinations': $t(
          'Connect at least one streaming destination before running Auto Optimizer.',
        ),
      }[result];

      message.warning(warning);
    } catch (error: unknown) {
      console.error('Could not open Auto Optimizer from Settings', error);
      message.warning($t('Could not start Auto Optimizer. Please try again.'));
    }
  }

  return (
    <ObsSettingsSection title={$t('Fix common issues')} style={{ marginBottom: 20 }}>
      <div className={styles.quickfixGroups}>
        <div className={styles.quickfixGroup}>
          <h3>{$t('Optimize your stream settings')}</h3>
          <p>{$t('Optimize your stream quality with settings that fit your hardware.')}</p>
          <SupportLinks
            links={[
              {
                label: $t('Run Auto Optimizer'),
                icon: 'fas fa-play',
                onClick: runAutoOptimizer,
              },
              {
                label: $t('Stream Settings Guide'),
                href: 'https://vortexdq.com/products/studio/',
              },
            ]}
          />
        </div>

        <div className={styles.quickfixGroup}>
          <h3>{$t('Optimize your game settings')}</h3>
          <p>{$t('Fine tune your game settings to ensure maximum stream and game performance.')}</p>
          <SupportLinks
            links={[
              {
                label: $t('Game Settings Guide'),
                href: 'https://vortexdq.com/products/studio/',
              },
            ]}
          />
        </div>
      </div>
    </ObsSettingsSection>
  );
}

function ImportSection() {
  const { OnboardingService, WindowsService } = Services;
  const { obsImported } = useVuex(() => ({
    obsImported: OnboardingService.state.importedFrom === 'obs',
  }));

  function importFromObs() {
    OnboardingService.actions.setImport('obs');
    OnboardingService.actions.start({ isImport: true });
    WindowsService.actions.closeChildWindow();
  }

  return (
    <ObsSettingsSection title={$t('Import your settings')}>
      <div className={styles.sectionGrid}>
        <h3>{$t('OBS Importer')}</h3>
        {obsImported ? (
          <p>{$t('Import your native OBS settings and sources.')}</p>
        ) : (
          <p>{$t('Import your OBS settings and sources with one click.')}</p>
        )}
        {obsImported ? (
          <SupportLinks
            inline
            links={[
              {
                label: $t('Imported from OBS'),
                icon: 'icon-download',
                disabled: true,
                className: styles.obsImportSuccess,
                onClick: () => {},
              },
            ]}
          />
        ) : (
          <SupportLinks
            inline
            links={[{ label: $t('OBS Import'), icon: 'icon-download', onClick: importFromObs }]}
          />
        )}
      </div>
    </ObsSettingsSection>
  );
}

function ContactUsSection() {
  return (
    <ObsSettingsSection title={$t('Contact us')}>
      <p>
        {$t(
          'To enable us to best support you, please complete the reporting steps (below) before closing VortexDQ Studio.',
        )}
      </p>
      <SupportLinks
        links={[
          {
            label: $t('Submit a ticket'),
            href: 'https://vortexdq.com/support',
          },
          {
            label: $t('Community Discord'),
            icon: 'icon-discord',
            href: 'https://discord.gg/TbkEnYmDaN',
          },
        ]}
      />
    </ObsSettingsSection>
  );
}

function ReportingSection() {
  const { DiagnosticsService, AppService, CustomizationService } = Services;
  const [saving, setSaving] = useState(false);

  async function saveReport() {
    setSaving(true);
    try {
      remote.shell.showItemInFolder(await DiagnosticsService.actions.return.saveReport());
    } catch (e: unknown) {
      console.error('Error generating diagnostic report', e);
      message.error($t('The diagnostic report could not be saved.'));
    } finally {
      setSaving(false);
    }
  }

  async function showCacheDir() {
    await remote.shell.openPath(AppService.appDataDirectory);
  }

  const { enableCrashDumps } = useVuex(() => ({
    enableCrashDumps: CustomizationService.state.enableCrashDumps,
  }));

  const CrashReportingSection = useMemo(() => {
    if (getOS() !== OS.Windows) return <></>;
    return (
      <>
        <h3>{$t('Crash Reporting')}</h3>
        <SwitchInput
          layout="horizontal"
          name="enable_dump_upload"
          label={$t('Enable reporting additional information on a crash (requires restart)')}
          value={enableCrashDumps}
          onChange={val => CustomizationService.actions.setSettings({ enableCrashDumps: val })}
        />
      </>
    );
  }, [enableCrashDumps]);

  return (
    <ObsSettingsSection title={$t('Reporting')}>
      <p>
        {$t(
          'The diagnostic report contains information about your system and settings. It is saved on this computer and only sent if you attach it to a support ticket.',
        )}
      </p>
      <SupportLinks
        links={[
          {
            label: $t('Save Diagnostic Report'),
            icon: saving ? 'fa fa-spinner fa-pulse' : 'fa fa-download',
            disabled: saving,
            onClick: saveReport,
          },
        ]}
      />

      <h3>{$t('Cache')}</h3>
      <p>
        {$t(
          'Deleting your cache directory will cause you to lose some settings. Do not delete your cache directory unless instructed to do so by a VortexDQ staff member.',
        )}
      </p>
      <p className={styles.cacheWarning}>
        <i className="icon-error" style={{ marginRight: 8 }} />
        {$t(
          'Do not delete your cache directory unless instructed to do so by a VortexDQ staff member.',
        )}
      </p>
      <SupportLinks
        links={[
          {
            label: $t('Show Cache Directory'),
            icon: 'icon-view',
            onClick: showCacheDir,
          },
        ]}
      />

      {CrashReportingSection}
    </ObsSettingsSection>
  );
}

export function Support() {
  return (
    <div className={styles.support}>
      <QuickfixSection />
      <ImportSection />
      <ContactUsSection />
      <ReportingSection />
    </div>
  );
}
