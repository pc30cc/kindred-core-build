import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { bridgeProviders as all, internationalBridgeProviders, type BridgeAllowedProvider } from '../../../shared/widgetBridge';

// The deployment's brand is independent of the operator's language.
export const bridgeProviders: readonly BridgeAllowedProvider[] = SHIPS_IRAN_KIT ? all : internationalBridgeProviders;
export const defaultSiteList: BridgeAllowedProvider = SHIPS_IRAN_KIT ? 'goftino' : 'crisp';
