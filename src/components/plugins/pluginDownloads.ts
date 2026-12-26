/**
 * Where this build's commerce plugin packages are downloaded from, and the
 * names the install steps quote. Two editions of the same plugins exist
 * (scripts/build/pluginEdition.mjs): the Iran region's, and RESPOK's for the
 * International build. Which one a bundle offers is the build brand's
 * (shared/buildBrand.ts): in the RESPOK build `SHIPS_IRAN_KIT` is the literal
 * `false`, so the Iran edition's names below are removed from its bundle.
 * The Iran build and `both` (dev, tests) keep today's packages.
 */
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';

type PerLocale = Record<'en' | 'fa' | 'tr', string>;

export interface OpenCartPackage {
  /** The versions of OpenCart it is for: 4.1.x or 3.0.5.x. */
  opencart: '4.1' | '3.0.5';
  path: string;
}

export interface CommercePluginDownloads {
  /** WordPress plugin (zip whose single folder is the plugin slug). */
  wooCommerceZip: string;
  /** WHMCS addon (extracted into the WHMCS root). */
  whmcsZip: string;
  /** The folder the WHMCS addon adds, as the install step names it. */
  whmcsAddonDir: string;
  /** OpenCart: one package per version it runs on; kept in step with the build script. */
  openCartPackages: readonly OpenCartPackage[];
  /** OpenCart 4.1: the folder of the extension on the shop's server (extension/<code>/). */
  openCartCode: string;
}

function downloadsFor(code: string): CommercePluginDownloads {
  return {
    wooCommerceZip: `/downloads/${code}-woocommerce.zip`,
    whmcsZip: `/downloads/${code}-whmcs.zip`,
    whmcsAddonDir: `modules/addons/${code}/`,
    openCartPackages: [
      { opencart: '4.1', path: `/downloads/opencart/4.1/${code}.ocmod.zip` },
      { opencart: '3.0.5', path: `/downloads/opencart/3.0/${code}-oc3.ocmod.zip` },
    ],
    openCartCode: code,
  };
}

const RESPOK_DOWNLOADS = downloadsFor('respok');

/** The commerce plugin downloads this build offers. */
export const COMMERCE_PLUGIN_DOWNLOADS: CommercePluginDownloads = SHIPS_IRAN_KIT ? downloadsFor('webyar') : RESPOK_DOWNLOADS;

/** The chat widget for a WordPress site that is not a store of ours (plugins/webyar-live-chat). */
export const WORDPRESS_CHAT_ZIP: string = SHIPS_IRAN_KIT ? '/downloads/webyar-live-chat.zip' : '/downloads/respok-live-chat.zip';

/**
 * The store runs the Iran-named build of our plugin on the International
 * edition (`plugin_edition` of the connections API). In the Iran edition that
 * build is the current one.
 */
export const runsPreviousBuild = (pluginEdition?: string | null): boolean => !SHIPS_IRAN_KIT && pluginEdition === 'previous';

/**
 * What each package is called in the shop's own admin, in the languages our
 * packages speak: the set-up steps quote these names, so they must match the
 * packages (plugins/). The WHMCS addon's name in Addon Modules, and its menu
 * entry under Addons, are the same in every language.
 */
export interface CommercePluginNames {
  wooCommerce: PerLocale;
  whmcsAddon: string;
  whmcs: PerLocale;
  openCart: PerLocale;
  /** The module's full name in OpenCart's list of modules. */
  openCartModule: PerLocale;
}

const RESPOK_NAMES: CommercePluginNames = {
  wooCommerce: { en: 'RESPOK', fa: 'RESPOK', tr: 'RESPOK' },
  whmcsAddon: 'RESPOK',
  whmcs: { en: 'RESPOK', fa: 'RESPOK', tr: 'RESPOK' },
  openCart: { en: 'RESPOK', fa: 'RESPOK', tr: 'RESPOK' },
  openCartModule: {
    en: 'RESPOK — AI chat for this store',
    fa: 'RESPOK — گفتگوی هوشمند فروشگاه',
    tr: 'RESPOK — Mağaza için yapay zekâ sohbeti',
  },
};

/** The names this build's packages carry. */
export const COMMERCE_PLUGIN_NAMES: CommercePluginNames = SHIPS_IRAN_KIT
  ? {
      wooCommerce: { en: 'WebYar', fa: 'وب‌یار', tr: 'WebYar' },
      whmcsAddon: 'Web Yar',
      whmcs: { en: 'Web Yar', fa: 'وب‌یار', tr: 'Web Yar' },
      openCart: { en: 'Web Yar', fa: 'وب‌یار', tr: 'Web Yar' },
      openCartModule: {
        en: 'Web Yar — AI chat for this store',
        fa: 'وب‌یار — گفتگوی هوشمند فروشگاه',
        tr: 'Web Yar — Mağaza için yapay zekâ sohbeti',
      },
    }
  : RESPOK_NAMES;
