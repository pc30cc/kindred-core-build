<?php
use PHPUnit\Framework\TestCase;
use WebYar\WooCommerce\Cart\CartEndpoint;

require_once __DIR__ . '/../support/CartStubs.php';

/**
 * The chat's cart from opening a product to the line in the cart, on a shop in
 * memory (support/CartStubs.php): what a visitor cannot do, and what is never
 * said to be added. The same on a real WooCommerce, whose own prices and stock
 * these are not: tests/integration/run.sh.
 */
final class StoreCartTest extends TestCase {

	private const SHOE    = 10;
	private const BLACK42 = 11;
	private const CAP     = 20;
	private const CHOSEN  = array( 'attribute_pa_color' => 'black', 'attribute_pa_size' => '42' );

	/** The browser whose request it is, by the id its WooCommerce session has. */
	private $visitor = 'first';
	/** @var array<string,string> by visitor */
	private $tokens = array();
	/** The site whose page the request comes from. */
	private $site = 'https://shop.example';
	private $log;
	private $db;

	protected function setUp(): void {
		foreach ( array( 'products', 'filters', 'options', 'rates', 'notices' ) as $kept ) {
			$GLOBALS[ "__webyar_test_$kept" ] = array();
		}
		webyar_test_connect( 'https://shop.example' );
		$this->turn( true );
		update_option( 'home', 'https://shop.example' );
		update_option( 'woocommerce_calc_taxes', 'yes' );
		update_option( 'woocommerce_tax_display_shop', 'incl' ); // 19 %
		$GLOBALS['wpdb']           = $this->db = new WebYarTestDb();
		WebYarTestSession::$rows    = array();
		WebYarTestSession::$cookies = array();
		$GLOBALS['__webyar_test_terms'] = array(
			'pa_color' => array( (object) array( 'slug' => 'black', 'name' => 'Black' ), (object) array( 'slug' => 'white', 'name' => 'White' ) ),
			'pa_size'  => array( (object) array( 'slug' => '42', 'name' => '42' ), (object) array( 'slug' => '43', 'name' => '43' ) ),
		);
		new WebYarTestVariable( array( 'id' => self::SHOE, 'name' => 'Runner shoe &amp; laces', 'taxable' => true, 'children' => array( self::BLACK42, 12, 13 ), 'attributes' => array( 'pa_color' => array( 'black', 'white' ), 'pa_size' => array( '42', '43' ) ) ) );
		$this->variation( self::BLACK42, 'black', '42', 5 );
		$this->variation( 12, 'black', '43', 0 );
		$this->variation( 13, 'white', '42', 3, '110' );
		new WebYarTestSimple( array( 'id' => self::CAP, 'name' => 'Cap', 'price' => '5', 'regular_price' => '5', 'stock' => 4 ) );
		$this->log = tempnam( sys_get_temp_dir(), 'wywc' );
		ini_set( 'error_log', $this->log ); // where the plugin writes without WooCommerce's logger
	}

	protected function tearDown(): void {
		ini_restore( 'error_log' );
		unlink( $this->log );
		wp_set_current_user( 0 );
		WebYarTestSession::$broken = false;
		WC()->session              = null;
		WC()->cart                 = null;
		foreach ( array( 'products', 'filters', 'options', 'terms', 'notices' ) as $kept ) {
			$GLOBALS[ "__webyar_test_$kept" ] = array();
		}
		unset( $GLOBALS['wpdb'] );
	}

	private function variation( int $id, string $color, string $size, int $stock, string $price = '100' ): void {
		new WebYarTestVariation( array( 'id' => $id, 'parent_id' => self::SHOE, 'taxable' => true, 'price' => $price, 'regular_price' => $price, 'stock' => $stock, 'attributes' => array( 'attribute_pa_color' => $color, 'attribute_pa_size' => $size ) ) );
	}

	private function turn( bool $on ): void {
		update_option( 'webyar_wc_settings', array( 'cart' => $on ) + (array) get_option( 'webyar_wc_settings', array() ) );
	}

	// ─── The widget, on a page of this shop ───

