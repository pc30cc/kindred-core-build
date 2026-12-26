<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * What differs between the two brands this plugin is built for, beside the
 * names: plugins/editions/ holds the other brand's copy of this file.
 */
final class Brand {

	const SITE_URL = 'https://webyar.ai';
	const APP_URL  = 'https://app.webyar.ai';
	const API_URL  = 'https://api.webyar.ai';

	/** The mark, drawn by the admin menu in its own colours. */
	const MARK_VIEWBOX = '-2 -2 104 104';
	const MARK_PATH    = 'M79.71 44.57A30 30 0 0 0 29.93 18.1A30 30 0 0 0 51.05 70.37A18.75 18.75 0 0 0 32.97 88.57A1.05 1.05 0 0 1 32 89.58A52.5 52.5 0 0 0 79.71 44.57ZM37.4 35.29L42.5 40.39L37.4 45.49L32.3 40.39ZM50 35.29L55.1 40.39L50 45.49L44.9 40.39ZM62.6 35.29L67.7 40.39L62.6 45.49L57.5 40.39Z';
}
