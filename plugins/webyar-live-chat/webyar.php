<?php
/**
 * Plugin Name:       WebYar
 * Plugin URI:        https://webyar.ai/download#wordpress
 * Description:       Add the WebYar chat to your website: answer visitors live, let the AI agent help, and open the chat from any button or link.
 * Version:           1
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            WebYar
 * Author URI:        https://webyar.ai
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       webyar
 * Domain Path:       /languages
 *
 * Shows the chat widget of a WebYar workspace; the store connection
 * (products, orders) is the other plugin, WebYar for WooCommerce.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

// The first package had another folder (webyar-live-chat): while it is still active beside this one, it alone runs.
if ( defined( 'WEBYAR_LIVE_CHAT_VERSION' ) ) {
	return;
}

define( 'WEBYAR_LIVE_CHAT_VERSION', '1' );
define( 'WEBYAR_LIVE_CHAT_FILE', __FILE__ );
define( 'WEBYAR_LIVE_CHAT_DIR', plugin_dir_path( __FILE__ ) );
define( 'WEBYAR_LIVE_CHAT_URL', plugin_dir_url( __FILE__ ) );

spl_autoload_register(
	function ( $class_name ) {
		$prefix = 'WebYar\\LiveChat\\';
		if ( 0 !== strpos( $class_name, $prefix ) ) {
			return;
		}
		$path = WEBYAR_LIVE_CHAT_DIR . 'src/' . str_replace( '\\', '/', substr( $class_name, strlen( $prefix ) ) ) . '.php';
		if ( file_exists( $path ) ) {
			require $path;
		}
	}
);

add_action(
	'init',
	function () {
		// The languages the package carries. On WordPress.org they come from translate.wordpress.org too.
		load_plugin_textdomain( 'webyar', false, dirname( plugin_basename( WEBYAR_LIVE_CHAT_FILE ) ) . '/languages' ); // phpcs:ignore PluginCheck.CodeAnalysis.DiscouragedFunctions.load_plugin_textdomainFound -- also installed from our own site, where WordPress loads no translation by itself.
	},
	5
);

( new \WebYar\LiveChat\Frontend() )->register();
( new \WebYar\LiveChat\OpenButton() )->register();
if ( is_admin() ) {
	( new \WebYar\LiveChat\Admin\Page() )->register();
	( new \WebYar\LiveChat\Admin\PluginsScreen() )->register();
}

register_activation_hook(
	WEBYAR_LIVE_CHAT_FILE,
	function ( $network_wide ) {
		if ( ! $network_wide ) {
			// Read once by Admin\Page, which opens the settings after a single activation.
			set_transient( 'webyar_live_chat_welcome', 1, MINUTE_IN_SECONDS );
		}
	}
);