	private function ask( string $op, int $product, array $more = array() ): array {
		WC()->session = new WebYarTestSession( $this->visitor );
		WC()->cart    = new WebYarTestCart();
		WC()->cart->get_cart_from_session();
		$own  = array( 'REQUEST_METHOD' => 'POST', 'CONTENT_TYPE' => 'application/json', 'HTTP_HOST' => 'shop.example', 'HTTP_ORIGIN' => $this->site );
		$body = $more + array( 'op' => $op, 'product_id' => (string) $product, 'authorization' => $this->authorization( $product ), 'token' => $this->tokens[ $this->visitor ] ?? '' );
		$said = CartEndpoint::answer( $own, (string) wp_json_encode( $body ) )[1];
		WC()->session->save_data(); // as WooCommerce does at the end of a request
		return $said;
	}

	private function open( int $product = self::SHOE ): array {
		$said                           = $this->ask( 'open', $product );
		$this->tokens[ $this->visitor ] = $said['token'] ?? $this->tokens[ $this->visitor ] ?? '';
		return $said;
	}

	private function quote( array $options = self::CHOSEN, int $quantity = 1, int $product = self::SHOE, array $more = array() ): array {
		return $this->ask( 'quote', $product, $more + array( 'options' => $options, 'quantity' => $quantity ) );
	}

	private function add( string $quote, string $key, int $product = self::SHOE, array $more = array() ): array {
		return $this->ask( 'add', $product, $more + array( 'quote' => $quote, 'key' => $key ) );
	}

	private function state( string $key ): array {
		return $this->ask( 'state', self::SHOE, array( 'key' => $key ) );
	}

	/** What Web Yar signs for the visitor's browser, now. */
	private function authorization( int $product ): string {
		$body = $this->b64( (string) wp_json_encode( array( 'v' => 1, 'iid' => 'inst-1', 'cid' => 'conn-1', 'st' => '', 'org' => 'https://shop.example', 'pid' => (string) $product, 'iat' => time(), 'exp' => time() + 120, 'n' => 'n' ) ) );
		return $body . '.' . $this->b64( hash_hmac( 'sha256', "shop-cart/1\n" . $body, 'secret-1', true ) );
	}

	private function b64( string $raw ): string {
		return rtrim( strtr( base64_encode( $raw ), '+/', '-_' ), '=' );
	}

	/** The quote with something changed in it, signed by the shop's own key ($signed) or left with the old signature. */
	private function changed_quote( string $quote, array $change, bool $signed ): string {
		list( $body, $signature ) = explode( '.', $quote );
		$body                     = $this->b64( (string) wp_json_encode( $change + json_decode( base64_decode( strtr( $body, '-_', '+/' ) ), true ) ) );
		return $body . '.' . ( $signed ? $this->b64( hash_hmac( 'sha256', "webyar-cart-quote\n" . $body, wp_salt( 'auth' ), true ) ) : $signature );
	}

	private function key(): string {
		return vsprintf( '%s-%s-4%s-8%s-%s', array_map( static function ( $length ) { return substr( bin2hex( random_bytes( 6 ) ), 0, $length ); }, array( 8, 4, 3, 3, 12 ) ) );
	}

	/** The visitor's cart as it is stored: product or variation => how many. */
	private function cart( ?string $visitor = null ): array {
		$lines = unserialize( WebYarTestSession::$rows[ $visitor ?? $this->visitor ]['cart'] ?? 'a:0:{}' );
		return array_column( array_map( static function ( $line ) { return array( $line['variation_id'] ? $line['variation_id'] : $line['product_id'], $line['quantity'] ); }, $lines ), 1, 0 );
	}

	/** @param array<int,int> $cart the lines there have to be after it */
	private function assertRefused( string $code, array $said, array $cart, string $message = '' ): void {
		$this->assertSame( array( false, $code ), array( $said['ok'], $said['code'] ?? null ), $message );
		$this->assertSame( $cart, $this->cart(), $message );
	}

	// ─── A product, a choice, a line ───

