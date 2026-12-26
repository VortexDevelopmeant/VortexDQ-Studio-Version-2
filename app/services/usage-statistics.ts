/*global SLOBS_BUNDLE_ID*/

import { Inject } from './core/injector';
import { UserService } from './user';
import { HostsService } from './hosts';
import fs from 'fs';
import path from 'path';
import { authorizedHeaders, handleResponse } from 'util/requests';
import throttle from 'lodash/throttle';
import { Service } from './core/service';
import Utils from './utils';
import os from 'os';
import * as remote from '@electron/remote';
import { DiagnosticsService } from 'app-services';
import { getOS, OS } from 'util/operating-systems';
import { getWmiClass } from 'util/wmi';
import { Subject } from 'rxjs';

export type TUsageEvent = 'stream_start' | 'stream_end' | 'app_start' | 'app_close' | 'crash';

interface IUsageApiData {
  installer_id?: string;
  version: string;
  slobs_user_id: string;
  event: TUsageEvent;
  data: string;
}

export type TAnalyticsEvent =
  | 'PlatformLogin'
  | 'SocialShare'
  | 'Heartbeat'
  | 'StreamPerformance'
  | 'StreamingStatus'
  | 'RecordingStatus'
  | 'ReplayBufferStatus'
  | 'Click'
  | 'Session'
  | 'Shown'
  | 'AppStart'
  | 'Highlighter'
  | 'VisionFeature'
  | 'AIHighlighter'
  | 'Hardware'
  | 'WebcamUse'
  | 'MicrophoneUse'
  | 'GuestCam'
  | 'RecordingHistory'
  | 'DualOutput'
  | 'StreamToTikTokSettings'
  | 'StreamCustomDestinations'
  | 'TikTokLiveAccess'
  | 'TwitchCredentialsAlert'
  | 'TikTokApplyPrompt'
  | 'ScheduleStream'
  | 'StreamShift'
  | 'DualOutputRecording' // @@ TODO add analytics for DualOutputRecording
  | 'VerticalRecording' // @@ TODO add analytics for VerticalRecording
  | 'Ultra'
  | 'Onboarding'
  | 'WidgetAdded'
  | 'WidgetRemoved'
  | 'GamePulse'
  | 'Automations'
  | 'SupportChat'
  | 'LiveOutputEditing';

// Refls are used as uuids for ultra components and should be updated for new ulta components.
export type TUltraRefl =
  | 'grow-community'
  | 'slobs-dual-output'
  | 'slobs-single-output'
  | 'slobs-streamswitcher'
  | 'slobs-side-nav'
  | 'desktop-collab-cam'
  | 'slobs-scene-collections'
  | 'slobs-media-gallery'
  | 'slobs-multistream-error'
  | 'slobs-ui-themes'
  | 'mobile-settings'
  | 'slobs-multistream-settings'
  | 'slobs-multistream'
  | 'slobs-stream-settings'
  | 'slobs-live-output-editing'
  | 'slobs-automations'
  | 'slobs-support-chat'
  | 'slobs-nav-menu'
  | string;

interface IAnalyticsEvent {
  product: string;
  version: string;
  event: string;
  value?: any;
  time?: Date;
  count?: number;
  uuid?: string;
  saveUser?: boolean;
  userId?: number;
  testGroup: 'A' | 'B';
}

interface ISystemInfo {
  os: {
    platform: string;
    release: string;
  };
  arch: string;
  cpu: string;
  cores: number;
  mem: number;
}

interface ISessionInfo {
  startTime: Date;
  endTime?: Date;
  features: Dictionary<boolean>;
  sysInfo: ISystemInfo;
}

export function track(event: TUsageEvent) {
  return (target: any, methodName: string, descriptor: PropertyDescriptor) => {
    return {
      ...descriptor,
      value(...args: any[]): any {
        UsageStatisticsService.instance.recordEvent(event);
        descriptor.value.apply(this, args);
      },
    };
  };
}

