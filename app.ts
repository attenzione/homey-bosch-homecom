import Homey from 'homey';

/** The Bosch HomeCom Easy app. It has no devices yet. */
export default class BoschApp extends Homey.App {
  override async onInit(): Promise<void> {
    this.log('Bosch HomeCom started');
  }
}