	public function test_the_line_that_was_confirmed_is_the_line_that_is_added(): void {
		$product = $this->open()['product'];
		$this->assertSame( array( 'Runner shoe & laces', null ), array( $product['name'], $product['price'] ), 'no price before a choice that decides it' );
		$this->assertSame(
			array( 'attribute_pa_color' => array( 'black' => true, 'white' => true ), 'attribute_pa_size' => array( '42' => true, '43' => false ) ),
			array_map( static function ( $values ) { return array_column( $values, 'available', 'id' ); }, array_column( $product['options'], 'values', 'id' ) )
		);
		$this->assertSame( array( true, false, true ), array_column( $product['combinations'], 'available' ) );

		$quote = $this->quote( self::CHOSEN, 2 );
		$this->assertSame( array( '119.00', '238.00', 'EUR' ), array( $quote['unit_price']['amount'], $quote['total']['amount'], $quote['unit_price']['currency'] ) );
		$this->assertSame( array( array( 'name' => 'pa_color', 'value' => 'Black' ), array( 'name' => 'pa_size', 'value' => '42' ) ), $quote['selection'] );
		$this->assertSame( array(), $this->cart(), 'asking for a price leaves no line' );

		$said = $this->add( $quote['quote'], $this->key() );
		$this->assertSame( array( true, true, 2 ), array( $said['ok'], $said['added'], $said['cart_quantity'] ) );
		$this->assertSame( array( self::BLACK42 => 2 ), $this->cart() );
	}

	// ─── One confirmation, one line ───

	public function test_the_same_key_never_adds_twice(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$key   = $this->key();
		$first = $this->add( $quote, $key );
		$this->assertTrue( $first['added'] );
		$this->assertSame( $first, $this->add( $quote, $key ), 'the same answer' );
		$this->assertSame( array( self::BLACK42 => 1 ), $this->cart() );

		$this->assertRefused( 'key_conflict', $this->add( $this->quote()['quote'], $key ), array( self::BLACK42 => 1 ), 'one key is for one quote' );
		$this->assertSame( array( 'done', 1 ), array( $this->state( $key )['state'], $this->state( $key )['cart_quantity'] ) );
		$this->assertRefused( 'invalid_request', $this->add( $quote, 'k' ), array( self::BLACK42 => 1 ) );
	}

	public function test_a_key_that_was_asked_about_first_adds_nothing_however_late_it_comes(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$key   = $this->key();
		$this->assertSame( array( 'ok' => true, 'state' => 'none' ), $this->state( $key ) );
		$this->assertRefused( 'key_conflict', $this->add( $quote, $key ), array() );
		$this->assertSame( array( 'ok' => true, 'state' => 'none' ), $this->state( $key ) );
	}

	public function test_two_tabs_at_once(): void {
		$this->open();
		$quote          = $this->quote()['quote'];
		$key            = $this->key();
		$this->db->busy = true;
		$this->assertRefused( 'busy', $this->add( $quote, $key ), array(), 'another tab writes' );
		$this->db->busy = false;

		// It wrote its line after this request had read the cart, and before this one got the lock.
		$this->db->meanwhile = function (): void {
			$this->db->meanwhile = null;
			$this->assertSame( array(), WC()->cart->get_cart() );
			WebYarTestSession::$rows['first']['cart'] = serialize( array( 'other' => array( 'product_id' => self::CAP, 'variation_id' => 0, 'variation' => array(), 'quantity' => 1 ) ) );
		};
		$this->assertTrue( $this->add( $quote, $key )['ok'], 'the refused key is free again' );
		$this->assertSame( array( self::CAP => 1, self::BLACK42 => 1 ), $this->cart(), 'nobody\'s line is lost' );
		$this->assertSame( array(), $this->db->held, 'no lock is kept' );
	}

	// ─── Whose cart it is ───

	public function test_another_visitors_token_quote_and_key(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$key   = $this->key();
		$this->add( $quote, $key );
		$mine = $this->tokens['first'];

		$this->visitor = 'second';
		$this->assertRefused( 'session_changed', $this->quote( self::CHOSEN, 1, self::SHOE, array( 'token' => $mine ) ), array() );
		$this->open();
		$this->assertNotSame( $mine, $this->tokens['second'] );
		$this->assertRefused( 'session_changed', $this->add( $quote, $this->key() ), array(), 'their quote' );
		$theirs = $this->quote()['quote'];
		$this->assertRefused( 'session_changed', $this->add( $theirs, $this->key(), self::SHOE, array( 'token' => $mine ) ), array(), 'their token' );
		$this->assertRefused( 'session_changed', $this->ask( 'state', self::SHOE, array( 'key' => $key, 'token' => $mine ) ), array() );
		$this->assertRefused( 'key_conflict', $this->add( $theirs, $key ), array(), 'their key' );
		$this->assertSame( array( 'ok' => true, 'state' => 'none' ), $this->state( $key ), 'says nothing of it' );
		$this->assertSame( array( self::BLACK42 => 1 ), $this->cart( 'first' ) );
	}

