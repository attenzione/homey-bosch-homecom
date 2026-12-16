import Homey from 'homey';

import type BoschApp from '#app';
import type { CloudSource } from '#lib/bacon/source.js';
import type { PartialState, SourceDevice } from '#lib/bacon/types.js';
import {
  capabilitiesFor,
  capabilityValues,
  DEFAULT_MODES,
  deviceClassFor,
  modeValues,
  propertyWrite,
  PURIFIER_CAPABILITIES,
  SWITCH_CARDS,
} from '#lib/homey/purifier-map.js';

/**
 * One Bosch air purifier. It only translates: the cloud source's property
 * changes become capability values (lib/homey/purifier-map.ts), and a
 * capability change becomes a property write, which resolves once the
 * purifier confirms it or fails with the reason.
 */
export default class PurifierDevice extends Homey.Device {
  #source!: CloudSource;
  #serial = '';
  readonly #listening = new Set<string>();
  /** The switches' values as the purifier last reported them, for their Flow triggers. */
  readonly #reported = new Map<string, unknown>();
  /** The purifier's own online flag as last reported, for its Flow triggers. */
  #online?: boolean;
  readonly #unsubscribes: (() => void)[] = [];

  /** The purifier's own online flag, as the "went offline" and "came back online" triggers read it. */
  get online(): boolean {
    return this.#source.online(this.#serial) === true;
  }

  override async onInit(): Promise<void> {
    const app = this.homey.app as BoschApp;
    this.#source = app.source;
    this.#serial = String((this.getData() as { id?: unknown }).id);

    this.#listen();
    this.#online = this.#source.online(this.#serial);
    this.#subscribe();

    // A failure here is logged rather than thrown: Homey would show a thrown
    // error as the device's unavailable message, in place of the real state.
    await this.#applyClass(this.getSetting('device_class')).catch(this.#fail);
    const described = this.#source.devices().find((d) => d.serial === this.#serial);
    if (described) await this.#describe(described).catch(this.#fail);
    await this.#apply(this.#source.state(this.#serial)).catch(this.#fail);
    await this.#updateAvailability();
  }

  /** The "Device class" setting: a failure rejects the save, and Homey shows the reason. */
  override async onSettings(
    { newSettings, changedKeys }: { newSettings: Record<string, unknown>; changedKeys: string[] },
  ): Promise<void> {
    if (changedKeys.includes('device_class')) await this.#applyClass(newSettings.device_class);
  }

