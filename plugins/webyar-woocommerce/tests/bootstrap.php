<?php
/**
 * Minimal PHPUnit bootstrap for the unit tests. These stubs are NOT a
 * WordPress test environment: they exist so the plugin's own logic can be
 * verified without a full WP/WooCommerce install. What the readers and the
 * REST controllers use of WooCommerce is stubbed in tests/support/.
 */

if ( ! defined( 'ABSPATH' ) ) {
	define( 'ABSPATH', __DIR__ . '/' );
}

if ( ! defined( 'AUTH_KEY' ) ) {
	define( 'AUTH_KEY', 'test-auth-key-0123456789abcdef' );
}
if ( ! defined( 'SECURE_AUTH_KEY' ) ) {
	define( 'SECURE_AUTH_KEY', 'test-secure-auth-key-0123456789' );
}
if ( ! defined( 'LOGGED_IN_KEY' ) ) {
	define( 'LOGGED_IN_KEY', 'test-logged-in-key-0123456789ab' );
}

$GLOBALS['__webyar_test_options'] = array();

if ( ! function_exists( 'update_option' ) ) {
	function update_option( string $name, $value, $autoload = true ) {
		$GLOBALS['__webyar_test_options'][ $name ] = $value;
		return true;
	}
}
if ( ! function_exists( 'get_option' ) ) {
	function get_option( string $name, $default = false ) {
		return $GLOBALS['__webyar_test_options'][ $name ] ?? $default;
	}
}
if ( ! function_exists( 'delete_option' ) ) {
	function delete_option( string $name ) {
		unset( $GLOBALS['__webyar_test_options'][ $name ] );
		return true;
	}
}
if ( ! function_exists( 'wp_json_encode' ) ) {
	function wp_json_encode( $data ) {
		return json_encode( $data ); // phpcs:ignore
	}
}

// WordPress time constants the Updater's cache TTLs are written in.
if ( ! defined( 'MINUTE_IN_SECONDS' ) ) {
	define( 'MINUTE_IN_SECONDS', 60 );
}
if ( ! defined( 'HOUR_IN_SECONDS' ) ) {
	define( 'HOUR_IN_SECONDS', 3600 );
}

// WordPress helpers the Updater's URL logic leans on. Deliberately the real
// behaviour, not no-ops: the whole point of UpdaterTest is what these return
// for a hostile value, so a stub that shrugs would test nothing.
if ( ! function_exists( 'wp_parse_url' ) ) {
	function wp_parse_url( string $url, int $component = -1 ) {
		return parse_url( $url, $component );
	}
}
if ( ! function_exists( 'untrailingslashit' ) ) {
	function untrailingslashit( string $value ): string {
		return rtrim( $value, '/\\' );
	}
}
if ( ! function_exists( 'trailingslashit' ) ) {
	function trailingslashit( string $value ): string {
		return untrailingslashit( $value ) . '/';
	}
}
if ( ! function_exists( 'esc_url_raw' ) ) {
	function esc_url_raw( string $url ): string {
		return $url;
	}
}
if ( ! function_exists( 'add_filter' ) ) {
	// Kept in `$GLOBALS['__webyar_test_filters']` by hook; a test that adds
	// some empties it again.
	function add_filter( $hook, $callback, $priority = 10, $args = 1 ) {
		$GLOBALS['__webyar_test_filters'][ $hook ][] = array( $callback, $args );
		return true;
	}
	function remove_filter( $hook, $callback, $priority = 10 ) {
		$GLOBALS['__webyar_test_filters'][ $hook ] = array_values( array_filter(
			$GLOBALS['__webyar_test_filters'][ $hook ] ?? array(),
			static function ( $f ) use ( $callback ) { return $f[0] !== $callback; }
		) );
		return true;
	}
}
if ( ! function_exists( 'add_action' ) ) {
	function add_action( $hook, $callback, $priority = 10, $args = 1 ) { return add_filter( $hook, $callback, $priority, $args ); }
	function do_action( $hook, ...$args ) { apply_filters( $hook, ...( $args ?: array( '' ) ) ); }
}