	public function test_signed_in_meanwhile_the_same_browser_starts_again(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		wp_set_current_user( 7 );
		$this->assertRefused( 'session_changed', $this->quote(), array() );
		$this->assertRefused( 'session_changed', $this->add( $quote, $this->key() ), array() );
		$this->open();
		$this->assertRefused( 'session_changed', $this->add( $quote, $this->key() ), array(), 'a quote of before' );
		$this->assertTrue( $this->add( $this->quote()['quote'], $this->key() )['ok'] );
	}

	// ─── A price that is not the one that was confirmed ───

	public function test_a_price_that_changed_is_told_and_not_added(): void {
		$this->open();
		$quote = $this->quote( self::CHOSEN, 2 )['quote'];
		wc_get_product( self::BLACK42 )->set( 'price', '110' );
		$key  = $this->key();
		$said = $this->add( $quote, $key );
		$this->assertRefused( 'price_changed', $said, array() );
		$this->assertSame( array( '130.90', '261.80' ), array( $said['quote']['unit_price']['amount'], $said['quote']['total']['amount'] ) );
		$this->assertTrue( $this->add( $said['quote']['quote'], $key )['ok'], 'the new one, once it is confirmed: its key was not used up' );
		$this->assertSame( array( self::BLACK42 => 2 ), $this->cart() );

		$quote = $this->quote()['quote'];
		add_filter( 'woocommerce_currency', static function () { return 'USD'; } );
		$this->assertRefused( 'price_changed', $this->add( $quote, $this->key() ), array( self::BLACK42 => 2 ), 'the same number in another currency' );
	}

	public function test_a_price_of_the_browsers_own_and_one_of_long_ago(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$this->assertRefused( 'expired', $this->add( $this->changed_quote( $quote, array( 'a' => '0.01', 't' => '0.01' ), false ), $this->key() ), array() );
		$this->assertRefused( 'expired', $this->add( $this->changed_quote( $quote, array( 'x' => time() - 1 ), true ), $this->key() ), array() );
		$this->assertTrue( $this->add( $this->changed_quote( $quote, array( 'x' => time() + 5 ), true ), $this->key() )['ok'] );
	}

	public function test_a_price_that_only_the_cart_raises_is_never_confirmed(): void {
		$this->open();
		$dear = static function ( $cart ) {
			foreach ( $cart->get_cart() as $line ) {
				$line['data']->set( 'price', '120' );
			}
		};
		$quote = $this->quote()['quote'];
		add_action( 'woocommerce_before_calculate_totals', $dear );
		$this->assertRefused( 'unsupported_product', $this->add( $quote, $this->key() ), array(), 'the line went back' );
		$this->assertSame( array(), WC()->cart->get_removed_cart_contents(), 'with no "undo" for something the visitor never had' );
		remove_filter( 'woocommerce_before_calculate_totals', $dear );
		$this->assertTrue( $this->add( $quote, $this->key() )['ok'] );
		$quote = $this->quote( self::CHOSEN, 2 )['quote'];
		add_action( 'woocommerce_before_calculate_totals', $dear );
		$this->assertRefused( 'unsupported_product', $this->add( $quote, $this->key() ), array( self::BLACK42 => 1 ), 'what was there before stays' );
	}

	// ─── What may be chosen, and how many ───

	public function test_what_may_be_chosen(): void {
		$this->open();
		foreach ( array(
			'sold out'                       => array( array( 'attribute_pa_size' => '43' ), 'out_of_stock' ),
			'a combination nobody makes'     => array( array( 'attribute_pa_color' => 'white', 'attribute_pa_size' => '43' ), 'combination_unavailable' ),
			'a required choice left out'     => array( array( 'attribute_pa_size' => '' ), 'options_required' ),
			'a value of no kind'             => array( array( 'attribute_pa_size' => '99' ), 'options_invalid' ),
			'a list where one is meant'      => array( array( 'attribute_pa_size' => array( '42' ) ), 'options_invalid' ),
			'an option the product has not'  => array( array( 'attribute_pa_width' => 'x' ), 'options_invalid' ),
		) as $name => list( $change, $code ) ) {
			$this->assertRefused( $code, $this->quote( $change + self::CHOSEN ), array(), $name );
		}
		$this->assertRefused( 'options_required', $this->quote( array( 'attribute_pa_color' => 'black' ) ), array() );
		$this->assertRefused( 'options_invalid', $this->quote( self::CHOSEN, 1, self::CAP ), array(), 'a choice for a product that has none' );

		$quote = $this->quote()['quote'];
		wc_get_product( self::BLACK42 )->set( 'stock', 0 );
		$this->assertRefused( 'out_of_stock', $this->add( $quote, $this->key() ), array(), 'sold out between the price and the confirmation' );
		wc_get_product( self::BLACK42 )->set( 'stock', null );
		wc_get_product( self::BLACK42 )->set( 'in_stock', false );
		$this->assertRefused( 'out_of_stock', $this->quote(), array(), 'out of stock by the owner\'s word, with no number' );
		wc_get_product( self::BLACK42 )->set( 'status', 'private' );
		$this->assertRefused( 'combination_unavailable', $this->add( $quote, $this->key() ), array(), 'taken off sale' );
	}