  /** Gives the device the class its setting asks for; Homey's Schedules list fans in their own group. */
  async #applyClass(setting: unknown): Promise<void> {
    const deviceClass = deviceClassFor(setting);
    if (this.getClass() === deviceClass) return;
    this.log(`Device class ${this.getClass()} → ${deviceClass}`);
    await this.setClass(deviceClass);
  }

  override async onUninit(): Promise<void> {
    this.#unsubscribeAll();
  }

  override async onDeleted(): Promise<void> {
    this.#unsubscribeAll();
  }

  #subscribe(): void {
    const source = this.#source;
    const mine = (serial: string) => serial === this.#serial;
    const onDevice = (device: SourceDevice) => {
      if (mine(device.serial)) void this.#describe(device).then(() => this.#updateAvailability()).catch(this.#fail);
    };
    const onState = (serial: string, state: PartialState) => {
      if (mine(serial)) void this.#apply(state).catch(this.#fail);
    };
    const onAvailability = (serial: string) => {
      if (mine(serial)) void this.#updateAvailability().catch(this.#fail);
    };
    const onRemoved = (serial: string) => {
      if (mine(serial)) void this.#updateAvailability().catch(this.#fail);
    };
    const onOnline = (serial: string, online: boolean) => {
      if (mine(serial)) void this.#triggerOnline(online).catch(this.#fail);
    };
    const onStatus = () => void this.#updateAvailability().catch(this.#fail);
    source.on('device', onDevice);
    source.on('state', onState);
    source.on('availability', onAvailability);
    source.on('removed', onRemoved);
    source.on('online', onOnline);
    source.on('status', onStatus);
    this.#unsubscribes.push(
      () => source.off('device', onDevice),
      () => source.off('state', onState),
      () => source.off('availability', onAvailability),
      () => source.off('removed', onRemoved),
      () => source.off('online', onOnline),
      () => source.off('status', onStatus),
    );
  }

  #unsubscribeAll(): void {
    for (const unsubscribe of this.#unsubscribes.splice(0)) unsubscribe();
  }

  readonly #fail = (err: unknown) => this.error(err);

  /** A listener for every capability the device has; added capabilities get theirs in #describe. */
  #listen(): void {
    for (const capability of PURIFIER_CAPABILITIES) {
      if (!this.hasCapability(capability) || this.#listening.has(capability)) continue;
      if (!propertyWrite(capability, true)) continue;
      this.#listening.add(capability);
      this.registerCapabilityListener(capability, async (value: unknown) => {
        const write = propertyWrite(capability, value);
        if (write) await this.#source.set(this.#serial, write.property, write.value);
      });
    }
  }

  /** Brings the capabilities in line with what the cloud says this purifier has. */
  async #describe(device: SourceDevice): Promise<void> {
    const wanted = capabilitiesFor(device.properties);
    for (const capability of PURIFIER_CAPABILITIES) {
      if (wanted.includes(capability) && !this.hasCapability(capability)) {
        this.log(`Adding ${capability}`);
        await this.addCapability(capability);
      } else if (!wanted.includes(capability) && this.hasCapability(capability)) {
        this.log(`Removing ${capability}`);
        await this.removeCapability(capability);
        this.#listening.delete(capability);
      }
    }
    this.#listen();
    await this.#setModes(device.fanModes);
    // A capability added here gets its value now, not at the property's next change.
    await this.#apply(this.#source.state(this.#serial));
    await this.setSettings({
      model: device.model,
      serial: device.serial,
      ...(device.firmware ? { firmware: device.firmware } : {}),
      ...(device.hardware ? { hardware: device.hardware } : {}),
      ...(device.network?.name ? { wifi_network: device.network.name } : {}),
      ...(device.network?.signal ? { wifi_signal: device.network.signal } : {}),
      ...(device.network?.mac ? { wifi_mac: device.network.mac } : {}),
    }).catch(this.#fail);
  }

  /** A model whose speeds aren't low/medium/high gets its own mode list. */
  async #setModes(fanModes: readonly string[]): Promise<void> {
    if (!this.hasCapability('fan_mode')) return;
    const modes = modeValues(fanModes);
    if (JSON.stringify(this.#modeIds()) === JSON.stringify(modes)) return;
    await this.setCapabilityOptions('fan_mode', {
      values: modes.map((id) => ({ id, title: { en: this.#modeTitle(id) } })),
    });
  }

  #modeTitle(id: string): string {
    const known = this.homey.__(`mode.${id}`);
    return known && known !== `mode.${id}` ? known : this.homey.__('mode.speed', { speed: id });
  }

  /**
   * The modes `fan_mode` lists now: the device's own list from #setModes,
   * else the driver's. Homey throws "Invalid Capability" when a capability has
   * no options set on the device, which is the usual case here.
   */
  #modeIds(): readonly string[] {
    try {
      const options = this.getCapabilityOptions('fan_mode') as { values?: { id: string }[] } | undefined;
      return options?.values?.map((v) => v.id) ?? DEFAULT_MODES;
    } catch {
      return DEFAULT_MODES;
    }
  }

  async #apply(state: PartialState): Promise<void> {
    for (const [capability, value] of capabilityValues(state)) {
      if (!this.hasCapability(capability)) continue;
      await this.setCapabilityValue(capability, value).catch(this.#fail);
      await this.#triggerSwitch(capability, value);
    }
  }

  /**
   * Fires a switch's "turned on" or "turned off" card when the purifier
   * reports a change, whether made here, on the purifier or in the Bosch app.
   * The first report after start fires nothing.
   */
  async #triggerSwitch(capability: string, value: unknown): Promise<void> {
    const name = capability.replace(/^homecom_/, '');
    if (!SWITCH_CARDS.includes(name)) return;
    const before = this.#reported.get(capability);
    this.#reported.set(capability, value);
    if (before === undefined || before === value) return;
    await this.homey.flow.getDeviceTriggerCard(`${name}_turned_${value === true ? 'on' : 'off'}`)
      .trigger(this)
      .catch(this.#fail);
  }

  /**
   * Fires "went offline" or "came back online" when the purifier's own online
   * flag changes. The first report after start fires nothing, and neither does
   * the link to the cloud dropping: that doesn't change the flag.
   */
  async #triggerOnline(online: boolean): Promise<void> {
    const before = this.#online;
    this.#online = online;
    if (before === undefined || before === online) return;
    this.log(online ? 'The purifier came back online' : 'The purifier went offline');
    await this.homey.flow.getDeviceTriggerCard(online ? 'came_online' : 'went_offline').trigger(this);
  }

  async #updateAvailability(): Promise<void> {
    const source = this.#source;
    const app = this.homey.app as BoschApp;
    if (!app.auth.loggedIn) {
      await this.setUnavailable(this.homey.__('device.sign_in'));
    } else if (source.available(this.#serial)) {
      await this.setAvailable();
    } else if (source.status.state !== 'running') {
      await this.setUnavailable(source.status.message ?? this.homey.__('device.connecting'));
    } else if (!source.devices().some((d) => d.serial === this.#serial)) {
      await this.setUnavailable(this.homey.__('device.waiting'));
    } else {
      await this.setUnavailable(this.homey.__('device.offline'));
    }
  }
}
