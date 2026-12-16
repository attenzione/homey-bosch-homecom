import Homey from 'homey';

import { CloudApi } from '#lib/bacon/api.js';
import { CloudAuth } from '#lib/bacon/auth.js';
import { mqttConnector } from '#lib/bacon/broker.js';
import { CloudSource } from '#lib/bacon/source.js';
import type { SourceDevice } from '#lib/bacon/types.js';
import { homeyLogger } from '#lib/homey/logger.js';
import { settingsClientIds, SettingsTokenStore } from '#lib/homey/token-store.js';

/** What the settings page shows. */
export interface AppStatus {
  loggedIn: boolean;
  loginPending: boolean;
  /** `stopped`, `starting`, `running` or `error`. */
  state: string;
  message?: string;
  devices: { serial: string; model: string; available: boolean }[];
}

/** How long pairing waits for the account's devices after connecting. */
const DEVICE_WAIT_MS = 20_000;
/** Once connected, how long pairing waits for more devices after the first. */
const SETTLE_MS = 3_000;

/**
 * One Bosch account per Homey: the app owns its login and the one connection
 * to the Bosch cloud, and the devices read and write through it.
 */
export default class BoschApp extends Homey.App {
  auth!: CloudAuth;
  source!: CloudSource;

  override async onInit(): Promise<void> {
    const logger = homeyLogger(this);
    const settings = this.homey.settings;
    this.auth = new CloudAuth({ store: new SettingsTokenStore(settings), logger });
    this.source = new CloudSource({
      auth: this.auth,
      api: new CloudApi({ auth: this.auth }),
      connect: mqttConnector({ clientIds: settingsClientIds(settings), logger }),
      logger,
    });
    // Every paired device listens to the one source.
    this.source.setMaxListeners(0);
    this.source.on('status', () => void this.homey.api.realtime('status', this.status()).catch(() => {}));
    this.source.on('device', () => void this.homey.api.realtime('status', this.status()).catch(() => {}));
    this.source.on('availability', () => void this.homey.api.realtime('status', this.status()).catch(() => {}));
    this.auth.on('loggedOut', (_reason, expired) => {
      if (expired) void this.#signInEnded();
    });
    this.source.start();
    this.log('Bosch HomeCom started');
  }

  override async onUninit(): Promise<void> {
    await this.source.stop();
  }

  /** Bosch ended the login: says so on the timeline and starts the "sign-in ended" Flows. */
  async #signInEnded(): Promise<void> {
    await this.homey.notifications.createNotification({ excerpt: this.homey.__('notification.sign_in_ended') })
      .catch((err: unknown) => this.error('The sign-in notification failed:', err));
    await this.homey.flow.getTriggerCard('sign_in_ended').trigger()
      .catch((err: unknown) => this.error('The sign-in Flow trigger failed:', err));
  }

  status(): AppStatus {
    const { state, message } = this.source.status;
    return {
      loggedIn: this.auth.loggedIn,
      loginPending: this.auth.loginPending,
      state,
      ...(message ? { message } : {}),
      devices: this.source.devices().map((d) => ({
        serial: d.serial,
        model: d.model,
        available: this.source.available(d.serial),
      })),
    };
  }

  /** Starts a login; returns the Bosch sign-in URL. */
  beginLogin(): string {
    return this.auth.begin();
  }

  /** Finishes the login with the URL the sign-in ended on; the source then connects. */
  async completeLogin(redirect: string): Promise<void> {
    await this.auth.complete(redirect);
  }

  logout(): void {
    this.auth.logout();
  }

  /**
   * The account's devices, once the cloud has described them: waits until
   * connected, then until a device is known and no more arrive for a moment.
   */
  async waitForDevices(): Promise<SourceDevice[]> {
    if (!this.auth.loggedIn) throw new Error(this.homey.__('pair.not_signed_in'));
    const source = this.source;
    if (source.status.state === 'running' && source.devices().length > 0) return source.devices();
    return new Promise((resolve) => {
      let settle: NodeJS.Timeout | undefined;
      const finish = () => {
        this.homey.clearTimeout(deadline);
        this.homey.clearTimeout(settle);
        source.off('device', onChange);
        source.off('status', onChange);
        resolve(source.devices());
      };
      const onChange = () => {
        if (source.status.state !== 'running' || source.devices().length === 0) return;
        this.homey.clearTimeout(settle);
        settle = this.homey.setTimeout(finish, SETTLE_MS);
      };
      const deadline = this.homey.setTimeout(finish, DEVICE_WAIT_MS);
      source.on('device', onChange);
      source.on('status', onChange);
      onChange();
    });
  }
}
