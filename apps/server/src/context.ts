import type { Config } from './config';
import type { Crypto } from './crypto';
import type { Db } from './db';
import type { ToolKeys } from './keys';
import type { PlatformServices } from './lti/services';
import type { Work } from './work';

/** Everything the routes need. */
export interface Ctx {
  config: Config;
  db: Db;
  crypto: Crypto;
  keys: ToolKeys;
  services: PlatformServices;
  work: Work;
}