	public function test_never_more_than_there_are_with_what_the_cart_holds(): void {
		$this->open( self::CAP );
		$this->assertRefused( 'quantity_invalid', $this->quote( array(), 5, self::CAP ), array() );
		$this->assertRefused( 'quantity_invalid', $this->quote( array(), 0, self::CAP ), array() );
		$three = $this->quote( array(), 3, self::CAP )['quote'];
		$this->assertTrue( $this->add( $three, $this->key(), self::CAP )['ok'] );

		$said = $this->quote( array(), 2, self::CAP );
		$this->assertRefused( 'quantity_invalid', $said, array( self::CAP => 3 ) );
		$this->assertSame( 1, $said['maximum'] );
		$this->assertRefused( 'quantity_invalid', $this->add( $three, $this->key(), self::CAP ), array( self::CAP => 3 ), 'the same confirmation from another tab' );
		$last = $this->quote( array(), 1, self::CAP )['quote'];
		wc_get_product( self::CAP )->set( 'stock', 3 );
		$this->assertRefused( 'out_of_stock', $this->add( $last, $this->key(), self::CAP ), array( self::CAP => 3 ) );

		wc_get_product( self::CAP )->set( 'backorders', true );
		$this->assertSame( 'backorder', $this->quote( array(), 2, self::CAP )['stock'], 'a shop that takes orders for more says so' );
	}

	public function test_the_shops_own_limits(): void {
		$this->open( self::CAP );
		wc_get_product( self::CAP )->set( 'single', true );
		$this->assertTrue( $this->add( $this->quote( array(), 1, self::CAP )['quote'], $this->key(), self::CAP )['ok'] );
		$this->assertRefused( 'already_in_cart', $this->quote( array(), 1, self::CAP ), array( self::CAP => 1 ), 'one per order' );

		add_filter( 'woocommerce_quantity_input_args', static function ( $box ) { return array( 'min_value' => 2, 'step' => 2 ) + $box; } );
		foreach ( array( 1 => false, 2 => true, 3 => false, 4 => true ) as $quantity => $sold ) {
			$this->assertSame( $sold, $this->quote( self::CHOSEN, $quantity )['ok'], "in twos: $quantity" );
		}
		$this->assertSame( array( 'minimum' => 2, 'step' => 2, 'maximum' => 5 ), array_diff_key( $this->quote( self::CHOSEN, 3 ), array( 'ok' => 1, 'code' => 1 ) ) );
	}

	public function test_the_shops_own_rule_says_no(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$key   = $this->key();
		$asked = array();
		$rule  = static function ( ...$with ) use ( &$asked ) {
			$asked = $with;
			wc_set_notices( array( 'error' => array( 'Not today.' ) ) );
			return false;
		};
		add_filter( 'woocommerce_add_to_cart_validation', $rule, 10, 5 );
		$this->assertRefused( 'failed', $this->add( $quote, $key ), array() );
		$this->assertSame( array( true, self::SHOE, 1, self::BLACK42, self::CHOSEN ), $asked );
		$this->assertSame( array(), wc_get_notices(), 'nothing of it waits on the next page' );
		remove_filter( 'woocommerce_add_to_cart_validation', $rule );
		$this->assertTrue( $this->add( $quote, $key )['ok'], 'and its key is free' );
	}

