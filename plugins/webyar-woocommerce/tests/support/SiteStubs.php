<?php
/**
 * A WordPress site for the tests that cross several classes: its address is
 * the `home` option, requests it sends land in `$GLOBALS['__webyar_test_posts']`
 * and a redirect ends the action with WebYarTestRedirect.
 */
require_once __DIR__ . '/ProductStubs.php';

if ( ! class_exists( 'WebYarTestRedirect' ) ) {
	class WebYarTestRedirect extends RuntimeException {}
}

if ( ! function_exists( 'home_url' ) ) {
	function home_url( string $path = '' ): string { return rtrim( (string) get_option( 'home', 'https://shop.example.com' ), '/' ) . $path; }
	function admin_url( string $path = '' ): string { return home_url( '/wp-admin/' . $path ); }
	function add_query_arg( array $args, string $url ): string { return $url . '?' . http_build_query( $args ); }
	function wp_redirect( string $url ): void { throw new WebYarTestRedirect( $url ); }
	function check_admin_referer( $action = -1 ): bool { return true; }
	function wp_remote_post( string $url, array $args = array() ) {
		$GLOBALS['__webyar_test_posts'][] = array( 'url' => $url ) + $args;
		return $GLOBALS['__webyar_test_post_answer'] ?? array( 'response' => array( 'code' => 200 ), 'body' => '{}' );
	}
	/** The same, to an address somebody typed in: WordPress refuses private ones here. */
	function wp_safe_remote_post( string $url, array $args = array() ) { return wp_remote_post( $url, $args ); }
	function wp_unslash( $value ) { return is_string( $value ) ? stripslashes( $value ) : $value; }
	function wp_get_current_user() { return (object) array( 'user_email' => 'a@example.com', 'display_name' => 'A', 'user_login' => 'a' ); }
	function get_user_meta( $id, $key, $single = false ) { return ''; }
	function esc_url( string $url ): string { return $url; }
	function esc_attr( string $text ): string { return esc_html( $text ); }
	function esc_html__( string $text, string $domain = '' ): string { return esc_html( $text ); }
	function esc_html_e( string $text, string $domain = '' ): void { echo esc_html( $text ); }
	function esc_js( string $text ): string { return addslashes( $text ); }
	function get_current_screen() { return (object) array( 'id' => $GLOBALS['__webyar_test_screen'] ?? 'dashboard' ); }
	function is_rtl(): bool { return false; }
	function wp_nonce_field( $action = -1 ): void {}
	function checked( $value ): void { echo $value ? 'checked' : ''; }
	function wp_die( $message = '' ) { throw new RuntimeException( (string) $message ); }
}

if ( ! function_exists( 'is_product' ) ) {
	/** The page being viewed is this product's, when one is set. */
	function is_product(): bool { return isset( $GLOBALS['__webyar_test_product_page'] ); }
	function get_queried_object_id(): int { return (int) ( $GLOBALS['__webyar_test_product_page'] ?? 0 ); }
}
if ( ! class_exists( 'WC_AJAX' ) ) {
	class WC_AJAX {
		public static function get_endpoint( string $request = '' ): string { return '/?wc-ajax=' . $request; }
	}
}

require_once __DIR__ . '/../../src/Support/Capabilities.php';
require_once __DIR__ . '/../../src/Support/WidgetLoader.php';
require_once __DIR__ . '/../../src/Commerce/CustomerReader.php';
require_once __DIR__ . '/../../src/Identity/CustomerContext.php';
require_once __DIR__ . '/../../src/Auth/ReplayGuard.php';
require_once __DIR__ . '/../../src/Rest/Router.php';
require_once __DIR__ . '/../../src/Events/EventDelivery.php';
require_once __DIR__ . '/../../src/Admin/DiagnosticsPage.php';
require_once __DIR__ . '/../../src/Admin/SettingsPage.php';
require_once __DIR__ . '/../../src/Admin/ConnectionController.php';

/** Connects the shop at $address, the way pairing stores it. */
function webyar_test_connect( string $address = 'https://shop.example.com' ): void {
	\WebYar\WooCommerce\Auth\CredentialStore::save( array(
		'installation_id'     => 'inst-1',
		'workspace_id'        => 'ws-1',
		'connection_id'       => 'conn-1',
		'store_id'            => $address,
		'protocol_version'    => 'webyar-commerce/1',
		'installation_secret' => 'secret-1',
		'capabilities'        => array(),
		'approved_origin'     => $address,
		'created_at'          => 1,
		'rotated_at'          => null,
	) );
	update_option( 'webyar_wc_settings', array( 'app_url' => 'https://app.example.com', 'auto_widget' => true ) );
}

/** Runs the queued deliveries, as Action Scheduler does in a later request, and returns the events that were sent. */
function webyar_test_deliver(): array {
	$queue                          = $GLOBALS['__webyar_test_queue'];
	$GLOBALS['__webyar_test_queue'] = array();
	$GLOBALS['__webyar_test_posts'] = array();
	foreach ( $queue as $event ) {
		( new \WebYar\WooCommerce\Events\EventDelivery() )->handle( $event );
	}
	return array_map( static function ( $post ) { return json_decode( $post['body'], true ); }, $GLOBALS['__webyar_test_posts'] );
}
