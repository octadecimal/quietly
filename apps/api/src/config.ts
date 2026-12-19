export interface AppConfig {
  dataDir: string;
  origins: string[];
  secureCookies: boolean;
  testAccount?: boolean;
  seedActivity?: boolean;
}

export const CONFIG = Symbol('Quietly configuration');
export const TEST_ACCOUNT = {
  id: '66beb451-8395-406b-9e91-c52ece7d236f',
  email: 'test@quietly.test',
};

export const DEMO_USER_ACCOUNT = {
  id: 'a1000001-0000-4000-8000-000000000001',
  email: 'demo@quietly.test',
  username: 'demo',
  password: 'demo',
};
