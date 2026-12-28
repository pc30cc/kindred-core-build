<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Admin\ConnectionController;
use WebYar\WooCommerce\Admin\SettingsPage;
use WebYar\WooCommerce\Cart\CartAuthorization;
use WebYar\WooCommerce\Cart\CartEndpoint;
use WebYar\WooCommerce\Support\Capabilities;
use WebYar\WooCommerce\Support\WidgetLoader;

require_once __DIR__ . '/../support/SiteStubs.php';

/**
 * The door of the chat's cart: who may knock, and whether it is open at all.
 * What happens behind it is StoreCartTest's, on a shop in memory, and
 * tests/integration/run.sh's, on a real WooCommerce.
 */
final class CartEndpointTest extends TestCase {

	protected function setUp(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_caps']    = array( 'manage_woocommerce', 'manage_options' );
		webyar_test_connect( 'https://shop.example' );
		update_option( 'home', 'https://shop.example' );
		WC()->session = new stdClass(); // a storefront request: WooCommerce has loaded both
		WC()->cart    = new stdClass();
	}

	protected function tearDown(): void {
		$GLOBALS['__webyar_test_options'] = array();
		$GLOBALS['__webyar_test_caps']    = array();
		$_POST                            = array();
	}

	private function turn( bool $on ): void {
		update_option( 'webyar_wc_settings', array( 'cart' => $on ) + (array) get_option( 'webyar_wc_settings', array() ) );
	}

	private function page(): string {
		ob_start();
		( new WidgetLoader() )->maybe_inject();
		return (string) ob_get_clean();
	}

	public function test_the_shared_vector(): void {
		$vector = json_decode( (string) file_get_contents( dirname( __DIR__, 3 ) . '/webyar-opencart/tests/fixtures/cart-authorization-vector.json' ), true );
		$this->assertNotEmpty( $vector['valid'] );
		foreach ( $vector['valid'] as $one ) {
			$p    = $one['payload'];
			$says = static function ( array $change = array(), ?string $token = null, ?string $secret = null ) use ( $one, $p, $vector ): ?string {
				$p = $change + $p + array( 'now' => $p['iat'] );
				return CartAuthorization::refusal( $token ?? $one['authorization'], $secret ?? $vector['secret'], $p['iid'], $p['st'], array( $p['org'] ), $p['pid'], $p['now'] );
			};
			$this->assertNull( $says(), $one['name'] );
			foreach ( array( 'iid' => 'x', 'st' => '7', 'org' => 'https://other.example', 'pid' => '43' ) as $field => $other ) {
				$this->assertSame( 'not_allowed', $says( array( $field => $other ) ), $field );
			}
			$this->assertSame( 'not_allowed', $says( array(), null, 'another secret' ) );
			$this->assertSame( 'not_allowed', $says( array(), null, '' ) );
			foreach ( $vector['clock'] as $clock ) {
				$this->assertSame( $clock['accepted'] ? null : 'expired', $says( array( 'now' => $clock['now'] ) ), (string) $clock['now'] );
			}
			foreach ( $vector['invalid'] as $invalid ) {
				$this->assertSame( 'not_allowed', $says( array(), $invalid['authorization'] ), $invalid['name'] );
			}
		}
	}

