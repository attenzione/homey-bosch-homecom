import Homey from 'homey';

import { CloudApi } from '#lib/bacon/api.js';
import { CloudAuth } from '#lib/bacon/auth.js';
import { mqttConnector } from '#lib/bacon/broker.js';
import { CloudSource } from '#lib/bacon/source.js';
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
    this.source.start();
    this.log('Bosch HomeCom started');
  }

  override async onUninit(): Promise<void> {
    await this.source.stop();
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
}
