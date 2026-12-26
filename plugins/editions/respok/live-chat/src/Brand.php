<?php
namespace Respok\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * What differs between the two brands this plugin is built for, beside the
 * names: plugins/editions/ holds the other brand's copy of this file.
 */
final class Brand {

	const SITE_URL = 'https://respok.app';
	const APP_URL  = 'https://app.respok.app';
	const API_URL  = 'https://api.respok.app';

	/** The mark, drawn by the admin menu in its own colours. */
	const MARK_VIEWBOX = '-11 -14 130 130';
	const MARK_PATH    = 'M23 0H41A23 23 0 0 1 41 46H5A5 5 0 0 1 0 41V23A23 23 0 0 1 23 0ZM43 56H85A23 23 0 0 1 108 79V97A5 5 0 0 1 103 102H43A23 23 0 0 1 43 56Z';
}