	/** @return array<string,array{0:array<string,string>,1:string,2:int,3:string}> */
	public function knocks(): array {
		$own = array( 'REQUEST_METHOD' => 'POST', 'CONTENT_TYPE' => 'application/json', 'HTTP_HOST' => 'shop.example', 'HTTP_ORIGIN' => 'https://shop.example' );
		$ask = '{"op":"open","authorization":"x","product_id":"5"}';
		return array(
			'a page read'             => array( array( 'REQUEST_METHOD' => 'GET' ) + $own, $ask, 405, 'invalid_request' ),
			'another site'            => array( array( 'HTTP_ORIGIN' => 'https://evil.example' ) + $own, $ask, 403, 'not_allowed' ),
			'another port'            => array( array( 'HTTP_ORIGIN' => 'https://shop.example:8443' ) + $own, $ask, 403, 'not_allowed' ),
			'a subdomain'             => array( array( 'HTTP_ORIGIN' => 'https://a.shop.example', 'HTTP_SEC_FETCH_SITE' => 'same-site' ) + $own, $ask, 403, 'not_allowed' ),
			'a sandboxed page'        => array( array( 'HTTP_ORIGIN' => 'null' ) + $own, $ask, 403, 'not_allowed' ),
			'cross-site, own origin'  => array( array( 'HTTP_SEC_FETCH_SITE' => 'cross-site' ) + $own, $ask, 403, 'not_allowed' ),
			'nobody says from where'  => array( array_diff_key( $own, array( 'HTTP_ORIGIN' => 1 ) ), $ask, 403, 'not_allowed' ),
			'a form'                  => array( array( 'CONTENT_TYPE' => 'text/plain' ) + $own, $ask, 400, 'invalid_request' ),
			'too much'                => array( $own, '{"op":"open","x":"' . str_repeat( 'a', 16384 ) . '"}', 400, 'invalid_request' ),
			'not JSON'                => array( $own, 'op=open', 400, 'invalid_request' ),
			'an operation of no kind' => array( $own, '{"op":"checkout"}', 400, 'invalid_request' ),
			// Past the door: refused for what it carries, not for where it is from.
			'its own page'            => array( $own, $ask, 403, 'not_allowed' ),
		);
	}

	/**
	 * @dataProvider knocks
	 * @param array<string,string> $server
	 */
	public function test_who_may_knock( array $server, string $body, int $status, string $code ): void {
		$this->turn( true );
		$this->assertSame( array( $status, array( 'ok' => false, 'code' => $code ) ), CartEndpoint::answer( $server, $body ) );
	}

	public function test_it_is_off_until_the_owner_turns_it_on(): void {
		$this->assertFalse( CartEndpoint::is_on() );
		$this->assertNotContains( 'cart.v1', Capabilities::declared() );
		$this->assertStringNotContainsString( 'data-commerce-cart-url', $this->page() );

		$this->turn( true );
		$this->assertContains( 'cart.v1', Capabilities::declared() );
		$this->assertStringContainsString( "s.setAttribute('data-commerce-cart-url', \"\\/?wc-ajax=webyar_cart\");", $this->page() );

		// A copy of the shop at another address sells nothing in its name.
		update_option( 'home', 'https://staging.shop.example' );
		$this->assertFalse( CartEndpoint::is_on() );
		$this->assertNotContains( 'cart.v1', Capabilities::declared() );
		$this->assertStringNotContainsString( 'data-commerce-cart-url', $this->page() );
	}

	public function test_a_product_page_says_which_product(): void {
		$this->assertStringNotContainsString( 'data-commerce-product', $this->page() );
		$GLOBALS['__webyar_test_product_page'] = 42;
		$on_product                            = $this->page();
		unset( $GLOBALS['__webyar_test_product_page'] );
		$this->assertStringContainsString( "s.setAttribute('data-commerce-product', \"42\");", $on_product );
		$this->assertStringNotContainsString( 'data-commerce-cart-url', $on_product, 'the page is told whether or not the cart is on' );
	}

	public function test_the_settings_page_has_the_switch(): void {
		$shown = static function (): string {
			ob_start();
			( new SettingsPage() )->render();
			return (string) ob_get_clean();
		};
		$this->assertMatchesRegularExpression( '/name="cart" value="1"\s*\/>/', $shown(), 'off by default' );
		update_option( 'webyar_wc_settings', array( 'app_url' => 'https://app.example.com', 'auto_widget' => true ) );
		$_POST = array( 'auto_widget' => '1', 'cart' => '1' );
		try {
			( new ConnectionController() )->save_settings();
			$this->fail( 'no redirect' );
		} catch ( WebYarTestRedirect $e ) {
			$this->assertStringContainsString( 'webyar_notice=success', $e->getMessage() );
		}
		$this->assertSame( array( 'app_url' => 'https://app.example.com', 'auto_widget' => true, 'cart' => true ), get_option( 'webyar_wc_settings' ) );
		$this->assertMatchesRegularExpression( '/name="cart" value="1"\s+checked/', $shown() );
	}
}