if ( ! defined( 'WEBYAR_WC_VERSION' ) ) {
	define( 'WEBYAR_WC_VERSION', '1.1.0' );
}
if ( ! defined( 'WEBYAR_WC_FILE' ) ) {
	define( 'WEBYAR_WC_FILE', __DIR__ . '/../webyar-woocommerce.php' );
}
if ( ! defined( 'WEBYAR_WC_URL' ) ) {
	define( 'WEBYAR_WC_URL', 'https://shop.example.com/wp-content/plugins/webyar-woocommerce/' );
}
if ( ! function_exists( 'plugin_basename' ) ) {
	function plugin_basename( string $file ): string {
		return 'webyar-woocommerce/webyar-woocommerce.php';
	}
}
if ( ! function_exists( 'wp_kses_post' ) ) {
	function wp_kses_post( string $value ): string {
		return strip_tags( $value, '<p><a><strong><em><ul><li><br><code>' );
	}
}
if ( ! function_exists( 'is_wp_error' ) ) {
	function is_wp_error( $thing ): bool {
		return $thing instanceof WP_Error;
	}
}
if ( ! class_exists( 'WP_Error' ) ) {
	class WP_Error {
		public $code;
		public function __construct( $code = '' ) { $this->code = $code; }
		public function get_error_code() { return $this->code; }
	}
}
/**
 * The manifest/signature fetches, scripted by each test through $GLOBALS:
 * `__webyar_test_http_by_url[url]` answers that URL, `__webyar_test_http`
 * answers anything else.
 */
if ( ! function_exists( 'wp_safe_remote_get' ) ) {
	function wp_safe_remote_get( string $url, array $args = array() ) {
		$GLOBALS['__webyar_test_fetched'][] = $url;
		$next = $GLOBALS['__webyar_test_http_by_url'][ $url ] ?? $GLOBALS['__webyar_test_http'] ?? null;
		return $next ?? new WP_Error( 'no_response_scripted' );
	}
}
/** The package download WordPress would do, scripted as `__webyar_test_package` (bytes) per test. */
if ( ! function_exists( 'download_url' ) ) {
	function download_url( string $url, int $timeout = 300 ) {
		$GLOBALS['__webyar_test_downloaded'][] = $url;
		if ( ! isset( $GLOBALS['__webyar_test_package'] ) ) {
			return new WP_Error( 'http_404' );
		}
		$file = tempnam( sys_get_temp_dir(), 'wywc' );
		file_put_contents( $file, $GLOBALS['__webyar_test_package'] );
		return $file;
	}
}
if ( ! function_exists( 'wp_delete_file' ) ) {
	function wp_delete_file( string $file ): void {
		if ( is_file( $file ) ) {
			unlink( $file );
		}
	}
}
if ( ! function_exists( 'current_user_can' ) ) {
	function current_user_can( string $capability ): bool {
		return in_array( $capability, $GLOBALS['__webyar_test_caps'] ?? array(), true );
	}
}
if ( ! function_exists( 'esc_html' ) ) {
	function esc_html( string $text ): string {
		return htmlspecialchars( $text, ENT_QUOTES, 'UTF-8' );
	}
}

