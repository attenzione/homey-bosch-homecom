import Homey from 'homey';

import type BoschApp from '#app';
import { capabilitiesFor } from '#lib/homey/purifier-map.js';

interface PairDevice {
  name: string;
  data: { id: string };
  capabilities: string[];
}

/**
 * Bosch air purifiers in the Bosch account. Pairing signs in first when the
 * app has no login yet (pair/login.html), then lists the account's purifiers
 * that aren't added. Repair signs in again.
 */
export default class PurifierDriver extends Homey.Driver {
  get #app(): BoschApp {
    return this.homey.app as BoschApp;
  }

  override async onPair(session: Homey.Driver.PairSession): Promise<void> {
    this.#loginHandlers(session);

    // The login view is skipped once the app is signed in.
    session.setHandler('showView', async (viewId: string) => {
      if (viewId === 'login' && this.#app.auth.loggedIn) await session.nextView();
    });

    session.setHandler('list_devices', async (): Promise<PairDevice[]> => {
      const added = new Set(this.getDevices().map((device) => (device.getData() as { id?: unknown }).id));
      const devices = await this.#app.waitForDevices();
      const purifiers = devices.filter((d) => d.family === 'purifier');
      this.log(`Pairing: ${purifiers.length} purifier(s) in the account, ${added.size} already added`);
      return purifiers
        .filter((d) => !added.has(d.serial))
        .map((d) => ({ name: d.model, data: { id: d.serial }, capabilities: capabilitiesFor(d.properties) }));
    });
  }

  override async onRepair(session: Homey.Driver.PairSession): Promise<void> {
    this.#loginHandlers(session);
  }

  #loginHandlers(session: Homey.Driver.PairSession): void {
    session.setHandler('view_log', async (message: string) => {
      this.log('[pair view]', message);
      return true;
    });
    session.setHandler('login_begin', async () => this.#app.beginLogin());
    session.setHandler('login_complete', async (redirect: string) => {
      await this.#app.completeLogin(String(redirect));
      return true;
    });
  }
}
