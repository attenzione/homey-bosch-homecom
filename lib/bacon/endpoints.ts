/** The Bosch cloud's endpoints and login settings, as verified live (docs/cloud.md). */

export const AUTHORIZE_URL = 'https://singlekey-id.com/auth/connect/authorize';
export const TOKEN_URL = 'https://singlekey-id.com/auth/connect/token';
export const CLIENT_ID = '762162C0-FA2D-4540-AE66-6489F189FADC';
/** The browser can't open it; the user copies it from the failed navigation. */
export const REDIRECT_URI = 'com.bosch.tt.dashtt.pointt://app/login';
export const SCOPES = [
  'openid',
  'email',
  'profile',
  'offline_access',
  'pointt.gateway.claiming',
  'pointt.gateway.removal',
  'pointt.gateway.list',
  'pointt.gateway.users',
  'pointt.gateway.resource.dashapp',
  'pointt.castt.flow.token-exchange',
  'bacon',
  'hcc.tariff.read',
];
export const CLAIMING_URL = 'https://claiming.euc1.bacon.bosch-tt-cw.com';
export const BROKER_URL = 'wss://broker.euc1.bacon.bosch-tt-cw.com:443/mqtt';
export const USER_AGENT = 'homey-bosch-homecom';