// A throwaway release key: the updater verifies against it instead of the
// real one (the wp-config.php override staging sites use).
$GLOBALS['__webyar_test_release_key'] = sodium_crypto_sign_keypair();
if ( ! defined( 'WEBYAR_UPDATE_PUBLIC_KEY' ) ) {
	define( 'WEBYAR_UPDATE_PUBLIC_KEY', base64_encode( sodium_crypto_sign_publickey( $GLOBALS['__webyar_test_release_key'] ) ) );
}
/** Signs a manifest body like the release host does (base64 detached Ed25519). */
function webyar_test_sign( string $body, ?string $secret_key = null ): string {
	return base64_encode( sodium_crypto_sign_detached( $body, $secret_key ?? sodium_crypto_sign_secretkey( $GLOBALS['__webyar_test_release_key'] ) ) );
}
if ( ! function_exists( 'wp_remote_retrieve_response_code' ) ) {
	function wp_remote_retrieve_response_code( $response ) {
		return is_array( $response ) ? ( $response['response']['code'] ?? 0 ) : 0;
	}
}
if ( ! function_exists( 'wp_remote_retrieve_body' ) ) {
	function wp_remote_retrieve_body( $response ) {
		return is_array( $response ) ? ( $response['body'] ?? '' ) : '';
	}
}
$GLOBALS['__webyar_test_transients'] = array();
if ( ! function_exists( 'get_site_transient' ) ) {
	function get_site_transient( string $key ) {
		return $GLOBALS['__webyar_test_transients'][ $key ] ?? false;
	}
}
if ( ! function_exists( 'set_site_transient' ) ) {
	function set_site_transient( string $key, $value, $ttl = 0 ): bool {
		$GLOBALS['__webyar_test_transients'][ $key ] = $value;
		return true;
	}
}
if ( ! function_exists( 'delete_site_transient' ) ) {
	function delete_site_transient( string $key ): bool {
		unset( $GLOBALS['__webyar_test_transients'][ $key ] );
		return true;
	}
}
if ( ! function_exists( 'has_filter' ) ) {
	function has_filter( string $hook ): bool { return ! empty( $GLOBALS['__webyar_test_filters'][ $hook ] ); }
}
if ( ! function_exists( 'wp_set_current_user' ) ) {
	function wp_set_current_user( int $id ): void { $GLOBALS['__webyar_test_user'] = $id; }
	function get_current_user_id(): int { return $GLOBALS['__webyar_test_user'] ?? 0; }
}
if ( ! function_exists( 'apply_filters' ) ) {
	function apply_filters( string $hook, $value, ...$rest ) {
		foreach ( $GLOBALS['__webyar_test_filters'][ $hook ] ?? array() as $filter ) {
			$value = call_user_func_array( $filter[0], array_slice( array_merge( array( $value ), $rest ), 0, $filter[1] ) );
		}
		return $value;
	}
}

// Style registration, recorded rather than performed — what the plugins
// screen test asserts is which CSS was handed to WordPress.
$GLOBALS['__webyar_test_styles'] = array();
if ( ! function_exists( 'wp_register_style' ) ) {
	function wp_register_style( string $handle, $src, array $deps = array(), $ver = false ): bool {
		$GLOBALS['__webyar_test_styles'][ $handle ] = array( 'src' => $src, 'inline' => array() );
		return true;
	}
}
if ( ! function_exists( 'wp_enqueue_style' ) ) {
	function wp_enqueue_style( string $handle ): void {
		$GLOBALS['__webyar_test_styles'][ $handle ]['enqueued'] = true;
	}
}
if ( ! function_exists( 'wp_add_inline_style' ) ) {
	function wp_add_inline_style( string $handle, string $css ): bool {
		$GLOBALS['__webyar_test_styles'][ $handle ]['inline'][] = $css;
		return true;
	}
}
if ( ! function_exists( 'get_user_locale' ) ) {
	function get_user_locale(): string { return $GLOBALS['__webyar_test_locale'] ?? 'en_US'; }
}
if ( ! function_exists( '__' ) ) {
	function __( string $text, string $domain = '' ): string { return $text; }
}

require_once __DIR__ . '/../src/Support/Version.php';
require_once __DIR__ . '/../src/Support/Logger.php';
require_once __DIR__ . '/../src/Auth/RequestSigner.php';
require_once __DIR__ . '/../src/Auth/CredentialStore.php';
require_once __DIR__ . '/../src/Auth/PairingService.php';
require_once __DIR__ . '/../src/Support/Updater.php';
foreach ( array( 'CartAuthorization', 'CartLedger', 'StoreCart', 'CartEndpoint' ) as $webyar_test_class ) {
	require_once __DIR__ . "/../src/Cart/$webyar_test_class.php";
}
require_once __DIR__ . '/../src/Admin/PluginsScreen.php';
