import Homey from 'homey';

import type BoschApp from '#app';
import { capabilitiesFor, SWITCH_CARDS } from '#lib/homey/purifier-map.js';

import type PurifierDevice from './device.js';

interface DeviceArgs {
  device: PurifierDevice;
}

interface TimerArgs extends DeviceArgs {
  hours: number;
}

interface TimedModeArgs extends DeviceArgs {
  mode: { id: string; name: string };
  minutes: number;
}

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

  override async onInit(): Promise<void> {
    // The switches' conditions and actions; the device fires their triggers.
    for (const name of SWITCH_CARDS) {
      const capability = `homecom_${name}`;
      this.homey.flow.getConditionCard(`${name}_is_on`)
        .registerRunListener(async (args: DeviceArgs) => args.device.getCapabilityValue(capability) === true);
      for (const on of [true, false]) {
        this.homey.flow.getActionCard(`turn_${name}_${on ? 'on' : 'off'}`)
          .registerRunListener(async (args: DeviceArgs) => {
            await args.device.triggerCapabilityListener(capability, on);
          });
      }
    }

    this.homey.flow.getConditionCard('is_online')
      .registerRunListener(async (args: DeviceArgs) => args.device.online);

    // The mode is Homey's own `fan_mode`, with Homey's own cards. The timers
    // have no control on the device screen, only these cards: the card takes
    // hours, the capability counts minutes.
    for (const timer of ['off_timer', 'on_timer']) {
      this.homey.flow.getActionCard(`set_${timer}`)
        .registerRunListener(async (args: TimerArgs) => {
          await args.device.triggerCapabilityListener(`homecom_${timer}`, Math.round(args.hours) * 60);
        });
      this.homey.flow.getConditionCard(`${timer}_is_running`)
        .registerRunListener(async (args: DeviceArgs) =>
          Number(args.device.getCapabilityValue(`homecom_${timer}`)) > 0
        );
    }

    // A timed mode: the purifier's own modes to choose from, and the way back after it.
    this.homey.flow.getActionCard('run_mode_for')
      .registerArgumentAutocompleteListener('mode', async (query: string, args: DeviceArgs) => {
        const text = query.trim().toLowerCase();
        return args.device.modeChoices().filter((mode) => mode.name.toLowerCase().includes(text));
      })
      .registerRunListener(async (args: TimedModeArgs) => {
        await args.device.runModeFor(args.mode.id, Math.round(args.minutes));
      });
    this.homey.flow.getActionCard('end_timed_mode')
      .registerRunListener(async (args: DeviceArgs) => args.device.endTimedMode());
    this.homey.flow.getConditionCard('timed_mode_is_running')
      .registerRunListener(async (args: DeviceArgs) => args.device.timedModeRunning);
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
