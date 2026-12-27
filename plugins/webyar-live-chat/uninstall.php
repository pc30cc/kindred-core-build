<?php
/**
 * Removes what the plugin stored: its settings and its two short-lived values.
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

$webyar_live_chat_forget = static function () {
	delete_option( 'webyar_live_chat' );
	delete_transient( 'webyar_live_chat_status' );
	delete_transient( 'webyar_live_chat_welcome' );
};

if ( is_multisite() ) {
	foreach ( get_sites( array( 'fields' => 'ids', 'number' => 0 ) ) as $webyar_live_chat_site ) {
		switch_to_blog( $webyar_live_chat_site );
		$webyar_live_chat_forget();
		restore_current_blog();
	}
} else {
	$webyar_live_chat_forget();
}
