/**
 * What the cloud source offers the app. It speaks the property names of
 * docs/cloud.md (Properties) and decodes the cloud's wire format; the Homey
 * devices map those properties to capabilities.
 */

import type { EventEmitter } from 'node:events';

import type { Family } from './families.js';

/** A property value. */
export type Value = string | number | boolean;

/** Property name → value; a partial state carries only what changed. */
export type PartialState = Record<string, Value>;

export interface DeviceNetwork {
  name?: string;
  signal?: string;
  mac?: string;
}

/** A device as the cloud describes it. */
export interface SourceDevice {
  /** The device's serial, the key it is addressed by. */
  serial: string;
  family: Family;
  /** Where it comes from, for logs ("Bosch cloud"). */
  ref: string;
  /** The model name, such as "Air 4000i". */
  model: string;
  /** The Wi-Fi module's hardware version, such as "G10-3"; the Bosch app shows this one. */
  hardware?: string;
  /** The Wi-Fi module's firmware version, such as "1.0.1"; the Bosch app shows this one, not the mainboard's. */
  firmware?: string;
  /** The Wi-Fi the device is on, as the Bosch app shows it: the network's name, the signal ("Excellent") and the MAC address. */
  network?: DeviceNetwork;
  /** The properties the cloud provides for this device. */
  properties: readonly string[];
  /** The `fan_mode` values, in docs/cloud.md's order. */
  fanModes: readonly string[];
}

export type SourceState = 'stopped' | 'starting' | 'running' | 'error';

export interface SourceStatus {
  state: SourceState;
  /** The latest problem, for the settings page. */
  message?: string;
}

export interface SourceEvents {
  /** A device was found, or its description changed. */
  device: [device: SourceDevice];
  removed: [serial: string];
  /** Values that changed. */
  state: [serial: string, state: PartialState];
  availability: [serial: string, available: boolean];
  /**
   * The device's own `online` flag (`topics/info`) changed, or arrived for the first
   * time. Unlike `availability`, the link to the cloud dropping doesn't change it.
   */
  online: [serial: string, online: boolean];
  status: [];
}

/** A write that was refused or failed; the message says why (docs/cloud.md, Writes). */
export class WriteError extends Error {
  override name = 'WriteError';
}

export interface DeviceSource extends EventEmitter<SourceEvents> {
  readonly kind: 'cloud';
  readonly status: SourceStatus;
  start(): void;
  stop(): Promise<void>;
  devices(): SourceDevice[];
  /** The latest known values of a device; empty when unknown. */
  state(serial: string): PartialState;
  available(serial: string): boolean;
  /** The device's own `online` flag; undefined until the cloud has sent it. */
  online(serial: string): boolean | undefined;
  /** Writes one property and resolves once the device confirms it; rejects with a WriteError. */
  set(serial: string, property: string, value: Value): Promise<void>;
  /** Reads the device's state again; changes arrive as `state` events. */
  refresh(serial: string): Promise<void>;
}
