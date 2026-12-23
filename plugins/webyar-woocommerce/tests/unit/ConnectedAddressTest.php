<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Admin\ConnectionController;
use WebYar\WooCommerce\Admin\SettingsPage;
use WebYar\WooCommerce\Auth\CredentialStore;
use WebYar\WooCommerce\Events\EventDelivery;
use WebYar\WooCommerce\Events\WooEventSubscriber;
use WebYar\WooCommerce\Identity\CustomerContext;
use WebYar\WooCommerce\Rest\Router;
use WebYar\WooCommerce\Support\WidgetLoader;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * A connection belongs to the address the shop was connected at. A copy of
 * the shop (a staging site) holds the same database and the same keys; it
 * must never speak for the shop, and forgetting the connection there must
 * leave the shop's own alone.
 */
final class ConnectedAddressTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_options']  = array();
		$GLOBALS['__webyar_test_products'] = array();
		$GLOBALS['__webyar_test_queue']    = array();
		$GLOBALS['__webyar_test_posts']    = array();
		$GLOBALS['__webyar_test_user']     = 7;
		$GLOBALS['__webyar_test_caps']     = array( 'manage_woocommerce', 'manage_options' );
		unset( $GLOBALS['__webyar_test_post_answer'] );
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_user']    = 0;
		$GLOBALS['__webyar_test_caps']    = array();
	}

	private function shop_at( string $paired, string $home ): void {
		webyar_test_connect( $paired );
		update_option( 'home', $home );
	}

	/** @return array<int,array{0:string,1:string}> */
	public function sameShop(): array {
		return array(
			array( 'https://shop.example.com', 'https://shop.example.com' ),
			array( 'http://shop.example.com', 'https://shop.example.com/' ),
			array( 'https://www.shop.example.com', 'https://SHOP.example.com' ),
			array( 'https://shop.example.com', 'https://shop.example.com:443' ),
			array( 'https://example.com/shop', 'https://example.com/shop/' ),
			// What a multilingual plugin's home_url() said when it was connected.
			array( 'https://shop.example.com/fa/', 'https://shop.example.com' ),
			// A connection stored without its address: nothing to compare.
			array( '', 'https://shop.example.com' ),
		);
	}

	/** @return array<int,array{0:string,1:string}> */
	public function anotherSite(): array {
		return array(
			array( 'https://shop.example.com', 'https://staging.shop.example.com' ),
			array( 'https://shop.example.com', 'https://shop.example.com/staging' ),
			array( 'https://shop.example.com', 'https://shop.example.com.host.test' ),
			array( 'https://shop.example.com', 'https://shop.example.com:8443' ),
			array( 'https://example.com/shop', 'https://example.com/shop2' ),
		);
	}

	/** @dataProvider sameShop */
	public function test_the_connected_shop_uses_its_connection( string $paired, string $home ): void {
		$this->shop_at( $paired, $home );
		$this->assertSame( 'secret-1', CredentialStore::get()['installation_secret'] );
		$this->assertNull( CredentialStore::connected_elsewhere() );
	}

	/** @dataProvider anotherSite */
	public function test_another_site_has_no_connection( string $paired, string $home ): void {
		$this->shop_at( $paired, $home );
		$this->assertNull( CredentialStore::get() );
		$this->assertFalse( CredentialStore::is_connected() );
		$this->assertSame( $paired, CredentialStore::connected_elsewhere() );
	}

	/** Copies the shop to $to the way staging tools do: the address is replaced in every option. */
	private function copy_to( string $from, string $to ): void {
		array_walk_recursive(
			$GLOBALS['__webyar_test_options'],
			static function ( &$value ) use ( $from, $to ) {
				$value = is_string( $value ) ? str_replace( $from, $to, $value ) : $value;
			}
		);
	}

	public function test_a_copy_whose_addresses_were_replaced_is_still_a_copy(): void {
		$this->shop_at( 'https://shop.example.com', 'https://shop.example.com' );
		$this->copy_to( 'shop.example.com', 'staging.example.com' );
		$this->assertNull( CredentialStore::get() );
		$this->assertSame( 'https://shop.example.com', CredentialStore::connected_elsewhere() );
		$this->assertSame( 'https://staging.example.com', CredentialStore::site_address() );
	}

	public function test_a_shop_connected_by_an_older_build_is_known_the_same_way(): void {
		$this->shop_at( 'https://shop.example.com', 'https://shop.example.com' );
		unset( $GLOBALS['__webyar_test_options']['webyar_wc_installation']['address_b64'] );
		$this->assertSame( 'secret-1', CredentialStore::get()['installation_secret'] );

		$stored = get_option( 'webyar_wc_installation' );
		$this->assertStringNotContainsString( 'secret-1', wp_json_encode( $stored ) );
		$this->assertSame( 'secret-1', CredentialStore::get()['installation_secret'] );
		$this->assertSame( $stored, get_option( 'webyar_wc_installation' ), 'written once' );

		$this->copy_to( 'shop.example.com', 'staging.example.com' );
		$this->assertNull( CredentialStore::get() );
	}

	public function test_a_copy_connected_by_an_older_build_records_nothing(): void {
		$this->shop_at( 'https://shop.example.com', 'https://staging.example.com' );
		unset( $GLOBALS['__webyar_test_options']['webyar_wc_installation']['address_b64'] );
		$stored = get_option( 'webyar_wc_installation' );
		$this->assertNull( CredentialStore::get() );
		$this->assertSame( $stored, get_option( 'webyar_wc_installation' ) );
	}

	public function test_the_connected_shop_sends_its_events(): void {
		$this->shop_at( 'https://shop.example.com', 'https://shop.example.com' );
		new WC_Product( array( 'id' => 5 ) );
		( new WooEventSubscriber() )->on_product_updated( 5 );
		$this->assertCount( 1, $GLOBALS['__webyar_test_queue'] );
		( new EventDelivery() )->handle( $GLOBALS['__webyar_test_queue'][0] );
		$this->assertCount( 1, $GLOBALS['__webyar_test_posts'] );
		$this->assertNotNull( CustomerContext::issue_assertion() );
	}

	public function test_a_copy_never_speaks_for_the_shop(): void {
		$this->shop_at( 'https://shop.example.com', 'https://staging.shop.example.com' );
		new WC_Product( array( 'id' => 5 ) );
		( new WooEventSubscriber() )->on_product_updated( 5 );
		$this->assertSame( array(), $GLOBALS['__webyar_test_queue'], 'nothing is queued' );
		// A job that was already in the copied database.
		( new EventDelivery() )->handle( array( 'event_id' => 'e1', 'type' => 'product.deleted' ) );
		$this->assertSame( array(), $GLOBALS['__webyar_test_posts'], 'nothing is sent' );
		$this->assertNull( CustomerContext::issue_assertion(), 'a customer of the copy is not one of the shop' );
		$this->assertSame( 'commerce_not_connected', ( new Router() )->authenticate( new WP_REST_Request() )->get_error_code() );
	}

	public function test_the_chat_stays_without_the_customer(): void {
		// It carries the public workspace id alone, so a shop that moved to a
		// new address keeps its chat while it waits to be connected again.
		foreach ( array( 'https://shop.example.com' => true, 'https://new.example.com' => false ) as $home => $signed ) {
			$this->shop_at( 'https://shop.example.com', $home );
			ob_start();
			( new WidgetLoader() )->maybe_inject();
			$html = (string) ob_get_clean();
			$this->assertStringContainsString( '"ws-1"', $html );
			$this->assertSame( $signed, false !== strpos( $html, 'data-commerce-assertion' ), $home );
		}
	}

	private function disconnect(): void {
		try {
			( new ConnectionController() )->disconnect();
			$this->fail( 'no redirect' );
		} catch ( WebYarTestRedirect $e ) {
			$this->assertStringContainsString( 'webyar_notice=success', $e->getMessage() );
		}
		$this->assertArrayNotHasKey( 'webyar_wc_installation', $GLOBALS['__webyar_test_options'] );
	}

	public function test_disconnecting_a_copy_leaves_the_shop_connected(): void {
		$this->shop_at( 'https://shop.example.com', 'https://staging.shop.example.com' );
		$this->disconnect();
		$this->assertSame( array(), $GLOBALS['__webyar_test_posts'] );
	}

	public function test_disconnecting_the_shop_tells_web_yar(): void {
		$this->shop_at( 'https://shop.example.com', 'https://shop.example.com' );
		$this->disconnect();
		$this->assertSame( 'https://app.example.com/api/commerce/connection/disconnect', $GLOBALS['__webyar_test_posts'][0]['url'] );
	}

	public function test_the_settings_page_says_which_address_is_connected(): void {
		$this->shop_at( 'https://shop.example.com', 'https://staging.shop.example.com' );
		ob_start();
		( new SettingsPage() )->render();
		$html = (string) ob_get_clean();
		$this->assertStringContainsString( 'https://shop.example.com, but this site is https://staging.shop.example.com', $html );
		$this->assertStringContainsString( 'value="webyar_wc_disconnect"', $html );
		$this->assertStringContainsString( 'value="webyar_wc_connect"', $html );
		$this->assertStringNotContainsString( 'Store connected', $html );

		ob_start();
		( new SettingsPage() )->address_notice();
		$this->assertStringContainsString( 'page=webyar-woocommerce', (string) ob_get_clean() );

		$GLOBALS['__webyar_test_screen'] = 'toplevel_page_webyar-woocommerce';
		ob_start();
		( new SettingsPage() )->address_notice();
		unset( $GLOBALS['__webyar_test_screen'] );
		$this->assertSame( '', ob_get_clean(), 'said once on the page itself' );
	}

	public function test_the_connected_shop_gets_no_such_notice(): void {
		$this->shop_at( 'https://shop.example.com', 'https://shop.example.com' );
		ob_start();
		( new SettingsPage() )->address_notice();
		( new SettingsPage() )->render();
		$html = (string) ob_get_clean();
		$this->assertStringNotContainsString( 'but this site is', $html );
		$this->assertStringContainsString( 'Store connected', $html );
	}
}
