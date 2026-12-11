/**
 * The app's Web API, for its settings page only: the Bosch account's status,
 * the login and the logout. Only users of this Homey reach these endpoints.
 */

import type Homey from 'homey';

import type BoschApp from './app.js';

type HomeyInstance = Homey.App['homey'];

const app = (homey: HomeyInstance): BoschApp => homey.app as BoschApp;

function field(body: unknown, key: string): string {
  const value = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
  return typeof value === 'string' ? value : '';
}

export default {
  /** `GET /status` */
  async getStatus({ homey }: { homey: HomeyInstance }) {
    return app(homey).status();
  },

  /** `POST /login`: starts a login and returns the Bosch sign-in URL. */
  async beginLogin({ homey }: { homey: HomeyInstance }) {
    return { url: app(homey).beginLogin() };
  },

  /** `POST /login/complete` with `{ redirect }`: the URL the sign-in ended on. */
  async completeLogin({ homey, body }: { homey: HomeyInstance; body: unknown }) {
    await app(homey).completeLogin(field(body, 'redirect'));
    return app(homey).status();
  },

  /** `POST /logout` */
  async logout({ homey }: { homey: HomeyInstance }) {
    app(homey).logout();
    return app(homey).status();
  },
};