export class UsageStatisticsService extends Service {
  @Inject() userService: UserService;
  @Inject() hostsService: HostsService;
  @Inject() diagnosticsService: DiagnosticsService;

  installerId: string;
  version = Utils.env.SLOBS_VERSION;

  private refl: string = '';
  private event: TAnalyticsEvent | null = null;

  ultraSubscription = new Subject<boolean>();

  init() {
    this.loadInstallerId();

    this.ultraSubscription.subscribe(() => {
      if (this.refl === '') {
        console.warn('Ultra event recorded with empty refl.');
      }

      this.recordAnalyticsEvent(this.event, { refl: this.refl });
    });
  }

  loadInstallerId() {
    let installerId = localStorage.getItem('installerId');

    if (!installerId) {
      const exePath = remote.app.getPath('exe');
      const installerNamePath = path.join(path.dirname(exePath), 'installername');

      if (fs.existsSync(installerNamePath)) {
        try {
          const installerName = fs.readFileSync(installerNamePath).toString();

          if (installerName) {
            const matches = installerName.match(/\-([A-Za-z0-9]+)\.exe/);
            if (matches) {
              installerId = matches[1];
              localStorage.setItem('installerId', installerId);
            }
          }
        } catch (e: unknown) {
          console.error('Error loading installer id', e);
        }
      }
    }

    this.installerId = installerId;
  }

  get isProduction() {
    return process.env.NODE_ENV === 'production';
  }

  /**
   * Called throughout the app when a feature is used. Nothing is sent or stored.
   * @param event the event type to record
   * @param metadata arbitrary data to store with the event (must be serializable)
   */
  recordEvent(event: TUsageEvent, metadata: object = {}) {
    // VortexDQ Studio does not collect usage data
  }

  /**
   * Called throughout the app for finer grained events. Nothing is sent or stored.
   */
  recordAnalyticsEvent(event: TAnalyticsEvent, value: any) {
    // VortexDQ Studio does not collect usage data
  }

  /**
   * All clicks should use this function to ensure consistent naming
   * of click events.
   * @param component A logical grouping to namespace this click. Can
   * be the name of the component, or some other grouping.
   * @param target A unique and descriptive name for the element that
   * was clicked.
   */
  recordClick(component: string, target: string) {
    this.recordAnalyticsEvent('Click', { component, target });
  }

  recordShown(component: string, target?: string) {
    this.recordAnalyticsEvent('Shown', { component, target });
  }

  recordUltra(target: TUltraRefl, event?: TAnalyticsEvent) {
    const eventName = event || 'Ultra';
    this.recordClick(eventName, target);
    this.refl = target;
    this.event = eventName;
  }

  /**
   * Called on shutdown
   */
  async flushEvents(signal?: AbortSignal) {
    this.ultraSubscription.unsubscribe();
  }

  // We can't fetch this before app startup like the rest of sysInfo since it
  // relies on another service
  getGpuInfo() {
    const gpuSection: Dictionary<any> = {};
    if (getOS() === OS.Windows) {
      const gpuInfo = getWmiClass('Win32_VideoController', ['Name', 'DriverVersion', 'DriverDate']);

      // Ensures we are working with an array
      [].concat(gpuInfo).forEach((gpu, index) => {
        gpuSection[`GPU ${index + 1}`] = {
          Name: gpu.Name,
          'Driver Version': gpu.DriverVersion,
          'Driver Date': gpu.DriverDate,
        };
      });
    }

    return gpuSection;
  }

  getSysInfo() {
    return {
      os: {
        platform: os.platform(),
        release: os.release(),
      },
      arch: process.arch,
      cpu: os.cpus()[0].model,
      cores: os.cpus().length,
      mem: os.totalmem(),
      gpu: this.getGpuInfo(),
    };
  }

  private session: ISessionInfo = {
    startTime: new Date(),
    features: {},
    sysInfo: this.getSysInfo(),
  };

  recordFeatureUsage(feature: string) {
    this.session.features[feature] = true;
  }
}