	public function test_what_is_not_sold_from_the_chat(): void {
		$cap = wc_get_product( self::CAP );
		$cap->set( 'button', false );
		$this->assertRefused( 'unsupported_product', $this->open( self::CAP ), array(), 'fields a shop\'s plugin added' );
		$cap->set( 'status', 'draft' );
		$this->assertRefused( 'product_not_found', $this->open( self::CAP ), array() );
		$this->assertRefused( 'product_not_found', $this->open( self::BLACK42 ), array(), 'a variation by its own id' );
		$this->assertRefused( 'product_not_found', $this->open( 99 ), array() );
	}

	public function test_a_price_that_is_hidden_is_told_to_nobody_it_is_hidden_from(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		add_filter( 'woocommerce_get_price_html', static function ( $html ) { return get_current_user_id() ? $html : '<span>Log in for the price</span>'; } );
		foreach ( array( $this->open(), $this->quote(), $this->add( $quote, $this->key() ) ) as $said ) {
			$this->assertSame( array( 'ok' => false, 'code' => 'price_hidden' ), $said );
		}
		$this->assertSame( array(), $this->cart() );
		wp_set_current_user( 7 );
		$this->open();
		$this->assertSame( '119.00', $this->quote()['unit_price']['amount'] );
	}

	// ─── Never "added" when it is not known ───

	/** @return array<string,array{0:callable,1:int}> */
	public function broken_shops(): array {
		return array(
			'the session is not saved'   => array( static function (): void { WebYarTestSession::$broken = true; }, 0 ),
			'another plugin breaks it'   => array( static function (): void { add_action( 'woocommerce_add_to_cart', static function () { throw new Error( 'secret detail' ); } ); }, 1 ),
		);
	}

	/** @dataProvider broken_shops */
	public function test_an_addition_that_broke_is_never_said_to_be_added_nor_not_to_be( callable $break, int $stored ): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$key   = $this->key();
		$break();
		$said = $this->add( $quote, $key );
		WebYarTestSession::$broken                             = false;
		$GLOBALS['__webyar_test_filters']['woocommerce_add_to_cart'] = array();
		$this->assertSame( array( 'ok' => false, 'code' => 'busy' ), $said );
		$cart = $this->cart();
		$this->assertCount( $stored, $cart );
		$this->assertSame( array( 'ok' => true, 'state' => 'pending', 'cart_url' => 'https://shop.example/cart/' ), $this->state( $key ), 'the visitor is sent to look' );
		$this->assertRefused( 'busy', $this->add( $quote, $key ), $cart, 'and the same confirmation adds nothing more' );
		$this->assertSame( array(), $this->db->held );
		$log = (string) file_get_contents( $this->log );
		$this->assertStringContainsString( 'cart add unfinished', $log );
		$this->assertStringNotContainsString( 'secret detail', $log );
	}

	// ─── Who lets it, and until when ───

	public function test_a_page_of_another_site_with_everything_else_right(): void {
		$this->open();
		$quote      = $this->quote()['quote'];
		$this->site = 'https://evil.example';
		foreach ( array( $this->open(), $this->quote(), $this->add( $quote, $this->key() ) ) as $said ) {
			$this->assertSame( array( 'ok' => false, 'code' => 'not_allowed' ), $said );
		}
		$this->assertSame( array(), $this->cart() );
	}

	public function test_an_authorization_for_another_product(): void {
		$this->open();
		$quote = $this->quote()['quote'];
		$other = array( 'authorization' => $this->authorization( self::CAP ) );
		$this->assertRefused( 'not_allowed', $this->ask( 'open', self::SHOE, $other ), array() );
		$this->assertRefused( 'not_allowed', $this->quote( self::CHOSEN, 1, self::SHOE, $other ), array() );
		$this->assertRefused( 'not_allowed', $this->add( $quote, $this->key(), self::CAP ), array(), 'the product is the quote\'s' );
	}

	public function test_turned_off_in_the_middle(): void {
		$this->open();
		$key = $this->key();
		$this->add( $this->quote()['quote'], $key );
		$quote = $this->quote()['quote'];
		$this->turn( false );
		foreach ( array( $this->open(), $this->quote(), $this->add( $quote, $this->key() ) ) as $said ) {
			$this->assertSame( array( 'ok' => false, 'code' => 'not_allowed' ), $said );
		}
		$this->assertSame( 'done', $this->state( $key )['state'], 'what was added stays readable' );
		$this->assertSame( array( self::BLACK42 => 1 ), $this->cart() );
		$this->turn( true );
		$this->assertTrue( $this->add( $quote, $this->key() )['ok'] );
	}
}
