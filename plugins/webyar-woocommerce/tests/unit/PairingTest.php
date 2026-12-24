<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Admin\ConnectionController;
use WebYar\WooCommerce\Auth\PairingService;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * Connecting tells Web Yar where the shop's REST API answers: its origin, the
 * folder WordPress is installed in, and `/index.php` where the shop's links
 * carry it.
 */
final class PairingTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_options'] = array(
			'webyar_wc_settings'  => array( 'app_url' => 'https://app.example.com' ),
			'home'                => 'https://shop.example.com',
			'permalink_structure' => '/%postname%/',
		);
		$GLOBALS['__webyar_test_posts']   = array();
		unset( $GLOBALS['__webyar_test_post_answer'] );
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_caps']    = array();
		$_POST                            = array();
	}

	/** @return array<string,array{0:string,1:string,2:string,3:string}> */
	public function addresses(): array {
		return array(
			'the root of its domain'  => array( 'https://shop.example.com', '/%postname%/', 'https://shop.example.com', 'https://shop.example.com' ),
			'a folder'                => array( 'https://example.com/shop/', '/%postname%/', 'https://example.com', 'https://example.com/shop' ),
			'a folder, at a port'     => array( 'https://example.com:8443/a/b', '/%postname%/', 'https://example.com:8443', 'https://example.com:8443/a/b' ),
			'links through index.php' => array( 'https://example.com/shop', '/index.php/%postname%/', 'https://example.com', 'https://example.com/shop/index.php' ),
		);
	}

	/** @dataProvider addresses */
	public function test_connecting_names_where_the_rest_api_answers( string $home, string $permalinks, string $origin, string $base ): void {
		update_option( 'home', $home );
		update_option( 'permalink_structure', $permalinks );
		PairingService::start();
		$sent = json_decode( $GLOBALS['__webyar_test_posts'][0]['body'], true );
		$this->assertSame( $origin, $sent['storeOrigin'] );
		$this->assertSame( $base, $sent['storeBaseUrl'] );
	}

	public function test_a_shop_with_plain_links_is_told_what_to_change(): void {
		// Without a permalink structure WordPress answers nothing at /wp-json/.
		update_option( 'permalink_structure', '' );
		try {
			PairingService::start();
			$this->fail( 'connected' );
		} catch ( RuntimeException $e ) {
			$this->assertStringContainsString( 'Permalinks', $e->getMessage() );
		}
		$this->assertSame( array(), $GLOBALS['__webyar_test_posts'] );
	}

	/** @return array<string,array{0:array|null,1:bool}> */
	public function widgetSettings(): array {
		return array(
			'a new shop, as its settings page shows it' => array( null, true ),
			'switched off before connecting again'      => array( array( 'auto_widget' => false ), false ),
			'switched on'                               => array( array( 'auto_widget' => true ), true ),
			// Connected before it had been asked, and off since: the owner's to change.
			'never said, and stored without it'         => array( array( 'app_url' => 'https://app.example.com' ), false ),
		);
	}

	/** @dataProvider widgetSettings */
	public function test_connecting_keeps_the_widget_as_it_was( ?array $stored, bool $shown ): void {
		unset( $GLOBALS['__webyar_test_options']['webyar_wc_settings'] );
		if ( null !== $stored ) {
			update_option( 'webyar_wc_settings', $stored );
		}
		$GLOBALS['__webyar_test_caps'] = array( 'manage_options' );
		$_POST                         = array( 'app_url' => 'https://app.example.com' );
		try {
			( new ConnectionController() )->connect();
			$this->fail( 'no redirect' );
		} catch ( WebYarTestRedirect $e ) {
			$this->assertStringStartsWith( 'https://app.example.com/commerce/authorize?', $e->getMessage() );
		}
		$this->assertSame( $shown, ! empty( get_option( 'webyar_wc_settings' )['auto_widget'] ) );
	}
}
