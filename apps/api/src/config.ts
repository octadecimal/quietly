export interface AppConfig {
  dataDir: string;
  origins: string[];
  nativeOrigins?: string[];
  secureCookies: boolean;
}

export const CONFIG = Symbol('Quietly configuration');
