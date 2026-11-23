import { writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { validateAppConfig, type AppConfig } from './config.js';

// `inventory-doctor init`: interactively build inventory-doctor.json.
//
// Credentials are never typed into the file. For each secret the user names an
// environment variable, and the config stores "env:VAR_NAME" (the form
// resolveSecret already understands), so the generated file is safe to commit.

// Returns the user's answer, or null once input has ended (EOF).
export type Ask = (question: string) => Promise<string | null>;

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOURCE_TYPES = ['shopify', 'woocommerce', 'bigcommerce', 'ebay', 'done'] as const;
type SourceType = (typeof SOURCE_TYPES)[number];
const MAX_ATTEMPTS = 5;

export interface InitOptions {
  path: string;
  force?: boolean;
  ask: Ask;
  log: (line: string) => void;
}

// Ask until `accept` returns a value. An empty answer takes the default when
// there is one. EOF takes the default or fails: a half-finished config must
// never be written.
async function prompt<T>(
  opts: InitOptions,
  question: string,
  accept: (answer: string) => T | undefined,
  fallback?: string,
): Promise<T> {
  const label = fallback === undefined ? question : `${question} [${fallback}]`;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const raw = await opts.ask(`${label}: `);
    if (raw === null) {
      if (fallback !== undefined) {
        const value = accept(fallback);
        if (value !== undefined) return value;
      }
      throw new Error('Input ended before init finished; nothing was written.');
    }
    const answer = raw.trim() === '' && fallback !== undefined ? fallback : raw.trim();
    const value = answer === '' ? undefined : accept(answer);
    if (value !== undefined) return value;
    opts.log('  Invalid answer, try again.');
  }
  throw new Error(`Too many invalid answers for "${question}"; nothing was written.`);
}

const text = (answer: string): string => answer;
const envName = (answer: string): string | undefined => (ENV_NAME_RE.test(answer) ? answer : undefined);
const yesNo = (answer: string): boolean | undefined =>
  /^(y|yes)$/i.test(answer) ? true : /^(n|no)$/i.test(answer) ? false : undefined;

function oneOf<T extends string>(allowed: readonly T[]): (answer: string) => T | undefined {
  return (answer) => allowed.find((a) => a === answer.toLowerCase());
}

const upperSnake = (name: string): string => name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();

export interface InitResult {
  config: AppConfig;
  envVars: string[]; // every environment variable the config expects to be set
}

export async function buildConfigInteractively(opts: InitOptions): Promise<InitResult> {
  const config: AppConfig = { stores: [] };
  const envVars: string[] = [];
  const usedNames = new Set<string>();

  const secret = async (label: string, fallback: string): Promise<string> => {
    const name = await prompt(opts, `  Environment variable holding the ${label}`, envName, fallback);
    envVars.push(name);
    return `env:${name}`;
  };
  const sourceName = async (kind: string): Promise<string> =>
    prompt(opts, `  Name for this ${kind} source (used as ${kind === 'Shopify' ? 'store' : 'prefix'}:<name>)`, (answer) => {
      if (usedNames.has(answer)) {
        opts.log(`  "${answer}" is already used; source names must be unique.`);
        return undefined;
      }
      usedNames.add(answer);
      return answer;
    });

  opts.log('Add the stores you want to compare. Secrets are NOT stored in the file: you name');
  opts.log('an environment variable for each one and set it yourself.');

  for (;;) {
    const type: SourceType = await prompt(
      opts,
      `Add a source (${SOURCE_TYPES.join(' / ')})`,
      oneOf(SOURCE_TYPES),
      'done',
    );
    if (type === 'done') break;

    if (type === 'shopify') {
      const name = await sourceName('Shopify');
      const domain = await prompt(opts, '  Shop domain (e.g. my-store.myshopify.com)', (a) => (/\.myshopify\.com$/i.test(a) ? a : undefined));
      const auth = await prompt(opts, '  Auth mode (token / client / oauth)', oneOf(['token', 'client', 'oauth'] as const), 'token');
      const prefix = upperSnake(name);
      if (auth === 'token') {
        config.stores.push({ name, domain, accessToken: await secret('access token (shpat_...)', `${prefix}_TOKEN`) });
      } else if (auth === 'client') {
        const clientId = await secret('client id', `${prefix}_CLIENT_ID`);
        const clientSecret = await secret('client secret', `${prefix}_CLIENT_SECRET`);
        config.stores.push({ name, domain, clientId, clientSecret });
      } else {
        config.stores.push({ name, domain, oauth: true });
        opts.log(`  Remember to run: inventory-doctor auth ${domain} --client-id ... --client-secret ...`);
      }
    } else if (type === 'woocommerce') {
      const name = await sourceName('WooCommerce');
      const baseUrl = await prompt(opts, '  Store URL (must start with https://)', (a) => (a.startsWith('https://') ? a : undefined));
      const prefix = upperSnake(name);
      const consumerKey = await secret('consumer key', `${prefix}_CK`);
      const consumerSecret = await secret('consumer secret', `${prefix}_CS`);
      (config.woocommerce ??= []).push({ name, baseUrl, consumerKey, consumerSecret });
    } else if (type === 'bigcommerce') {
      const name = await sourceName('BigCommerce');
      const storeHash = await prompt(opts, '  Store hash (the abc123 in api.bigcommerce.com/stores/abc123)', (a) => (/^[a-z0-9]+$/i.test(a) ? a : undefined));
      const accessToken = await secret('API access token', `${upperSnake(name)}_TOKEN`);
      (config.bigcommerce ??= []).push({ name, storeHash, accessToken });
    } else {
      const name = await sourceName('eBay');
      const prefix = upperSnake(name);
      const clientId = await secret('app client id', `${prefix}_CLIENT_ID`);
      const clientSecret = await secret('app client secret', `${prefix}_CLIENT_SECRET`);
      const refreshToken = await secret('OAuth refresh token', `${prefix}_REFRESH_TOKEN`);
      const sandbox = await prompt(opts, '  Use the eBay sandbox? (y/n)', yesNo, 'n');
      (config.ebay ??= []).push({ name, clientId, clientSecret, refreshToken, ...(sandbox ? { sandbox: true } : {}) });
    }
  }

  const relationship = await prompt(
    opts,
    'Do your sources share one stock pool? (unknown / shared / independent)',
    oneOf(['unknown', 'shared', 'independent'] as const),
    'unknown',
  );
  const allowBackorders = await prompt(opts, 'Do you intentionally sell on backorder? (y/n)', yesNo, 'n');
  config.rules = { inventoryRelationship: relationship, allowBackorders };

  return { config, envVars: [...new Set(envVars)] };
}

// Interactive entry point: ask, validate, then write. Refuses to overwrite an
// existing file unless force is set.
export async function runInit(opts: InitOptions): Promise<InitResult> {
  if (existsSync(opts.path) && opts.force !== true) {
    throw new Error(`${opts.path} already exists; refusing to overwrite. Pass --force to replace it.`);
  }
  const result = await buildConfigInteractively(opts);
  // Validate before touching the disk so a bad answer can never leave a broken file.
  validateAppConfig(result.config, opts.path);
  await writeFile(opts.path, `${JSON.stringify(result.config, null, 2)}\n`, {
    encoding: 'utf8',
    flag: opts.force === true ? 'w' : 'wx',
  });
  opts.log(`Wrote ${opts.path}`);
  if (result.envVars.length > 0) {
    opts.log('Set these environment variables before running a diff:');
    for (const name of result.envVars) opts.log(`  export ${name}=...`);
  }
  opts.log('Next: inventory-doctor diff --store <name> --csv export.csv');
  return result;
}
